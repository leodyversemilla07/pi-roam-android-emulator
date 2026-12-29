import { bytes, int, method, obj, opt, Server, str } from "@earendil-works/pi-roam/v1";
import { androidEmulatorPlugin } from "./plugin.ts";

/** The owner's console for the SDK's local development AVD. No arbitrary shell method. */
export const Emulator = androidEmulatorPlugin.remote("device", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	methods: {
		frame: method(undefined, obj({ status: str(), png: opt(bytes()) })),
		attachVideo: method(obj({}), obj({ url: str() })),
		start: method(),
		stop: method(),
		tap: method(obj({ x: int(), y: int() })),
		swipe: method(obj({ x1: int(), y1: int(), x2: int(), y2: int(), ms: int() })),
		key: method(obj({ name: str() })),
	},
});
