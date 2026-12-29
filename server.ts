import { pluginFile } from "@earendil-works/chord/plugins";
import { type Ctx, contribute, defineFacet, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { abortWhenLost, admitOwner, Http, LinkOpened, type WebSocketHandle } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { Emulator } from "./contract.ts";
import { androidEmulatorPlugin } from "./plugin.ts";
import { frame, key, start, stop, swipe, tap, videoTransport } from "./runtime.ts";
import { keyPackets, openScreen, touchPacket } from "./scrcpy.ts";
import { HEADER, videoInput } from "./video-wire.ts";

const PATH = androidEmulatorPlugin.route("live");
const JAR = "vendor/scrcpy/scrcpy-server-v5.2";
const MAX_BUFFER = 512 * 1024;
let watching = false;

export default defineFacet((host) => {
	host.serve(
		Emulator,
		(_params, _principal, _admitted, context) => {
			const signIns = context.get(SignIns, {});
			return {
				frame,
				start: () => start().then(() => null),
				stop: () => stop().then(() => null),
				tap: (point) => tap(point).then(() => null),
				swipe: (gesture) => swipe(gesture).then(() => null),
				key: (event) => key(event).then(() => null),
				attachVideo: (_args, ctx) => {
					const principal = ctx.principal;
					if (principal?.kind !== "person" || principal.signIn === undefined)
						throw new Error("Sign in to view live video.");
					return signIns.urlToken({ signIn: principal.signIn, path: PATH }, ctx);
				},
			};
		},
		{ admit: admitOwner, untraced: true },
	);
	contribute(host, androidEmulatorPlugin.id("video-route"), (self) => {
		const links = self.registry(LinkOpened);
		self.contribute(Http, {
			sockets: {
				[PATH]: (socket, request, ctx) => {
					// Do not accept a cookie-only upgrade from another web page. This route requires the
					// single-use, path-bound token minted by the owner RPC above.
					if (!request.query.has("pi-roam-token")) return socket.close(4403, "Live view token required");
					const release = links.value(request, () => socket.close(4403, "Sign-in ended"));
					if (release) socket.once("close", release);
					return attach(socket, ctx);
				},
			},
		});
	});
});

async function attach(socket: WebSocketHandle, ctx: Ctx) {
	const principal = ctx.principal as PiRoamPrincipal | undefined;
	if (principal?.kind !== "person" || principal.signIn === undefined) return socket.close(4403, "Owner only");
	// The token identifies the sign-in. Still hold the owner-only object for as long as we stream.
	const owner = await ctx.get(Emulator, {}).catch(() => undefined);
	if (!owner) return socket.close(4403, "Owner only");
	if (socket.readyState !== socket.OPEN || watching) {
		owner.release();
		return socket.close(4409, "Live view already in use");
	}
	watching = true;
	const lost = new AbortController();
	let screen: Awaited<ReturnType<typeof openScreen>> | undefined;
	let size: { width: number; height: number } | undefined;
	let finger: { x: number; y: number } | undefined;
	let sent = 0;
	let acked = 0;
	const lift = () => {
		if (finger && size && screen) screen.send(touchPacket("up", finger.x, finger.y, size.width, size.height));
		finger = undefined;
	};
	socket.once("close", () => {
		lift();
		lost.abort();
		owner.release();
		watching = false;
	});
	lost.signal.addEventListener("abort", () => socket.close(4403, "Live view ended"), { once: true });
	abortWhenLost(owner, "frame", lost, ctx);
	const active = () => socket.readyState === socket.OPEN && !lost.signal.aborted;
	socket.on("message", (data: unknown, binary: boolean) => {
		if (!active() || binary || !screen) return;
		const input = videoInput(String(data));
		if (!input) return;
		if (input.type === "ack") {
			acked = Math.min(sent, acked + input.bytes);
		} else if (input.type === "key") {
			screen.send(keyPackets(input.name));
		} else if (size) {
			if (input.action === "down" ? finger !== undefined : finger === undefined) return;
			screen.send(touchPacket(input.action, input.x, input.y, size.width, size.height));
			finger = input.action === "up" ? undefined : input;
		}
	});
	try {
		const transport = await videoTransport();
		if (!active()) return;
		screen = await openScreen(
			transport,
			pluginFile(JAR),
			lost.signal,
			(event) => {
				if (!active()) return;
				if (event.kind === "size") {
					lift();
					size = event;
					socket.send(JSON.stringify(event));
					return;
				}
				if (socket.bufferedAmount > MAX_BUFFER || sent - acked > 2 * MAX_BUFFER) {
					socket.close(4410, "Live view fell behind");
					return;
				}
				const packet = Buffer.allocUnsafe(HEADER + event.data.length);
				packet[0] = Number(event.key);
				packet.writeDoubleBE(event.timestamp, 1);
				event.data.copy(packet, HEADER);
				socket.send(packet, { binary: true });
				sent += packet.length;
			},
			() => socket.close(4411, "Android encoder stopped"),
		);
	} catch (error) {
		if (active()) {
			console.warn("Pi Roam Android Emulator: live video unavailable", error);
			socket.close(4411, "Android encoder unavailable");
		}
	}
}
