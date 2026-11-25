import { createClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	CONNECTOR_DRAFT_RUN_COMPLETED,
	MESSAGE_RECEIVED,
} from "./broadcast-events";

const channelMock = vi.hoisted(() => vi.fn());
const removeChannelMock = vi.hoisted(() => vi.fn());
// BORD-1102 RT-3: request-recording tests swap in a real supabase-js client.
const clientRef = vi.hoisted(() => ({ current: undefined as unknown }));

vi.mock("./admin-client", () => ({
	createAdminClient: () =>
		clientRef.current ?? {
			channel: channelMock,
			removeChannel: removeChannelMock,
		},
}));

// Tripwire: counts evaluations of @repo/realtime/server (the AppSync relay).
const relayLoads = vi.hoisted(() => ({ count: 0 }));
const relay = vi.hoisted(() => ({
	scheduleRealtimeFlush: vi.fn(),
	publishRealtimeSignal: vi.fn(),
}));
vi.mock("@repo/realtime/server", () => {
	relayLoads.count += 1;
	return relay;
});

const { broadcastEvent } = await import("./broadcast");

const WORKSPACE = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const RUN = "0f0e0d0c-0b0a-4908-8706-050403020100";

describe("broadcastEvent", () => {
	beforeEach(() => {
		channelMock.mockReset();
		removeChannelMock.mockReset();
		removeChannelMock.mockResolvedValue(undefined);
	});

	it("publishes webhook message broadcasts as private workspace channel messages", async () => {
		const httpSend = vi.fn().mockResolvedValue({ success: true });
		const channel = { httpSend };
		channelMock.mockReturnValue(channel);

		await broadcastEvent("workspace-123", MESSAGE_RECEIVED, {
			conversationId: "conversation-123",
		});

		expect(channelMock).toHaveBeenCalledWith(
			"workspace:workspace-123:messages",
			{
				config: { private: true },
			},
		);
		expect(httpSend).toHaveBeenCalledWith(MESSAGE_RECEIVED, {
			conversationId: "conversation-123",
		});
		expect(removeChannelMock).toHaveBeenCalledWith(channel);
	});

	it("logs but does not throw when realtime publish fails", async () => {
		const error = new Error("realtime unavailable");
		const httpSend = vi.fn().mockRejectedValue(error);
		const channel = { httpSend };
		const consoleError = vi
			.spyOn(console, "error")
			.mockImplementation(() => undefined);
		channelMock.mockReturnValue(channel);

		try {
			await expect(
				broadcastEvent("workspace-123", MESSAGE_RECEIVED, {
					conversationId: "conversation-123",
				}),
			).resolves.toBeUndefined();

			expect(consoleError).toHaveBeenCalledWith(
				"[broadcast] Failed to publish message_received to workspace channel:",
				error,
			);
			expect(removeChannelMock).not.toHaveBeenCalled();
		} finally {
			consoleError.mockRestore();
		}
	});
});

// ---------------------------------------------------------------------------
// BORD-1102 RT-3 (ADR RT §4.4): the REALTIME_BACKEND hook. A real supabase-js
// client with a recording fetch captures every HTTP request broadcastEvent
// makes; with the flag off they must equal today's requests exactly.
// ---------------------------------------------------------------------------

type RecordedRequest = {
	readonly method: string;
	readonly url: string;
	readonly headers: Record<string, string>;
	readonly body: string | null;
};

const recorded: RecordedRequest[] = [];

const recordingFetch = vi.fn(
	async (input: RequestInfo | URL, init?: RequestInit) => {
		const request = new Request(input, init);
		recorded.push({
			method: request.method,
			url: request.url,
			headers: Object.fromEntries(request.headers.entries()),
			body: init?.body === undefined ? null : await request.text(),
		});
		return new Response("{}", {
			status: 202,
			headers: { "content-type": "application/json" },
		});
	},
);

