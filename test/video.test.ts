import assert from "node:assert/strict";
import test from "node:test";
import { keyPackets, touchPacket, VideoReader } from "../scrcpy.ts";
import { codecOf, videoInput } from "../video-wire.ts";

const description = Buffer.from("68323634800000000000021c000004b0", "hex");
const sps = Buffer.from("000000016742c029", "hex");
const idr = Buffer.from("0000000165", "hex");

function packet(flag: number, timestamp: number, bytes: Buffer) {
	const header = Buffer.alloc(12);
	header.writeUInt32BE(flag, 0);
	header.writeUInt32BE(timestamp, 4);
	header.writeUInt32BE(bytes.length, 8);
	return Buffer.concat([header, bytes]);
}

test("reads fragmented scrcpy 5.2 session metadata, config and picture frames", () => {
	const reader = new VideoReader();
	const stream = Buffer.concat([
		description,
		packet(0x40000000, 0, sps),
		packet(0x20000000, 10, idr),
		packet(1, 120, idr),
	]);
	const events = Array.from(stream).flatMap((byte) => reader.read(Buffer.of(byte)));
	assert.deepEqual(events, [
		{ kind: "size", width: 540, height: 1200 },
		{ kind: "frame", key: true, timestamp: 10, data: Buffer.concat([sps, idr]) },
		{ kind: "frame", key: false, timestamp: 2 ** 32 + 120, data: idr },
	]);
	assert.equal(codecOf(sps), "avc1.42c029");
	assert.equal(codecOf(idr), undefined);
});

test("resets video configuration on encoder size changes", () => {
	const reader = new VideoReader();
	reader.read(Buffer.concat([description, packet(0x40000000, 0, sps)]));
	const size = Buffer.from("80000000000004b00000021c", "hex");
	assert.deepEqual(reader.read(Buffer.concat([size, packet(0x20000000, 20, idr)])), [
		{ kind: "size", width: 1200, height: 540 },
		{ kind: "frame", key: true, timestamp: 20, data: idr },
	]);
});

test("rejects malformed stream headers and oversized data before buffering the body", () => {
	assert.throws(() => new VideoReader().read(Buffer.from("h265")), /H\.264/);
	assert.throws(() => new VideoReader().read(Buffer.from("6832363480000000ffffffff00000001", "hex")), /video size/);
	const bad = Buffer.from("000000000000000000200001", "hex");
	assert.throws(() => new VideoReader().read(Buffer.concat([description, bad])), /packet length/);
});

test("allows normalized touch and known keys, not arbitrary ADB commands", () => {
	assert.deepEqual(videoInput('{"type":"touch","action":"down","x":0.5,"y":1}'), {
		type: "touch",
		action: "down",
		x: 0.5,
		y: 1,
	});
	assert.deepEqual(videoInput('{"type":"key","name":"back"}'), { type: "key", name: "back" });
	assert.equal(videoInput('{"type":"touch","action":"up","x":1.02,"y":1}'), undefined);
	assert.equal(videoInput('{"type":"key","name":"menu; sh"}'), undefined);
	assert.equal(videoInput('{"type":"shell","command":"input"}'), undefined);
	assert.equal(videoInput('{"type":"ack","bytes":-1}'), undefined);
});

test("uses bounded encoded coordinates and scrcpy's key down/up framing", () => {
	const down = touchPacket("down", 1, 0.5, 540, 1200);
	assert.equal(down.length, 32);
	assert.equal(down.readUInt16BE(), 0x0200);
	assert.deepEqual([down.readInt32BE(10), down.readInt32BE(14)], [539, 600]);
	assert.deepEqual([down.readUInt16BE(18), down.readUInt16BE(20)], [540, 1200]);
	assert.equal(touchPacket("up", 1, 0.5, 540, 1200).readUInt16BE(22), 0);
	const back = keyPackets("back");
	assert.deepEqual([back.length, back[1], back.readInt32BE(2), back[15], back.readInt32BE(16)], [28, 0, 4, 1, 4]);
});
