import type { Context } from "@earendil-works/pi-roam/v1";
import { ErrorLine, type Held, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useCallback, useEffect, useRef, useState } from "react";
import { Emulator } from "./contract.ts";
import { LiveDevice, type LiveStatus } from "./live-device.tsx";
import styles from "./pane.module.css";
import type { VideoInput } from "./video-wire.ts";

type Frame = { status: string; png?: Uint8Array };
type DeviceKey = "back" | "home" | "recents" | "power" | "volume_up" | "volume_down" | "enter" | "delete";
type Point = { x: number; y: number };
type Swipe = { x1: number; y1: number; x2: number; y2: number; ms: number };
type Lifecycle = "start" | "stop";
const keys: ReadonlyArray<{ name: DeviceKey; label: string; short?: string }> = [
	{ name: "back", label: "Back" },
	{ name: "home", label: "Home" },
	{ name: "recents", label: "Recents" },
	{ name: "power", label: "Power" },
	{ name: "volume_down", label: "Volume down", short: "Vol −" },
	{ name: "volume_up", label: "Volume up", short: "Vol +" },
];

export function EmulatorPane() {
	const hold = useHeld(Emulator, {}, [] as const);
	if (hold.kind === "ready") return <ConnectedPane held={hold.held} />;
	return (
		<section className={styles.pane} aria-label="Android emulator">
			<output className={styles.empty}>
				{hold.kind === "loading" ? "Connecting to the emulator…" : "Android emulator unavailable."}
			</output>
			<ErrorLine
				text={
					hold.kind === "failed"
						? hold.error
						: hold.kind === "unavailable"
							? (hold.why ?? "Only the Pi owner can use this emulator.")
							: undefined
				}
			/>
		</section>
	);
}

function statusCopy(status: string | undefined, changing: Lifecycle | undefined, failed: boolean) {
	if (changing === "start") return { label: "Starting…", hint: "Starting the emulator…" };
	if (changing === "stop") return { label: "Stopping…", hint: "Stopping the emulator…" };
	if (failed) return { label: "Unavailable", hint: "Waiting to reconnect to the emulator…" };
	switch (status) {
		case "ready":
			return { label: "Ready", hint: "Waiting for the first screen image…" };
		case "booting":
			return { label: "Booting…", hint: "Android is starting…" };
		case "offline":
			return { label: "Offline", hint: "Start the emulator to see its screen." };
		case undefined:
			return { label: "Checking…", hint: "Checking the emulator…" };
		default:
			return { label: "Unavailable", hint: "The emulator is unavailable." };
	}
}

