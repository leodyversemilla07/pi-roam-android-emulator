// scrcpy 5.2 framing and input layout, informed by narkaTee/pi-roam-android
// (MIT, Copyright 2026 Jan Ullrich; see vendor/scrcpy/NOTICE-pi-roam-android-MIT).
import { checkValue, int, lit, num, obj, oneOf, type Static, union } from "@earendil-works/pi-roam/v1";

export const HEADER = 9; // key flag and timestamp (Float64 BE), then Annex B H.264.
export const Key = oneOf("back", "home", "recents", "power", "volume_up", "volume_down", "enter", "delete");
const unit = num({ min: 0, max: 1 });
const Input = union([
	obj({ type: lit("touch"), action: oneOf("down", "move", "up"), x: unit, y: unit }),
	obj({ type: lit("key"), name: Key }),
	obj({ type: lit("ack"), bytes: int({ min: 0, max: 4_194_304 }) }),
]);

export type VideoInput = Static<typeof Input>;

export function videoInput(text: string): VideoInput | undefined {
	if (text.length > 256) return undefined;
	try {
		const value: unknown = JSON.parse(text);
		return checkValue(Input, value) === undefined ? (value as VideoInput) : undefined;
	} catch {
		return undefined;
	}
}

/** AVC profile from the Annex B sequence parameter set, for WebCodecs. */
export function codecOf(bytes: Uint8Array) {
	for (let i = 0; i + 6 < bytes.length; i++) {
		if (bytes[i] === 0 && bytes[i + 1] === 0 && bytes[i + 2] === 1 && (bytes[i + 3]! & 31) === 7) {
			return `avc1.${Array.from(bytes.subarray(i + 4, i + 7), (b) => b.toString(16).padStart(2, "0")).join("")}`;
		}
	}
	return undefined;
}
