import { type PointerEvent as ReactPointerEvent, type RefObject, useEffect, useRef, useState } from "react";
import styles from "./pane.module.css";
import { codecOf, HEADER, type VideoInput } from "./video-wire.ts";

export type LiveStatus = "connecting" | "live" | "fallback";

export function LiveDevice({
	attach,
	status,
	sendRef,
}: {
	attach: () => Promise<string>;
	status: (value: LiveStatus) => void;
	sendRef: RefObject<((input: VideoInput) => boolean) | undefined>;
}) {
	const canvas = useRef<HTMLCanvasElement>(null);
	const container = useRef<HTMLDivElement>(null);
	const [live, setLive] = useState(false);
	const finger = useRef<{ id: number; x: number; y: number }>(undefined);

	useEffect(() => {
		const present = canvas.current;
		const root = container.current;
		if (!present || !root || typeof VideoDecoder === "undefined") {
			status("fallback");
			return;
		}
		const context = present.getContext("2d", { alpha: false, desynchronized: true });
		if (!context) {
			status("fallback");
			return;
		}
		const target = present;
		const paint = context;
		let disposed = false;
		let visible = typeof IntersectionObserver === "undefined";
		let epoch = 0;
		let socket: WebSocket | undefined;
		let decoder: VideoDecoder | undefined;
		let retry: number | undefined;
		let deadline: number | undefined;
		let connecting = false;
		let painted = false;
		let errors = 0;
		const showing = () =>
			!disposed && visible && document.visibilityState !== "hidden" && root.getClientRects().length > 0;
		const send = (input: VideoInput) => {
			if (socket?.readyState !== WebSocket.OPEN) return false;
			if (input.type === "touch" && input.action === "move" && socket.bufferedAmount > 4096) return true;
			socket.send(JSON.stringify(input));
			return true;
		};
		sendRef.current = send;
		const closeDecoder = () => {
			const previous = decoder;
			decoder = undefined;
			if (previous && previous.state !== "closed") previous.close();
		};
		const disconnect = () => {
			epoch++;
			connecting = painted = false;
			window.clearTimeout(retry);
			window.clearTimeout(deadline);
			const prior = socket;
			socket = undefined;
			prior?.close();
			closeDecoder();
			finger.current = undefined;
			if (!disposed) setLive(false);
		};
		function fail(attempt: number) {
			if (attempt !== epoch || !showing()) return;
			disconnect();
			if (++errors <= 1) {
				status("connecting");
				retry = window.setTimeout(() => void connectVideo(), 700);
			} else status("fallback");
		}
		async function connectVideo() {
			if (!showing() || socket || connecting || errors > 1) return;
			const attempt = ++epoch;
			connecting = true;
			status("connecting");
			deadline = window.setTimeout(() => fail(attempt), 14_000);
			try {
				const path = await attach();
				if (!showing() || epoch !== attempt) return;
				const url = new URL(path, location.href);
				if (url.origin !== location.origin) throw new Error("Live video must come from this Pi.");
				url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
				const ws = new WebSocket(url);
				socket = ws;
				connecting = false;
				ws.binaryType = "arraybuffer";
				ws.onclose = () => fail(attempt);
				ws.onerror = () => fail(attempt);
				ws.onmessage = (message) => {
					if (attempt !== epoch || !showing()) return;
					if (typeof message.data === "string") {
						// The only text event denotes a new encoder session (initial size or rotation).
						closeDecoder();
						finger.current = undefined;
						return;
					}
					if (!(message.data instanceof ArrayBuffer) || message.data.byteLength <= HEADER) return;
					const bytes = new Uint8Array(message.data);
					const key = bytes[0] === 1;
					const payload = bytes.subarray(HEADER);
					try {
						if (!decoder && key) {
							const codec = codecOf(payload);
							if (!codec) return;
							const next = new VideoDecoder({
								output(frame) {
									try {
										if (decoder !== next || attempt !== epoch || !showing()) return;
										if (target.width !== frame.displayWidth) target.width = frame.displayWidth;
										if (target.height !== frame.displayHeight) target.height = frame.displayHeight;
										paint.drawImage(frame, 0, 0);
										if (!painted) {
											painted = true;
											window.clearTimeout(deadline);
											setLive(true);
											status("live");
										}
									} finally {
										frame.close();
									}
								},
								error: () => fail(attempt),
							});
							decoder = next;
							next.configure({ codec, optimizeForLatency: true });
						}
						if (decoder && decoder.decodeQueueSize > 6) return fail(attempt);
						decoder?.decode(
							new EncodedVideoChunk({
								type: key ? "key" : "delta",
								timestamp: new DataView(message.data).getFloat64(1),
								data: payload,
							}),
						);
						send({ type: "ack", bytes: bytes.byteLength });
					} catch {
						fail(attempt);
					}
				};
			} catch {
				fail(attempt);
			}
		}
		function update() {
			if (showing()) void connectVideo();
			else {
				disconnect();
				errors = 0;
				status("connecting");
			}
		}
		const observer =
			typeof IntersectionObserver === "undefined"
				? undefined
				: new IntersectionObserver(([entry]) => {
						visible = !!entry?.isIntersecting;
						update();
					});
		observer?.observe(root);
		document.addEventListener("visibilitychange", update);
		update();
		return () => {
			disposed = true;
			disconnect();
			if (sendRef.current === send) sendRef.current = undefined;
			document.removeEventListener("visibilitychange", update);
			observer?.disconnect();
		};
	}, [attach, sendRef, status]);

	function position(event: ReactPointerEvent) {
		const current = canvas.current;
		if (!current) return undefined;
		const box = current.getBoundingClientRect();
		const scale = Math.min(box.width / current.width, box.height / current.height);
		if (!scale) return undefined;
		const width = current.width * scale;
		const height = current.height * scale;
		return {
			x: (event.clientX - box.left - (box.width - width) / 2) / width,
			y: (event.clientY - box.top - (box.height - height) / 2) / height,
		};
	}
	function lift(event: ReactPointerEvent) {
		const last = finger.current;
		if (!last || last.id !== event.pointerId) return;
		finger.current = undefined;
		const at = position(event) ?? last;
		sendRef.current?.({ type: "touch", action: "up", x: clamp(at.x), y: clamp(at.y) });
	}
	return (
		<div
			ref={container}
			className={`${styles.screen} ${styles.liveSurface}`}
			data-live={live}
			aria-hidden={!live}
			role="application"
			aria-label="Live Android screen"
			tabIndex={live ? 0 : -1}
			onKeyDown={(event) => {
				if (event.repeat || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
				const name =
					event.key === "Escape"
						? "back"
						: event.key === "Enter"
							? "enter"
							: event.key === "Backspace" || event.key === "Delete"
								? "delete"
								: undefined;
				if (name && sendRef.current?.({ type: "key", name })) event.preventDefault();
			}}
			onPointerDown={(event) => {
				if (!live || finger.current || !event.isPrimary || event.button !== 0) return;
				const at = position(event);
				if (!at || at.x < 0 || at.y < 0 || at.x >= 1 || at.y >= 1) return;
				if (!sendRef.current?.({ type: "touch", action: "down", ...at })) return;
				finger.current = { id: event.pointerId, ...at };
				event.currentTarget.focus({ preventScroll: true });
				event.currentTarget.setPointerCapture(event.pointerId);
			}}
			onPointerMove={(event) => {
				if (finger.current?.id !== event.pointerId) return;
				const at = position(event);
				if (!at) return;
				const x = clamp(at.x);
				const y = clamp(at.y);
				finger.current = { id: event.pointerId, x, y };
				sendRef.current?.({ type: "touch", action: "move", x, y });
			}}
			onPointerUp={lift}
			onPointerCancel={lift}
			onLostPointerCapture={lift}
		>
			<canvas ref={canvas} />
		</div>
	);
}

function clamp(value: number) {
	return Math.max(0, Math.min(1, value));
}
