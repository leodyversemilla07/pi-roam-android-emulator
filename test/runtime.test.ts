import assert from "node:assert/strict";
import test from "node:test";
import { createRuntime } from "../runtime.ts";

const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX2sAAAAASUVORK5CYII=",
	"base64",
);
const CONSOLE_NAME = "-s emulator-5580 emu avd name";
const CONSOLE_KILL = "-s emulator-5580 emu kill";
const SCREENSHOT = "-t 7 exec-out screencap -p";
const GUEST_STATE = "-t 7 shell getprop sys.boot_completed; getprop ro.boot.qemu.avd_name";

function fakeRuntime(beforeScreenshot?: () => Promise<void>) {
	const calls: string[] = [];
	const state = {
		console: false,
		adbPort: false,
		device: "",
		transport: "transport_id:7",
		consoleName: "pixel36",
		consoleError: false,
		guestName: "pixel36",
		booted: false,
		launches: 0,
		terminations: 0,
		running: false,
		ignoresKill: false,
		png: PNG,
		time: 0,
	};
	const runtime = createRuntime({
		async adb(args) {
			const command = args.join(" ");
			calls.push(command);
			switch (command) {
				case "devices -l":
					return Buffer.from(
						`List of devices attached\r\nemulator-5554 device transport_id:8\r\nphone device transport_id:9\r\n${state.device ? `emulator-5580\t${state.device} ${state.transport}\r\n` : ""}`,
					);
				case CONSOLE_NAME:
					if (state.consoleError) throw new Error("console read timed out");
					return Buffer.from(`${state.consoleName}\r\r\nOK\r\n`);
				case CONSOLE_KILL:
					if (!state.ignoresKill) {
						state.console = state.running = false;
						state.device = "";
					}
					return Buffer.from("OK: killing emulator, bye bye\r\r\nOK\r\n");
				case GUEST_STATE:
					return Buffer.from(`${state.booted ? "1" : ""}\r\n${state.guestName}\r\n`);
				case SCREENSHOT:
					await beforeScreenshot?.();
					return state.png;
				default:
					assert.match(command, /^-t 7 shell input /);
					return Buffer.alloc(0);
			}
		},
		async portOpen(port) {
			assert.ok(port === 5580 || port === 5581);
			return port === 5580 ? state.console : state.adbPort;
		},
		async launch() {
			state.launches++;
			state.running = true;
			return {
				log: "pixel36.log",
				running: () => state.running,
				result: () => "exit code 1",
				async terminate() {
					state.terminations++;
					state.running = false;
				},
			};
		},
		now: () => state.time,
		async wait(ms) {
			state.time += ms;
		},
	});
	return { runtime, calls, state };
}

test("serializes repeated starts, waits for the guest to boot, returns raw PNG, and stops the verified AVD", async () => {
	const { runtime, state, calls } = fakeRuntime();
	assert.deepEqual(await runtime.frame(), { status: "offline" });
	await Promise.all([runtime.start(), runtime.start()]);
	assert.equal(state.launches, 1);
	assert.deepEqual(await runtime.frame(), { status: "booting" });
	state.console = true;
	state.device = "offline";
	assert.deepEqual(await runtime.frame(), { status: "booting" });
	state.device = "device";
	assert.deepEqual(await runtime.frame(), { status: "booting" });
	state.booted = true;
	assert.deepEqual(await runtime.frame(), { status: "ready", png: PNG });
	assert.deepEqual(calls.slice(-4), ["devices -l", CONSOLE_NAME, GUEST_STATE, SCREENSHOT]);
	await runtime.stop();
	assert.deepEqual(calls.slice(-3), [CONSOLE_NAME, CONSOLE_KILL, "devices -l"]);
	assert.equal(state.terminations, 0);
	assert.deepEqual(await runtime.frame(), { status: "offline" });
});

test("refuses to control a different AVD at the reserved console, even if ADB lists its serial", async () => {
	const { runtime, state, calls } = fakeRuntime();
	Object.assign(state, { console: true, consoleName: "pixel36-copy", device: "device", booted: true });
	for (const operation of [runtime.frame, runtime.start, runtime.stop, () => runtime.tap({ x: 1, y: 2 })]) {
		await assert.rejects(operation, /AVD is not pixel36/);
	}
	assert.equal(state.launches, 0);
	assert.ok(calls.every((command) => command === "devices -l" || command === CONSOLE_NAME));
});

test("refuses the reserved ADB port when the console is unavailable", async () => {
	const { runtime, state } = fakeRuntime();
	state.adbPort = true;
	await assert.rejects(runtime.start(), /5580\/5581 are not available/);
	state.device = "device";
	await assert.rejects(runtime.stop(), /Refusing to stop/);
	assert.equal(state.launches, 0);
});