function ConnectedPane({ held }: { held: Held<typeof Emulator> }) {
	const remote = held.plain;
	const { overlap } = useAction(held);
	const fetchFrame = useCallback(() => overlap((ctx) => remote.frame(ctx)), [overlap, remote]);
	const attach = useCallback(async () => {
		const result = await overlap((ctx) => remote.attachVideo({}, ctx));
		if (result.kind === "failed") throw new Error(result.error);
		return result.value.url;
	}, [overlap, remote]);
	const root = useRef<HTMLElement>(null);
	const sendLive = useRef<((input: VideoInput) => boolean) | undefined>(undefined);
	const [video, setVideo] = useState<LiveStatus>("connecting");
	const live = video === "live";
	const flight = useRef<ReturnType<typeof fetchFrame>>(undefined);
	const refreshAfterInput = useRef<() => void>(undefined);
	const [frame, setFrame] = useState<Frame>();
	const [frameError, setFrameError] = useState<string>();
	const [commandError, setCommandError] = useState<string>();
	const commandSerial = useRef(0);
	const lifecycle = useRef<Lifecycle>(undefined);
	const [changing, setChanging] = useState<Lifecycle>();

	useEffect(() => {
		const pane = root.current;
		if (!pane || changing || live) return;
		let closed = false;
		let intersecting = typeof IntersectionObserver === "undefined";
		let polling = false;
		let urgent = false;
		let timer: number | undefined;
		const visible = () =>
			!closed &&
			!lifecycle.current &&
			intersecting &&
			document.visibilityState !== "hidden" &&
			(pane.checkVisibility?.({ visibilityProperty: true }) ?? pane.getClientRects().length > 0);

		function schedule(delay: number) {
			if (timer === undefined && !polling && visible()) timer = window.setTimeout(poll, delay);
		}

		function refresh() {
			if (!visible()) return;
			urgent = true;
			window.clearTimeout(timer);
			timer = undefined;
			schedule(0);
		}

		async function poll() {
			timer = undefined;
			if (!visible()) return;
			urgent = false;
			polling = true;
			let delay = 2000;
			try {
				// An earlier visibility/lifecycle effect may still be waiting on its last RPC.
				if (flight.current) await flight.current;
				if (!visible()) return;
				const request = fetchFrame();
				flight.current = request;
				const result = await request;
				if (flight.current === request) flight.current = undefined;
				if (!visible()) return;
				if (result.kind === "failed") {
					setFrameError(result.error);
					return;
				}
				const next = result.value;
				setFrame(next);
				setFrameError(undefined);
				delay =
					next.status === "ready"
						? video === "connecting"
							? 1500
							: 200
						: next.status === "booting"
							? 1000
							: 2000;
			} finally {
				polling = false;
				schedule(urgent ? 0 : delay);
			}
		}

		function updateVisibility() {
			if (visible()) schedule(0);
			else {
				window.clearTimeout(timer);
				timer = undefined;
			}
		}

		const observer =
			typeof IntersectionObserver === "undefined"
				? undefined
				: new IntersectionObserver(([entry]) => {
						intersecting = !!entry?.isIntersecting;
						updateVisibility();
					});
		observer?.observe(pane);
		refreshAfterInput.current = refresh;
		document.addEventListener("visibilitychange", updateVisibility);
		updateVisibility();
		return () => {
			closed = true;
			if (refreshAfterInput.current === refresh) refreshAfterInput.current = undefined;
			window.clearTimeout(timer);
			observer?.disconnect();
			document.removeEventListener("visibilitychange", updateVisibility);
		};
	}, [changing, fetchFrame, live, video]);

	async function change(next: Lifecycle) {
		if (lifecycle.current) return;
		lifecycle.current = next;
		setChanging(next);
		setVideo("connecting");
		setCommandError(undefined);
		setFrameError(undefined);
		commandSerial.current += 1;
		try {
			const result = await overlap((ctx) => (next === "start" ? remote.start(ctx) : remote.stop(ctx)));
			if (result.kind === "done") setFrame({ status: next === "start" ? "booting" : "offline" });
			else setCommandError(`Could not ${next} the emulator: ${result.error}`);
		} finally {
			lifecycle.current = undefined;
			setChanging(undefined);
		}
	}

	const ready = frame?.status === "ready" && !changing && !frameError;
	async function control(call: (ctx: Context) => Promise<null>) {
		if (!ready || lifecycle.current) return;
		const serial = ++commandSerial.current;
		setCommandError(undefined);
		const result = await overlap(call);
		if (result.kind === "done") refreshAfterInput.current?.();
		else if (serial === commandSerial.current) setCommandError(result.error);
	}

	const running = frame?.status === "ready" || frame?.status === "booting";
	const statusUnknown = !frame && !!frameError;
	const { label, hint } = statusCopy(frame?.status, changing, !!frameError);
	const press = (name: DeviceKey) => {
		if (!live || !sendLive.current?.({ type: "key", name })) void control((ctx) => remote.key({ name }, ctx));
	};

	return (
		<section ref={root} className={styles.pane} aria-label="Android emulator">
			<div className={styles.bar}>
				<output className={styles.status} data-ready={ready}>
					{ready
						? live
							? "Live video"
							: video === "fallback"
								? "Ready · Screenshots"
								: "Ready · Connecting video…"
						: label}
				</output>
				<div className={styles.actions}>
					<button
						type="button"
						className={styles.primary}
						disabled={!!changing || (frame?.status !== "offline" && !statusUnknown)}
						onClick={() => change("start")}
					>
						Start
					</button>
					<button
						type="button"
						disabled={!!changing || (!running && !statusUnknown)}
						onClick={() => change("stop")}
					>
						Stop
					</button>
				</div>
			</div>
			{ready ? (
				<div className={styles.viewport}>
					{!live &&
						(frame?.png?.length ? (
							<DeviceScreen
								png={frame.png}
								tap={(point) => control((ctx) => remote.tap(point, ctx))}
								swipe={(motion) => control((ctx) => remote.swipe(motion, ctx))}
								press={press}
							/>
						) : (
							<div className={styles.empty}>{hint}</div>
						))}
					<LiveDevice attach={attach} sendRef={sendLive} status={setVideo} />
				</div>
			) : (
				<div className={styles.empty}>{hint}</div>
			)}
			<fieldset className={styles.controls} aria-label="Android controls">
				{keys.map(({ name, label, short }) => (
					<button
						key={name}
						type="button"
						disabled={!ready}
						aria-label={label}
						title={label}
						onClick={() => press(name)}
					>
						{short ?? label}
					</button>
				))}
			</fieldset>
			<ErrorLine text={frameError ? `Could not read the emulator screen: ${frameError}` : undefined} />
			<ErrorLine text={commandError} />
		</section>
	);
}

