import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, mkdtempSync, openSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const AVD = "pixel36";
const PORT = 5580;
const SERIAL = `emulator-${PORT}`;
const BOOT_MS = 240_000;
const STOP_MS = 30_000;
const SCREEN_MS = 20_000;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PNG_END = Buffer.from([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);
const KEYCODES = new Map([
	["back", "4"],
	["home", "3"],
	["recents", "187"],
	["power", "26"],
	["volume_up", "24"],
	["volume_down", "25"],
	["enter", "66"],
	["delete", "67"],
]);

type Frame = { status: "offline" | "booting" | "ready"; png?: Uint8Array };
type Tap = { x: number; y: number };
type Swipe = { x1: number; y1: number; x2: number; y2: number; ms: number };
type Key = { name: string };
type Device = { state: string; transport?: string };

type EmulatorProcess = {
	log: string;
	running(): boolean;
	result(): string;
	terminate(): Promise<void>;
};

class AdbError extends Error {}
class ConsoleProbeError extends Error {}

type Host = {
	adb(args: string[], timeout?: number): Promise<Buffer>;
	portOpen(port: number): Promise<boolean>;
	launch(): Promise<EmulatorProcess>;
	now(): number;
	wait(ms: number): Promise<void>;
};

function integer(value: number, label: string, min: number, max: number): string {
	if (!Number.isSafeInteger(value) || value < min || value > max) {
		throw new Error(`${label} must be an integer in ${min}–${max}.`);
	}
	return String(value);
}

/** Injects OS operations for tests; the live backend below uses only the local SDK. */
export function createRuntime(host: Host) {
	let instance: EmulatorProcess | undefined;
	let bootDeadline: number | undefined;
	let controls = Promise.resolve();
	let pendingFrame: Promise<Frame> | undefined;
	// Odd while starting or stopping; captures from an earlier lifecycle must not publish.
	let lifecycleVersion = 0;

	function control<T>(fn: () => Promise<T>): Promise<T> {
		const next = controls.then(fn);
		controls = next.then(
			() => undefined,
			() => undefined,
		);
		return next;
	}

	function lifecycle<T>(fn: () => Promise<T>): Promise<T> {
		return control(async () => {
			lifecycleVersion++;
			try {
				return await fn();
			} finally {
				lifecycleVersion++;
			}
		});
	}

	function diagnostics(): string {
		return instance ? ` Emulator log: ${instance.log}` : "";
	}

	async function text(args: string[], timeout?: number): Promise<string> {
		return (await host.adb(args, timeout)).toString("utf8").trim();
	}

	async function device(): Promise<Device | undefined> {
		for (const line of (await text(["devices", "-l"])).split(/\r?\n/)) {
			const [serial, state, ...details] = line.trim().split(/\s+/);
			if (serial !== SERIAL || !state) continue;
			return { state, transport: details.join(" ").match(/(?:^|\s)transport_id:([1-9]\d*)(?:\s|$)/)?.[1] };
		}
		return undefined;
	}

	async function verifyConsole(): Promise<boolean> {
		if (!(await host.portOpen(PORT))) return false;
		let response: string;
		try {
			response = await text(["-s", SERIAL, "emu", "avd", "name"], 12_000);
		} catch (cause) {
			throw new ConsoleProbeError(`Cannot verify ${AVD} on emulator console port ${PORT}.${diagnostics()}`, {
				cause,
			});
		}
		// On Windows adb may emit CR-CR-LF. Require the exact name, followed by the console OK.
		const lines = response.split(/\r*\n/);
		if (lines.length !== 2 || lines[0] !== AVD || lines[1] !== "OK") {
			throw new Error(`Emulator console port ${PORT} is in use, but its AVD is not ${AVD}.${diagnostics()}`);
		}
		return true;
	}

	async function readyTransport(target: Device | undefined): Promise<string | undefined> {
		if (target?.state !== "device") return undefined;
		const id = target.transport;
		if (!id) throw new Error(`ADB did not report a transport ID for ${SERIAL}; check SDK Platform-Tools.`);
		// A fixed command gets both properties in one ADB round trip. Keep the empty
		// first line on an unfinished boot; it is not a missing AVD identity.
		const properties = await host.adb([
			"-t",
			id,
			"shell",
			"getprop sys.boot_completed; getprop ro.boot.qemu.avd_name",
		]);
		const [booted, name] = properties.toString("utf8").split(/\r*\n/);
		if (booted !== "1") return undefined;
		// Bind subsequent commands to this transport, not just the reusable serial/port.
		if (name !== AVD) {
			throw new Error(`ADB transport ${id} is not the ${AVD} AVD.`);
		}
		return id;
	}

	function booting(): Frame {
		bootDeadline ??= host.now() + BOOT_MS;
		if (host.now() >= bootDeadline) {
			throw new Error(
				`${AVD} did not finish booting within ${BOOT_MS / 1000}s. Stop it before retrying.${diagnostics()}`,
			);
		}
		return { status: "booting" };
	}

	async function capture(version: number): Promise<Frame> {
		const obsolete = () => version !== lifecycleVersion || version % 2 !== 0;
		if (obsolete()) return { status: "booting" };
		try {
			const target = await device();
			if (obsolete()) return { status: "booting" };
			// The console may accept a connection but not answer during snapshot restore.
			if (instance?.running() && target?.state !== "device") return booting();
			const verified = await verifyConsole();
			if (obsolete()) return { status: "booting" };
			if (!verified) {
				if (instance?.running()) return booting();
				if (instance) throw new Error(`${AVD} exited (${instance.result()}).${diagnostics()}`);
				if (target) throw new Error(`ADB lists ${SERIAL}, but its ${AVD} console cannot be verified.`);
				bootDeadline = undefined;
				return { status: "offline" };
			}
			const id = await readyTransport(target);
			if (obsolete()) return { status: "booting" };
			if (!id) return booting();
			const png = await host.adb(["-t", id, "exec-out", "screencap", "-p"], SCREEN_MS);
			if (obsolete()) return { status: "booting" };
			if (
				!png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE) ||
				!png.subarray(-PNG_END.length).equals(PNG_END)
			) {
				throw new Error(`ADB returned no complete PNG from ${AVD}.`);
			}
			bootDeadline = undefined;
			return { status: "ready", png };
		} catch (cause) {
			if (obsolete()) return { status: "booting" };
			if (
				instance?.running() &&
				bootDeadline !== undefined &&
				(cause instanceof AdbError || cause instanceof ConsoleProbeError)
			) {
				return booting();
			}
			throw cause;
		}
	}

	async function input(args: string[], timeout?: number): Promise<void> {
		await control(async () => {
			const target = await device();
			const id = target?.state === "device" && (await verifyConsole()) ? await readyTransport(target) : undefined;
			if (!id) throw new Error(`${AVD} is not ready for input.`);
			await host.adb(["-t", id, "shell", "input", ...args], timeout);
		});
	}

	return {
		async videoTransport(): Promise<string> {
			return control(async () => {
				const target = await device();
				const id = target?.state === "device" && (await verifyConsole()) ? await readyTransport(target) : undefined;
				if (!id) throw new Error(`${AVD} is not ready for live video.`);
				return id;
			});
		},
		async frame(): Promise<Frame> {
			// Keep one capture in flight, independently of taps and lifecycle commands.
			pendingFrame ??= capture(lifecycleVersion).finally(() => {
				pendingFrame = undefined;
			});
			return pendingFrame;
		},
		async start(): Promise<void> {
			await lifecycle(async () => {
				if (instance?.running()) {
					if (bootDeadline !== undefined) booting();
					return;
				}
				const target = await device();
				if (await verifyConsole()) {
					if (!(await readyTransport(target))) booting();
					return;
				}
				if (target || (await host.portOpen(PORT + 1))) {
					throw new Error(`Reserved emulator ports ${PORT}/${PORT + 1} are not available for ${AVD}.`);
				}
				instance = await host.launch();
				bootDeadline = host.now() + BOOT_MS;
			});
		},
		async stop(): Promise<void> {
			await lifecycle(async () => {
				if (await verifyConsole()) {
					const response = await text(["-s", SERIAL, "emu", "kill"]);
					if (!/(?:^|\n)OK$/.test(response))
						throw new Error(`Emulator console did not acknowledge stopping ${AVD}.`);
				} else if (await device()) {
					throw new Error(`Refusing to stop ${SERIAL}: its ${AVD} console cannot be verified.`);
				} else if (instance?.running()) {
					// Before the console is up, only terminate the process tree this runtime launched for pixel36.
					await instance.terminate();
				}
				const deadline = host.now() + STOP_MS;
				while ((await host.portOpen(PORT)) || instance?.running() || (await device())) {
					if (host.now() >= deadline)
						throw new Error(`${AVD} did not stop within ${STOP_MS / 1000}s.${diagnostics()}`);
					await host.wait(250);
				}
				instance = undefined;
				bootDeadline = undefined;
			});
		},
		async tap({ x, y }: Tap): Promise<void> {
			await input(["tap", integer(x, "x", 0, 32_767), integer(y, "y", 0, 32_767)]);
		},
		async swipe({ x1, y1, x2, y2, ms }: Swipe): Promise<void> {
			await input(
				[
					"swipe",
					integer(x1, "x1", 0, 32_767),
					integer(y1, "y1", 0, 32_767),
					integer(x2, "x2", 0, 32_767),
					integer(y2, "y2", 0, 32_767),
					integer(ms, "ms", 1, 5000),
				],
				10_000,
			);
		},
		async key({ name }: Key): Promise<void> {
			const code = KEYCODES.get(name);
			if (!code) throw new Error(`Unsupported Android key. Use one of: ${[...KEYCODES.keys()].join(", ")}.`);
			await input(["keyevent", code]);
		},
	};
}

