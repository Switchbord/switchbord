/**
 * AppSync event payloads for contract v2 (BORD-1111, impl/adr/rt.md §4.2).
 *
 * A changes frame is a contiguous run `fromSeq..toSeq` that serialises to at
 * most REALTIME_FRAME_TARGET_BYTES, so a storm becomes few events. Every
 * change is re-validated with the contract parser before it can be published.
 * Errors name an index or seq, never a value.
 */
import {
	APPSYNC_MAX_EVENT_BYTES,
	isRealtimeSignal,
	parseRealtimeChange,
	REALTIME_EVENT_VERSION,
	REALTIME_FRAME_TARGET_BYTES,
	REALTIME_UUID_PATTERN,
	type RealtimeChange,
	type RealtimeChangesFrame,
	type RealtimeFrame,
	type RealtimeSignal,
	type RealtimeSignalFrame,
} from "../v2/contract";

export class RealtimeFrameError extends Error {
	override readonly name = "RealtimeFrameError";
}

export const utf8ByteLength = (value: string): number =>
	Buffer.byteLength(value, "utf8");

export const serializeRealtimeFrame = (frame: RealtimeFrame): string =>
	JSON.stringify(frame);

/** Upper bound of a changes frame without its changes (16-digit seqs). */
const FRAME_ENVELOPE_BYTES = utf8ByteLength(
	JSON.stringify({
		v: REALTIME_EVENT_VERSION,
		kind: "changes",
		workspaceId: "00000000-0000-0000-0000-000000000000",
		fromSeq: Number.MAX_SAFE_INTEGER,
		toSeq: Number.MAX_SAFE_INTEGER,
		changes: [],
	}),
);

const assertWorkspaceId = (workspaceId: string): void => {
	if (
		typeof workspaceId !== "string" ||
		!REALTIME_UUID_PATTERN.test(workspaceId)
	) {
		throw new RealtimeFrameError("workspaceId must be a lowercase UUID");
	}
};

/**
 * Splits strictly increasing changes into contiguous frames of at most
 * `targetBytes` each (a seq gap, e.g. after pruning, starts a new frame).
 */
export const buildRealtimeChangesFrames = (
	workspaceId: string,
	changes: readonly RealtimeChange[],
	options: { readonly targetBytes?: number } = {},
): RealtimeChangesFrame[] => {
	assertWorkspaceId(workspaceId);
	const targetBytes = options.targetBytes ?? REALTIME_FRAME_TARGET_BYTES;
	const frames: RealtimeChangesFrame[] = [];
	let run: RealtimeChange[] = [];
	let runBytes = FRAME_ENVELOPE_BYTES;
	let previousSeq = 0;
	const closeRun = () => {
		if (run.length === 0) return;
		frames.push({
			v: REALTIME_EVENT_VERSION,
			kind: "changes",
			workspaceId,
			fromSeq: run[0].seq,
			toSeq: run[run.length - 1].seq,
			changes: run,
		});
		run = [];
		runBytes = FRAME_ENVELOPE_BYTES;
	};
	for (const [index, raw] of changes.entries()) {
		const change = parseRealtimeChange(raw);
		if (!change)
			throw new RealtimeFrameError(`invalid change at index ${index}`);
		if (change.seq <= previousSeq) {
			throw new RealtimeFrameError(
				`change seqs must be strictly increasing (index ${index})`,
			);
		}
		const size = utf8ByteLength(JSON.stringify(change));
		if (FRAME_ENVELOPE_BYTES + size > APPSYNC_MAX_EVENT_BYTES) {
			throw new RealtimeFrameError(
				`change seq ${change.seq} exceeds the AppSync event limit`,
			);
		}
		const contiguous = change.seq === previousSeq + 1;
		if (run.length > 0 && (!contiguous || runBytes + 1 + size > targetBytes)) {
			closeRun();
		}
		runBytes += (run.length > 0 ? 1 : 0) + size;
		run.push(change);
		previousSeq = change.seq;
	}
	closeRun();
	return frames;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Unsequenced best-effort signal (connector-draft-run lifecycle). */
export const buildRealtimeSignalFrame = (
	workspaceId: string,
	signal: RealtimeSignal,
	payload: Readonly<Record<string, unknown>>,
): RealtimeSignalFrame => {
	assertWorkspaceId(workspaceId);
	if (!isRealtimeSignal(signal)) {
		throw new RealtimeFrameError("unknown realtime signal");
	}
	if (!isPlainObject(payload)) {
		throw new RealtimeFrameError("signal payload must be a plain object");
	}
	let normalized: unknown;
	try {
		normalized = JSON.parse(JSON.stringify(payload));
	} catch {
		throw new RealtimeFrameError("signal payload must be JSON-serialisable");
	}
	if (!isPlainObject(normalized)) {
		throw new RealtimeFrameError("signal payload must be a plain object");
	}
	const frame: RealtimeSignalFrame = {
		v: REALTIME_EVENT_VERSION,
		kind: "signal",
		workspaceId,
		signal,
		payload: normalized,
	};
	if (
		utf8ByteLength(serializeRealtimeFrame(frame)) > REALTIME_FRAME_TARGET_BYTES
	) {
		throw new RealtimeFrameError("signal frame exceeds the frame target size");
	}
	return frame;
};