/** Map the content painted by object-fit: contain, excluding the surrounding letterbox. */
function geometry(img: HTMLImageElement) {
	const box = img.getBoundingClientRect();
	const width = img.naturalWidth;
	const height = img.naturalHeight;
	if (!box.width || !box.height || !width || !height) return undefined;
	const scale = Math.min(box.width / width, box.height / height);
	const left = box.left + (box.width - width * scale) / 2;
	const top = box.top + (box.height - height * scale) / 2;
	return { width, height, scale, left, top };
}

function toPixels(view: NonNullable<ReturnType<typeof geometry>>, clientX: number, clientY: number) {
	const x = Math.floor((clientX - view.left) / view.scale);
	const y = Math.floor((clientY - view.top) / view.scale);
	return { x: Math.max(0, Math.min(view.width - 1, x)), y: Math.max(0, Math.min(view.height - 1, y)) };
}

type Gesture = {
	id: number;
	clientX: number;
	clientY: number;
	view: NonNullable<ReturnType<typeof geometry>>;
	started: number;
};

function DeviceScreen({
	png,
	tap,
	swipe,
	press,
}: {
	png: Uint8Array;
	tap: (point: Point) => void;
	swipe: (motion: Swipe) => void;
	press: (key: DeviceKey) => void;
}) {
	const image = useRef<HTMLImageElement>(null);
	const gesture = useRef<Gesture>(undefined);
	const [url, setUrl] = useState<string>();
	const [broken, setBroken] = useState<string>();
	useEffect(() => {
		const url = URL.createObjectURL(new Blob([new Uint8Array(png)], { type: "image/png" }));
		setUrl(url);
		return () => URL.revokeObjectURL(url);
	}, [png]);

	if (!url || url === broken) {
		return (
			<div className={styles.empty}>
				{broken ? "Could not display the screen image. Retrying…" : "Loading screen…"}
			</div>
		);
	}

	return (
		<div
			className={styles.screen}
			role="application"
			aria-label="Android screen. Escape for Back; Enter and Backspace or Delete for Android keys."
			aria-keyshortcuts="Escape Enter Backspace Delete"
			// biome-ignore lint/a11y/noNoninteractiveTabindex: The remote Android screen needs focus to receive its keyboard shortcuts.
			tabIndex={0}
			onKeyDown={(event) => {
				if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing)
					return;
				const name =
					event.key === "Escape"
						? "back"
						: event.key === "Enter"
							? "enter"
							: event.key === "Backspace" || event.key === "Delete"
								? "delete"
								: undefined;
				if (!name) return;
				event.preventDefault();
				event.stopPropagation();
				if (!event.repeat) press(name);
			}}
			onPointerDown={(event) => {
				const img = image.current;
				if (!img || event.button !== 0 || !event.isPrimary || gesture.current) return;
				const view = geometry(img);
				if (!view) return;
				const { clientX, clientY } = event;
				if (
					clientX < view.left ||
					clientY < view.top ||
					clientX >= view.left + view.width * view.scale ||
					clientY >= view.top + view.height * view.scale
				) {
					return;
				}
				gesture.current = { id: event.pointerId, clientX, clientY, view, started: event.timeStamp };
				event.currentTarget.focus({ preventScroll: true });
				event.currentTarget.setPointerCapture(event.pointerId);
			}}
			onPointerUp={(event) => {
				const start = gesture.current;
				if (!start || start.id !== event.pointerId) return;
				gesture.current = undefined;
				const view = image.current && geometry(image.current);
				// A rotation or a pane resize can take place while the pointer is down.
				if (
					!view ||
					view.width !== start.view.width ||
					view.height !== start.view.height ||
					view.scale !== start.view.scale ||
					view.left !== start.view.left ||
					view.top !== start.view.top
				) {
					return;
				}
				const { x: x1, y: y1 } = toPixels(view, start.clientX, start.clientY);
				const { x: x2, y: y2 } = toPixels(view, event.clientX, event.clientY);
				if (Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 6) tap({ x: x1, y: y1 });
				else if (x1 !== x2 || y1 !== y2) {
					const ms = Math.max(100, Math.min(1000, Math.round(event.timeStamp - start.started)));
					swipe({ x1, y1, x2, y2, ms });
				}
			}}
			onLostPointerCapture={(event) => {
				if (gesture.current?.id === event.pointerId) gesture.current = undefined;
			}}
			onPointerCancel={(event) => {
				if (gesture.current?.id === event.pointerId) gesture.current = undefined;
			}}
		>
			<img
				ref={image}
				src={url}
				alt=""
				draggable={false}
				onError={() => {
					gesture.current = undefined;
					setBroken(url);
				}}
			/>
		</div>
	);
}