test("adopts an already running AVD without launching it again, but rejects the wrong guest transport", async () => {
	const { runtime, state, calls } = fakeRuntime();
	Object.assign(state, { console: true, device: "device", booted: true });
	await runtime.start();
	assert.equal(state.launches, 0);
	state.guestName = "foreign-avd";
	await assert.rejects(runtime.frame(), /transport 7 is not the pixel36 AVD/);
	await assert.rejects(runtime.key({ name: "home" }), /transport 7 is not the pixel36 AVD/);
	assert.ok(!calls.some((command) => command === SCREENSHOT || command.includes("shell input")));
});

test("makes only fixed input commands with validated decimal arguments and allowed keys", async () => {
	const { runtime, state, calls } = fakeRuntime();
	await assert.rejects(runtime.tap({ x: Number.NaN, y: 0 }), /x must be an integer/);
	await assert.rejects(runtime.tap({ x: 1.1, y: 0 }), /x must be an integer/);
	await assert.rejects(runtime.tap({ x: 0, y: -1 }), /y must be an integer/);
	await assert.rejects(runtime.swipe({ x1: 0, y1: 0, x2: 0, y2: 0, ms: 5001 }), /ms must be an integer/);
	await assert.rejects(runtime.key({ name: "home; reboot" }), /Unsupported Android key/);
	await assert.rejects(runtime.key({ name: "constructor" }), /Unsupported Android key/);
	assert.equal(calls.length, 0);
	Object.assign(state, { console: true, device: "device", booted: true });
	await runtime.tap({ x: 1079, y: 2399 });
	await runtime.swipe({ x1: 30, y1: 90, x2: 10, y2: 20, ms: 250 });
	const names = ["back", "home", "recents", "power", "volume_up", "volume_down", "enter", "delete"];
	for (const name of names) await runtime.key({ name });
	assert.deepEqual(
		calls.filter((command) => command.startsWith("-t 7 shell input ")),
		[
			"-t 7 shell input tap 1079 2399",
			"-t 7 shell input swipe 30 90 10 20 250",
			...[4, 3, 187, 26, 24, 25, 66, 67].map((code) => `-t 7 shell input keyevent ${code}`),
		],
	);
	assert.equal(calls.filter((command) => command === CONSOLE_NAME).length, 10);
});

test("bounds boot reporting and can terminate its own launch before the console starts", async () => {
	const { runtime, state, calls } = fakeRuntime();
	await runtime.start();
	Object.assign(state, { console: true, consoleError: true, device: "device" });
	assert.deepEqual(await runtime.frame(), { status: "booting" });
	state.time = 300_000;
	await assert.rejects(runtime.frame(), /did not finish booting.*pixel36\.log/);
	await assert.rejects(runtime.stop(), /Cannot verify pixel36/);
	assert.ok(!calls.includes(CONSOLE_KILL));
	assert.equal(state.terminations, 0);
	Object.assign(state, { console: false, device: "" });
	await runtime.stop();
	assert.equal(state.terminations, 1);
});

test("reports emulator exit, malformed screenshots, and missing transport IDs", async () => {
	const { runtime, state } = fakeRuntime();
	await runtime.start();
	state.running = false;
	await assert.rejects(runtime.frame(), /exited \(exit code 1\).*pixel36\.log/);
	Object.assign(state, {
		console: true,
		device: "device",
		booted: true,
		transport: "",
		png: Buffer.from("not a PNG"),
	});
	await assert.rejects(runtime.frame(), /did not report a transport ID/);
	state.transport = "transport_id:7";
	await assert.rejects(runtime.frame(), /returned no complete PNG/);
});

test("delivers a tap while a previous, coalesced screenshot is still in flight", { timeout: 1000 }, async () => {
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const { runtime, state, calls } = fakeRuntime(() => {
		entered.resolve();
		return release.promise;
	});
	Object.assign(state, { console: true, device: "device", booted: true });
	const frame = runtime.frame();
	await entered.promise;
	const otherViewer = runtime.frame();
	try {
		await runtime.tap({ x: 781, y: 1165 });
		assert.equal(calls.at(-1), "-t 7 shell input tap 781 1165");
		assert.equal(calls.filter((command) => command === SCREENSHOT).length, 1);
	} finally {
		release.resolve();
	}
	assert.deepEqual(await frame, { status: "ready", png: PNG });
	assert.deepEqual(await otherViewer, { status: "ready", png: PNG });
});

test("stopping the AVD invalidates a screenshot already in flight", { timeout: 1000 }, async () => {
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const { runtime, state } = fakeRuntime(() => {
		entered.resolve();
		return release.promise;
	});
	Object.assign(state, { console: true, device: "device", booted: true });
	const frame = runtime.frame();
	await entered.promise;
	try {
		await runtime.stop();
	} finally {
		release.resolve();
	}
	assert.deepEqual(await frame, { status: "booting" });
	assert.deepEqual(await runtime.frame(), { status: "offline" });
});

test("bounds shutdown if a verified emulator fails to exit", async () => {
	const { runtime, state } = fakeRuntime();
	Object.assign(state, { console: true, device: "offline", ignoresKill: true });
	await assert.rejects(runtime.stop(), /did not stop within 30s/);
	assert.equal(state.time, 30_000);
	assert.equal(state.terminations, 0);
});
