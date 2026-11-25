import { describe, expect, it } from "vitest";
import {
	parseRealtimeChange,
	parseRealtimeFrame,
	parseWorkspaceChannelPath,
	REALTIME_CHANGE_TYPES,
	realtimePublishesToAppSync,
	realtimePublishesToSupabase,
	resolveClientRealtimeBackend,
	resolveRealtimeBackend,
	workspaceChannelPath,
} from "./contract";

const WS = "0b9b1c7e-5d2a-4f53-9c3e-8a1d2b3c4d5e";
const OTHER_WS = "7f6e5d4c-3b2a-4190-8f7e-6d5c4b3a2910";
const CHANNEL_SEGMENT = "0123456789abcdef";
const CONV = "11111111-2222-4333-8444-555555555555";

const change = (seq: number, overrides: Record<string, unknown> = {}) => ({
	v: 2,
	seq,
	type: "message.created",
	ids: { conversationId: CONV },
	fields: { status: "received", direction: "inbound" },
	at: "2026-11-18T18:00:00.000Z",
	...overrides,
});

describe("workspace channel path", () => {
	it("builds and parses the one channel a ticket authorizes", () => {
		const path = workspaceChannelPath(WS, CHANNEL_SEGMENT);
		expect(path).toBe(`/ws/${WS}/${CHANNEL_SEGMENT}`);
		expect(parseWorkspaceChannelPath(path)).toEqual({
			workspaceId: WS,
			channelKey: CHANNEL_SEGMENT,
		});
	});

	it.each([
		["wildcard namespace", "/ws/*"],
		["wildcard key", `/ws/${WS}/*`],
		["trailing slash", `/ws/${WS}/${CHANNEL_SEGMENT}/`],
		["extra segment", `/ws/${WS}/${CHANNEL_SEGMENT}/typing`],
		["missing key", `/ws/${WS}`],
		["uppercase workspace", `/ws/${WS.toUpperCase()}/${CHANNEL_SEGMENT}`],
		["uppercase key", `/ws/${WS}/${CHANNEL_SEGMENT.toUpperCase()}`],
		["other namespace", `/default/${WS}/${CHANNEL_SEGMENT}`],
		["no leading slash", `ws/${WS}/${CHANNEL_SEGMENT}`],
		["double slash", `//ws/${WS}/${CHANNEL_SEGMENT}`],
		["short key", `/ws/${WS}/0123`],
		["dot segment", `/ws/${WS}/../${OTHER_WS}`],
	])("rejects %s", (_label, path) => {
		expect(parseWorkspaceChannelPath(path)).toBeNull();
	});

	it("refuses to build a channel from a non-canonical id or key", () => {
		expect(() =>
			workspaceChannelPath(WS.toUpperCase(), CHANNEL_SEGMENT),
		).toThrow();
		expect(() => workspaceChannelPath(WS, "*")).toThrow();
		expect(() => workspaceChannelPath("*", CHANNEL_SEGMENT)).toThrow();
	});
});

describe("frames", () => {
	it("accepts a contiguous changes frame, as an object or a JSON string", () => {
		const frame = {
			v: 2,
			kind: "changes",
			workspaceId: WS,
			fromSeq: 7,
			toSeq: 8,
			changes: [change(7), change(8, { type: "message.status" })],
		};
		expect(parseRealtimeFrame(frame)).toEqual(frame);
		expect(parseRealtimeFrame(JSON.stringify(frame))).toEqual(frame);
	});

	it.each([
		[
			"gap inside the frame",
			{ fromSeq: 7, toSeq: 8, changes: [change(7), change(9)] },
		],
		[
			"count does not match the range",
			{ fromSeq: 7, toSeq: 9, changes: [change(7), change(8)] },
		],
		["empty frame", { fromSeq: 7, toSeq: 6, changes: [] }],
		["seq zero", { fromSeq: 0, toSeq: 0, changes: [change(0)] }],
		[
			"unknown change type",
			{
				fromSeq: 1,
				toSeq: 1,
				changes: [change(1, { type: "message.deleted" })],
			},
		],
		[
			"non-uuid id",
			{
				fromSeq: 1,
				toSeq: 1,
				changes: [change(1, { ids: { conversationId: "x" } })],
			},
		],
		[
			"unknown id key",
			{
				fromSeq: 1,
				toSeq: 1,
				changes: [change(1, { ids: { contactId: CONV } })],
			},
		],
		[
			"nested field",
			{
				fromSeq: 1,
				toSeq: 1,
				changes: [change(1, { fields: { body: { text: "hi" } } })],
			},
		],
	])("rejects a changes frame with %s", (_label, overrides) => {
		expect(
			parseRealtimeFrame({
				v: 2,
				kind: "changes",
				workspaceId: WS,
				...overrides,
			}),
		).toBeNull();
	});

	it("accepts a known signal and rejects unknown kinds, versions and workspaces", () => {
		const signal = {
			v: 2,
			kind: "signal",
			workspaceId: WS,
			signal: "connector_draft_run_started",
			payload: { conversationId: CONV, runId: "run-1", status: "started" },
		};
		expect(parseRealtimeFrame(signal)).toEqual(signal);
		expect(parseRealtimeFrame({ ...signal, signal: "typing" })).toBeNull();
		expect(parseRealtimeFrame({ ...signal, kind: "other" })).toBeNull();
		expect(parseRealtimeFrame({ ...signal, v: 1 })).toBeNull();
		expect(parseRealtimeFrame({ ...signal, workspaceId: "*" })).toBeNull();
		expect(parseRealtimeFrame("not json")).toBeNull();
		expect(parseRealtimeFrame(null)).toBeNull();
	});

	it("keeps every change type parseable", () => {
		for (const [index, type] of REALTIME_CHANGE_TYPES.entries()) {
			expect(parseRealtimeChange(change(index + 1, { type }))?.type).toBe(type);
		}
	});
});

describe("flags", () => {
	it("keeps today's Supabase path unless the literal appsync or both is set", () => {
		for (const value of [
			undefined,
			null,
			"",
			"supabase",
			"AppSync2",
			"true",
			"1",
		]) {
			expect(resolveRealtimeBackend(value)).toBe("supabase");
		}
		expect(resolveRealtimeBackend(" APPSYNC ")).toBe("appsync");
		expect(resolveRealtimeBackend("both")).toBe("both");
		expect(realtimePublishesToSupabase("supabase")).toBe(true);
		expect(realtimePublishesToSupabase("both")).toBe(true);
		expect(realtimePublishesToSupabase("appsync")).toBe(false);
		expect(realtimePublishesToAppSync("supabase")).toBe(false);
		expect(realtimePublishesToAppSync("both")).toBe(true);
	});

	it("selects the browser transport only for the literal appsync", () => {
		expect(resolveClientRealtimeBackend(undefined)).toBe("supabase");
		expect(resolveClientRealtimeBackend("both")).toBe("supabase");
		expect(resolveClientRealtimeBackend("appsync")).toBe("appsync");
	});
});
