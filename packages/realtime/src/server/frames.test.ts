import { describe, expect, it } from "vitest";
import {
	APPSYNC_MAX_EVENT_BYTES,
	parseRealtimeFrame,
	REALTIME_FRAME_TARGET_BYTES,
	type RealtimeChange,
	type RealtimeChangesFrame,
} from "../v2/contract";
import {
	buildRealtimeChangesFrames,
	buildRealtimeSignalFrame,
	RealtimeFrameError,
	serializeRealtimeFrame,
} from "./frames";
import { CONVERSATION, makeChange, WS_A } from "./test-fakes";

const bytes = (value: string) => Buffer.byteLength(value, "utf8");

const padded = (seq: number, padBytes: number): RealtimeChange => ({
	...makeChange(seq),
	fields: { status: "sent", changed: ["x".repeat(padBytes)] },
});

const expectContiguousCover = (
	frames: readonly RealtimeChangesFrame[],
	seqs: readonly number[],
) => {
	expect(frames.flatMap((f) => f.changes.map((c) => c.seq))).toEqual(seqs);
	for (const frame of frames) {
		const serialized = serializeRealtimeFrame(frame);
		// Every frame is exactly what the browser parser accepts.
		expect(parseRealtimeFrame(serialized)).toEqual(frame);
		expect(frame.toSeq - frame.fromSeq + 1).toBe(frame.changes.length);
	}
};

describe("changes frames", () => {
	it("one contiguous run ⇒ one frame that round-trips through parseRealtimeFrame", () => {
		const frames = buildRealtimeChangesFrames(
			WS_A,
			[1, 2, 3].map((s) => makeChange(s)),
		);
		expect(frames).toHaveLength(1);
		expect(frames[0]).toMatchObject({
			v: 2,
			kind: "changes",
			workspaceId: WS_A,
			fromSeq: 1,
			toSeq: 3,
		});
		expectContiguousCover(frames, [1, 2, 3]);
		expect(Object.keys(frames[0])).toEqual([
			"v",
			"kind",
			"workspaceId",
			"fromSeq",
			"toSeq",
			"changes",
		]);
	});

	it("a seq gap (pruned rows) starts a new frame: frames stay contiguous", () => {
		const frames = buildRealtimeChangesFrames(
			WS_A,
			[4, 5, 9, 10, 11].map((s) => makeChange(s)),
		);
		expect(frames.map((f) => [f.fromSeq, f.toSeq])).toEqual([
			[4, 5],
			[9, 11],
		]);
		expectContiguousCover(frames, [4, 5, 9, 10, 11]);
	});

	it("splits to stay within the frame target size", () => {
		const changes = Array.from({ length: 40 }, (_, i) => padded(i + 1, 1000));
		const frames = buildRealtimeChangesFrames(WS_A, changes, {
			targetBytes: 8 * 1024,
		});
		expect(frames.length).toBeGreaterThan(4);
		for (const frame of frames) {
			expect(bytes(serializeRealtimeFrame(frame))).toBeLessThanOrEqual(
				8 * 1024,
			);
		}
		expectContiguousCover(
			frames,
			changes.map((c) => c.seq),
		);
		// Adjacent frames meet exactly: no seq lost or repeated at a split.
		for (let i = 1; i < frames.length; i++) {
			expect(frames[i].fromSeq).toBe(frames[i - 1].toSeq + 1);
		}
	});

	it("a 2,000-change storm fits REALTIME_FRAME_TARGET_BYTES frames", () => {
		const changes = Array.from({ length: 2000 }, (_, i) => padded(i + 1, 150));
		const frames = buildRealtimeChangesFrames(WS_A, changes);
		expect(frames.length).toBeGreaterThan(1);
		for (const frame of frames) {
			expect(bytes(serializeRealtimeFrame(frame))).toBeLessThanOrEqual(
				REALTIME_FRAME_TARGET_BYTES,
			);
		}
		expectContiguousCover(
			frames,
			changes.map((c) => c.seq),
		);
	});

	it("validates every change with the contract parser (no payload echo)", () => {
		const bad = {
			...makeChange(2),
			ids: { conversationId: "NOT-A-UUID-private-marker" },
		};
		const error = (() => {
			try {
				buildRealtimeChangesFrames(WS_A, [makeChange(1), bad]);
			} catch (caught) {
				return caught as Error;
			}
			return null;
		})();
		expect(error).toBeInstanceOf(RealtimeFrameError);
		expect(error?.message).toBe("invalid change at index 1");
		expect(error?.message).not.toContain("private-marker");
		expect(() =>
			buildRealtimeChangesFrames(WS_A, [
				{
					...makeChange(1),
					type: "message.deleted",
				} as unknown as RealtimeChange,
			]),
		).toThrow(RealtimeFrameError);
	});

	it("rejects unordered or duplicate seqs, a bad workspace id and an empty list", () => {
		expect(() =>
			buildRealtimeChangesFrames(WS_A, [makeChange(2), makeChange(1)]),
		).toThrow(/strictly increasing/);
		expect(() =>
			buildRealtimeChangesFrames(WS_A, [makeChange(1), makeChange(1)]),
		).toThrow(/strictly increasing/);
		expect(() =>
			buildRealtimeChangesFrames(WS_A.toUpperCase(), [makeChange(1)]),
		).toThrow(RealtimeFrameError);
		expect(buildRealtimeChangesFrames(WS_A, [])).toEqual([]);
	});

	it("a single change above the AppSync event limit is refused", () => {
		expect(() =>
			buildRealtimeChangesFrames(WS_A, [padded(1, APPSYNC_MAX_EVENT_BYTES)]),
		).toThrow(/exceeds the AppSync event limit/);
	});
});

describe("signal frames", () => {
	it("builds a frame the browser parser accepts", () => {
		const frame = buildRealtimeSignalFrame(
			WS_A,
			"connector_draft_run_started",
			{
				conversationId: CONVERSATION,
				attempt: 1,
			},
		);
		expect(frame).toEqual({
			v: 2,
			kind: "signal",
			workspaceId: WS_A,
			signal: "connector_draft_run_started",
			payload: { conversationId: CONVERSATION, attempt: 1 },
		});
		expect(parseRealtimeFrame(serializeRealtimeFrame(frame))).toEqual(frame);
	});

	it("rejects unknown signals, non-object or unserialisable payloads and oversized frames", () => {
		expect(() => buildRealtimeSignalFrame(WS_A, "typing" as never, {})).toThrow(
			RealtimeFrameError,
		);
		expect(() =>
			buildRealtimeSignalFrame(WS_A, "connector_draft_run_failed", [] as never),
		).toThrow(RealtimeFrameError);
		expect(() =>
			buildRealtimeSignalFrame(WS_A, "connector_draft_run_failed", {
				n: BigInt(1),
			}),
		).toThrow(RealtimeFrameError);
		expect(() =>
			buildRealtimeSignalFrame(WS_A, "connector_draft_run_failed", {
				pad: "z".repeat(REALTIME_FRAME_TARGET_BYTES),
			}),
		).toThrow(RealtimeFrameError);
		expect(() =>
			buildRealtimeSignalFrame("not-a-uuid", "connector_draft_run_failed", {}),
		).toThrow(RealtimeFrameError);
	});
});
