// scrcpy 5.2's socket layout, informed by narkaTee/pi-roam-android (MIT notice in licenses/pi-roam-android-MIT.txt).
import { randomInt } from "node:crypto";
import { connect, type Socket } from "node:net";
import { setTimeout as pause } from "node:timers/promises";
import { adb, spawnAdb } from "./runtime.ts";

const VERSION = "5.2";
const MAX_PACKET = 2 * 1024 * 1024;
const KEYCODES = { back: 4, home: 3, recents: 187, power: 26, volume_up: 24, volume_down: 25, enter: 66, delete: 67 };

type Event =
	| { kind: "size"; width: number; height: number }
	| { kind: "frame"; key: boolean; timestamp: number; data: Buffer };

export class VideoReader {
	#bytes = Buffer.alloc(0);
	#codec = false;
	#config: Buffer | undefined;

	read(bytes: Buffer): Event[] {
		this.#bytes = Buffer.concat([this.#bytes, bytes]);
		const events: Event[] = [];
		if (!this.#codec) {
			if (this.#bytes.length < 4) return events;
			if (this.#bytes.toString("ascii", 0, 4) !== "h264") throw new Error("Android did not provide H.264 video.");
			this.#codec = true;
			this.#bytes = this.#bytes.subarray(4);
		}
		while (this.#bytes.length >= 12) {
			const flags = this.#bytes.readUInt32BE();
			if (flags >= 0x80000000) {
				const width = this.#bytes.readUInt32BE(4);
				const height = this.#bytes.readUInt32BE(8);
				if (width < 1 || height < 1 || width > 4096 || height > 4096) throw new Error("Invalid video size.");
				events.push({ kind: "size", width, height });
				this.#config = undefined;
				this.#bytes = this.#bytes.subarray(12);
				continue;
			}
			const length = this.#bytes.readUInt32BE(8);
			if (!length || length > MAX_PACKET) throw new Error("Invalid scrcpy video packet length.");
			const end = 12 + length;
			if (this.#bytes.length < end) break;
			const data = this.#bytes.subarray(12, end);
			if ((flags & 0x40000000) !== 0) this.#config = data;
			else {
				const key = (flags & 0x20000000) !== 0;
				const timestamp = (flags & 0x1fffffff) * 2 ** 32 + this.#bytes.readUInt32BE(4);
				events.push({
					kind: "frame",
					key,
					timestamp,
					data: key && this.#config ? Buffer.concat([this.#config, data]) : data,
				});
			}
			this.#bytes = this.#bytes.subarray(end);
		}
		return events;
	}
}

export function touchPacket(action: "down" | "move" | "up", x: number, y: number, width: number, height: number) {
	const packet = Buffer.alloc(32);
	packet[0] = 2;
	packet[1] = action === "down" ? 0 : action === "up" ? 1 : 2;
	// Pointer ID 0: this stream has a single controlling viewer and a single finger.
	packet.writeInt32BE(Math.min(width - 1, Math.floor(x * width)), 10);
	packet.writeInt32BE(Math.min(height - 1, Math.floor(y * height)), 14);
	packet.writeUInt16BE(width, 18);
	packet.writeUInt16BE(height, 20);
	packet.writeUInt16BE(action === "up" ? 0 : 0xffff, 22);
	return packet;
}

export function keyPackets(name: keyof typeof KEYCODES) {
	const data = Buffer.alloc(28);
	data.writeInt32BE(KEYCODES[name], 2);
	data[15] = 1;
	data.writeInt32BE(KEYCODES[name], 16);
	return data;
}

/** An accepted socket may close immediately until ADB's device-side endpoint exists. */
function dial(port: number, signal: AbortSignal, first: boolean): Promise<{ socket: Socket; bytes: Buffer }> {
	return new Promise((resolve, reject) => {
		const socket = connect({ host: "127.0.0.1", port, signal });
		// The only caller installs its own handlers immediately after the await. Keep an error listener in the meantime.
		socket.on("error", reject);
		socket.once("close", () => reject(new Error("Video socket closed.")));
		socket.setTimeout(1100, () => socket.destroy(new Error("Video socket took too long.")));
		const ready = (bytes: Buffer) => {
			socket.pause();
			socket.setTimeout(0);
			socket.setNoDelay(true);
			resolve({ socket, bytes });
		};
		if (first)
			socket.once("data", (data: Buffer) => ready(data.subarray(1))); // drop scrcpy's dummy byte
		else socket.once("connect", () => ready(Buffer.alloc(0)));
	});
}

export async function openScreen(
	transport: string,
	jar: string,
	signal: AbortSignal,
	onEvent: (event: Event) => void,
	onEnd: (error?: Error) => void,
) {
	const id = randomInt(1, 0x7fffffff).toString(16).padStart(8, "0");
	const guest = `/data/local/tmp/pi-roam-scrcpy-${id}.jar`;
	const run = (...args: string[]) => adb(["-t", transport, ...args]);
	const lifetime = new AbortController();
	const cut = AbortSignal.any([signal, lifetime.signal]);
	let port = 0;
	let video: Socket | undefined;
	let control: Socket | undefined;
	let stderr = "";
	let pushed = false;
	let closed = false;

	const close = () => {
		if (closed) return;
		closed = true;
		signal.removeEventListener("abort", close);
		lifetime.abort();
		video?.destroy();
		control?.destroy();
		if (port) void run("forward", "--remove", `tcp:${port}`).catch(() => undefined);
		if (pushed) void run("shell", "rm", "-f", guest).catch(() => undefined);
	};
	const end = (error?: Error) => {
		if (closed) return;
		close();
		onEnd(error);
	};
	try {
		cut.throwIfAborted();
		await run("push", jar, guest);
		pushed = true;
		cut.throwIfAborted();
		port = Number((await run("forward", "tcp:0", `localabstract:scrcpy_${id}`)).toString().trim());
		if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("ADB did not open a video tunnel.");
		cut.throwIfAborted();
		signal.addEventListener("abort", close, { once: true });
		const command =
			`CLASSPATH=${guest} app_process / com.genymobile.scrcpy.Server ${VERSION} scid=${id} ` +
			"audio=false video_codec=h264 max_size=1200 max_fps=30 video_bit_rate=2000000 " +
			"tunnel_forward=true send_device_meta=false clipboard_autosync=false cleanup=false log_level=warn";
		const process = spawnAdb(["-t", transport, "shell", command], cut);
		const log = (data: Buffer) => {
			stderr = (stderr + data.toString("utf8")).slice(-2048);
		};
		process.stdout.on("data", log);
		process.stderr.on("data", log);
		let startupError: Error | undefined;
		let streaming = false;
		const processEnded = (error: Error) => {
			startupError = error;
			if (streaming) end(error);
		};
		process.once("error", processEnded);
		process.once("exit", () => processEnded(new Error(`scrcpy ended.${stderr ? ` ${stderr.trim()}` : ""}`)));
		let first: Buffer | undefined;
		let connectError: unknown;
		const startupDeadline = performance.now() + 7500;
		while (!video && performance.now() < startupDeadline) {
			if (startupError) throw startupError;
			cut.throwIfAborted();
			try {
				const result = await dial(port, cut, true);
				video = result.socket;
				first = result.bytes;
			} catch (error) {
				connectError = error;
				await pause(125, undefined, { signal: cut });
			}
		}
		if (!video || !first)
			throw new Error(`Android's live video encoder did not start. ${stderr.trim()} ${connectError ?? ""}`);
		control = (await dial(port, cut, false)).socket;
		cut.throwIfAborted();
		if (startupError) throw startupError;
		const reader = new VideoReader();
		const read = (bytes: Buffer) => {
			if (closed) return;
			try {
				for (const event of reader.read(bytes)) onEvent(event);
			} catch (error) {
				end(error instanceof Error ? error : new Error(String(error)));
			}
		};
		streaming = true;
		for (const s of [video, control]) {
			s.on("error", end);
			s.once("close", () => end());
		}
		read(first);
		video.on("data", read);
		video.resume();
		// No device-to-host control messages are used (clipboard syncing is off).
		control.resume();
		return {
			close,
			send(bytes: Buffer) {
				if (!closed && control && control.writableLength < 4096) control.write(bytes);
			},
		};
	} catch (error) {
		close();
		throw error;
	}
}