const exec = promisify(execFile);

function sdkPath(...parts: string[]): string {
	const sdk =
		process.env.ANDROID_HOME || (process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Android", "Sdk"));
	if (!sdk) throw new Error("Set ANDROID_HOME to the Windows Android SDK (normally %LOCALAPPDATA%/Android/Sdk).");
	return join(sdk, ...parts);
}

function adbEnvironment(): NodeJS.ProcessEnv {
	// Do not let inherited settings redirect ADB to a remote host, another port, or another serial.
	const redirects = new Set([
		"ADB_SERVER_SOCKET",
		"ANDROID_ADB_SERVER_ADDRESS",
		"ANDROID_ADB_SERVER_PORT",
		"ANDROID_SERIAL",
	]);
	return Object.fromEntries(Object.entries(process.env).filter(([key]) => !redirects.has(key.toUpperCase())));
}

export function spawnAdb(args: string[], signal: AbortSignal) {
	return spawn(sdkPath("platform-tools", "adb.exe"), args, {
		env: adbEnvironment(),
		windowsHide: true,
		stdio: ["ignore", "pipe", "pipe"],
		signal,
	});
}

export async function adb(args: string[], timeout = 5000): Promise<Buffer> {
	try {
		const { stdout } = await exec(sdkPath("platform-tools", "adb.exe"), args, {
			env: adbEnvironment(),
			encoding: "buffer",
			windowsHide: true,
			timeout,
			maxBuffer: 16 * 1024 * 1024,
		});
		return stdout;
	} catch (cause) {
		const detail = cause instanceof Error ? cause.message.trim() : String(cause);
		throw new AdbError(`Local ADB command failed (limit ${timeout / 1000}s): ${detail}`, { cause });
	}
}

function portOpen(port: number): Promise<boolean> {
	return new Promise((resolve, reject) => {
		const socket = createConnection({ host: "127.0.0.1", port });
		socket.setTimeout(1000);
		socket.once("connect", () => {
			socket.destroy();
			resolve(true);
		});
		socket.once("timeout", () => socket.destroy(new Error(`Timed out checking local emulator port ${port}.`)));
		socket.once("error", (error: NodeJS.ErrnoException) => {
			if (error.code === "ECONNREFUSED") resolve(false);
			else reject(error);
		});
	});
}

function running(child: ChildProcess): boolean {
	return child.pid !== undefined && child.exitCode === null && child.signalCode === null;
}

// The SDK launcher starts QEMU as a console process. A hidden console is inherited
// by QEMU and netsimd; Node's windowsHide alone only hides the first process.
const hiddenLaunch = `
$ErrorActionPreference = 'Stop'
try {
    $options = @{
        FilePath = $env:PI_EMULATOR_EXE
        ArgumentList = $env:PI_EMULATOR_ARGS
        WindowStyle = 'Hidden'
        RedirectStandardOutput = $env:PI_EMULATOR_LOG
        RedirectStandardError = $env:PI_EMULATOR_STDERR
        PassThru = $true
        Wait = $true
    }
    $process = Start-Process @options
    exit $process.ExitCode
} catch {
    Add-Content -LiteralPath $env:PI_EMULATOR_LOG -Value $_.ToString()
    exit 1
}`;

async function launch(): Promise<EmulatorProcess> {
	const exe = sdkPath("emulator", "emulator.exe");
	const systemRoot = process.env.SystemRoot || "C:\\Windows";
	const powershell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
	const dir = mkdtempSync(join(tmpdir(), "pi-android-emulator-"));
	const log = join(dir, `${AVD}.log`);
	let child: ChildProcess;
	try {
		const fd = openSync(join(dir, "launcher.log"), "a");
		try {
			const args = [
				"-avd",
				AVD,
				"-port",
				String(PORT),
				"-no-window",
				"-gpu",
				"swiftshader",
				"-memory",
				"3072",
				"-no-audio",
				"-no-boot-anim",
			];
			const script = Buffer.from(hiddenLaunch, "utf16le").toString("base64");
			child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", script], {
				cwd: dirname(exe),
				windowsHide: true,
				stdio: ["ignore", fd, fd],
				env: {
					...process.env,
					PI_EMULATOR_EXE: exe,
					PI_EMULATOR_ARGS: args.join(" "),
					PI_EMULATOR_LOG: log,
					PI_EMULATOR_STDERR: join(dir, `${AVD}.stderr.log`),
				},
			});
			await once(child, "spawn");
		} finally {
			closeSync(fd);
		}
	} catch (cause) {
		throw new Error(`Could not launch ${AVD} with ${exe}. Emulator log: ${log}`, { cause });
	}
	child.unref();
	return {
		log,
		running: () => running(child),
		result: () => child.signalCode ?? `exit code ${child.exitCode ?? "unknown"}`,
		async terminate() {
			if (!running(child)) return;
			try {
				// The hidden launcher owns the whole process tree, including QEMU.
				await exec(join(systemRoot, "System32", "taskkill.exe"), ["/pid", String(child.pid), "/t", "/f"], {
					windowsHide: true,
					timeout: 5000,
				});
			} catch (cause) {
				if (running(child))
					throw new Error(`Could not stop the ${AVD} process that was launched. Emulator log: ${log}`, { cause });
			}
		},
	};
}

export const { frame, start, stop, tap, swipe, key, videoTransport } = createRuntime({
	adb,
	portOpen,
	launch,
	now: () => performance.now(),
	wait: sleep,
});