const recordBroadcast = async (
	backend: string | undefined,
	event: Parameters<typeof broadcastEvent>[1] = MESSAGE_RECEIVED,
	payload: unknown = { conversationId: "c-1", messageId: "m-1" },
) => {
	vi.stubEnv("REALTIME_BACKEND", backend);
	recorded.length = 0;
	clientRef.current = createClient(
		"https://rt3-recording.supabase.co",
		"service-role-test",
		{
			auth: { persistSession: false, autoRefreshToken: false },
			global: { fetch: recordingFetch as unknown as typeof fetch },
		},
	);
	await broadcastEvent(WORKSPACE, event, payload);
	return recorded.map((request) => ({ ...request }));
};

describe("broadcastEvent REALTIME_BACKEND hook (RT-3)", () => {
	beforeEach(() => {
		vi.stubGlobal("fetch", recordingFetch);
		recordingFetch.mockClear();
		relay.scheduleRealtimeFlush.mockReset();
		relay.publishRealtimeSignal.mockReset();
	});

	afterEach(() => {
		clientRef.current = undefined;
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	// Must run before the flag-on cases (the tripwire counts evaluations).
	it("flag off: exactly today's Supabase request for every non-appsync value, and the relay is never imported", async () => {
		const baseline = await recordBroadcast(undefined);
		expect(baseline).toHaveLength(1);
		expect(baseline[0]).toMatchObject({
			method: "POST",
			url: expect.stringMatching(
				/^https:\/\/rt3-recording\.supabase\.co\/realtime\/v1\/api\/broadcast\?/,
			),
		});
		expect(JSON.parse(baseline[0].body ?? "null")).toEqual({
			messages: [
				{
					topic: `workspace:${WORKSPACE}:messages`,
					event: MESSAGE_RECEIVED,
					payload: { conversationId: "c-1", messageId: "m-1" },
					private: true,
				},
			],
		});
		for (const value of [
			"",
			"supabase",
			" SUPABASE ",
			"appsync-v2",
			"off",
			"true",
		]) {
			expect(await recordBroadcast(value)).toEqual(baseline);
		}
		expect(relayLoads.count).toBe(0);
		expect(relay.scheduleRealtimeFlush).not.toHaveBeenCalled();
		expect(relay.publishRealtimeSignal).not.toHaveBeenCalled();
	});

	it("both: today's Supabase request plus one relay flush for the workspace", async () => {
		const baseline = await recordBroadcast(undefined);
		expect(await recordBroadcast(" Both ")).toEqual(baseline);
		expect(relay.scheduleRealtimeFlush).toHaveBeenCalledTimes(1);
		expect(relay.scheduleRealtimeFlush.mock.calls[0][0]).toBe(WORKSPACE);
		expect(relay.publishRealtimeSignal).not.toHaveBeenCalled();
	});

	it("both: connector draft run events also publish a signal", async () => {
		const payload = { runId: RUN, conversationId: RUN, status: "completed" };
		const baseline = await recordBroadcast(
			undefined,
			CONNECTOR_DRAFT_RUN_COMPLETED,
			payload,
		);
		expect(
			await recordBroadcast("both", CONNECTOR_DRAFT_RUN_COMPLETED, payload),
		).toEqual(baseline);
		expect(relay.scheduleRealtimeFlush).toHaveBeenCalledTimes(1);
		expect(relay.publishRealtimeSignal).toHaveBeenCalledTimes(1);
		expect(relay.publishRealtimeSignal.mock.calls[0].slice(0, 3)).toEqual([
			WORKSPACE,
			CONNECTOR_DRAFT_RUN_COMPLETED,
			payload,
		]);
	});

	it("appsync: no Supabase request at all, only the relay", async () => {
		expect(await recordBroadcast("appsync")).toEqual([]);
		expect(recordingFetch).not.toHaveBeenCalled();
		expect(relay.scheduleRealtimeFlush).toHaveBeenCalledTimes(1);
	});

	it("a failing relay never throws and never blocks the Supabase broadcast", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		relay.scheduleRealtimeFlush.mockImplementation(() => {
			throw new Error("relay down");
		});
		const baseline = await recordBroadcast(undefined);
		await expect(recordBroadcast("both")).resolves.toEqual(baseline);
	});
});
