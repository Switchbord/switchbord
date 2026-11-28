import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeToWorkspace, workspaceChannelNames } from "./subscribe";

describe("subscribeToWorkspace", () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it("subscribes to private workspace broadcast channels with self delivery enabled", async () => {
		const channels: Array<{
			name: string;
			options: unknown;
			on: ReturnType<typeof vi.fn>;
			subscribe: ReturnType<typeof vi.fn>;
		}> = [];
		const authUnsubscribe = vi.fn();
		const setAuth = vi.fn();
		const client = {
			// biome-ignore lint/suspicious/noExplicitAny: intentionally exercising unsubscribe compatibility through the public return object
			removeChannel: vi.fn((channel: any) => {
				expect(channels).toContain(channel);
			}),
			auth: {
				getSession: vi.fn().mockResolvedValue({
					data: { session: { access_token: "jwt-token" } },
				}),
				onAuthStateChange: vi.fn(() => ({
					data: { subscription: { unsubscribe: authUnsubscribe } },
				})),
			},
			realtime: { setAuth },
			channel: vi.fn((name: string, options: unknown) => {
				const channel = {
					name,
					options,
					on: vi.fn(() => channel),
					subscribe: vi.fn(() => channel),
				};
				channels.push(channel);
				return channel;
			}),
		} as unknown as SupabaseClient;

		const subscription = subscribeToWorkspace(client, "workspace-123", {});
		await vi.waitFor(() => expect(channels).toHaveLength(3));

		expect(setAuth).toHaveBeenCalledWith("jwt-token");
		expect(channels.map((channel) => channel.name)).toEqual([
			"workspace:workspace-123:messages",
			"workspace:workspace-123:conversations",
			"workspace:workspace-123:typing",
		]);
		for (const channel of channels) {
			expect(channel.options).toEqual({
				config: {
					broadcast: { self: true },
					private: true,
				},
			});
			expect(channel.on).toHaveBeenCalledWith(
				"broadcast",
				{ event: "*" },
				expect.any(Function),
			);
			expect(channel.subscribe).toHaveBeenCalledWith(expect.any(Function));
		}

		subscription.unsubscribe();
		expect(authUnsubscribe).toHaveBeenCalled();
		expect(client.removeChannel).toHaveBeenCalledTimes(3);
	});

	it("forwards channel subscribe status to onConnectionStatus", async () => {
		const statuses: Array<{ status: string; channel: string }> = [];
		const client = {
			removeChannel: vi.fn(),
			auth: {
				getSession: vi.fn().mockResolvedValue({
					data: { session: { access_token: "jwt" } },
				}),
				onAuthStateChange: vi.fn(() => ({
					data: { subscription: { unsubscribe: vi.fn() } },
				})),
			},
			realtime: { setAuth: vi.fn() },
			channel: vi.fn((name: string) => {
				const channel = {
					name,
					on: vi.fn(() => channel),
					// Invoke the subscribe status callback synchronously with a
					// SUBSCRIBED then a CHANNEL_ERROR to exercise both branches.
					subscribe: vi.fn((cb: (status: string) => void) => {
						cb("SUBSCRIBED");
						cb("CHANNEL_ERROR");
						return channel;
					}),
				};
				return channel;
			}),
		} as unknown as SupabaseClient;

		subscribeToWorkspace(client, "ws-1", {
			onConnectionStatus: (status, channel) => {
				statuses.push({ status, channel });
			},
		});
		await vi.waitFor(() =>
			expect(statuses.some((s) => s.status === "SUBSCRIBED")).toBe(true),
		);
		expect(statuses.some((s) => s.status === "CHANNEL_ERROR")).toBe(true);
		// Status carries the channel name so the host can tell which dropped.
		expect(statuses[0].channel).toContain("workspace:ws-1");
		// workspaceChannelNames() names exactly the channels that report.
		const names = workspaceChannelNames("ws-1");
		expect([...new Set(statuses.map((s) => s.channel))].sort()).toEqual(
			[names.conversations, names.messages, names.typing].sort(),
		);
	});

	it("forwards connector draft-run started broadcasts to the lifecycle callback", async () => {
		type BroadcastHandler = (message: {
			event: string;
			payload: unknown;
		}) => void;
		const handlers: { conversations?: BroadcastHandler } = {};
		const outcomes: Record<string, unknown>[] = [];
		const client = {
			removeChannel: vi.fn(),
			auth: {
				getSession: vi.fn().mockResolvedValue({
					data: { session: { access_token: "jwt" } },
				}),
				onAuthStateChange: vi.fn(() => ({
					data: { subscription: { unsubscribe: vi.fn() } },
				})),
			},
			realtime: { setAuth: vi.fn() },
			channel: vi.fn((name: string) => {
				const channel = {
					name,
					on: vi.fn(
						(
							_eventType: string,
							_filter: unknown,
							handler: (message: { event: string; payload: unknown }) => void,
						) => {
							if (name.endsWith(":conversations")) {
								handlers.conversations = handler;
							}
							return channel;
						},
					),
					subscribe: vi.fn(() => channel),
				};
				return channel;
			}),
		} as unknown as SupabaseClient;

		subscribeToWorkspace(client, "ws-1", {
			onConnectorDraftRunOutcome: (payload) => outcomes.push(payload),
		});
		await vi.waitFor(() => expect(handlers.conversations).toBeDefined());
		const handler = handlers.conversations;
		if (!handler) {
			throw new Error("conversation broadcast handler was not registered");
		}

		handler({
			event: "connector_draft_run_started",
			payload: {
				runId: "run-1",
				conversationId: "conv-1",
				inboundMessageId: "msg-1",
				status: "started",
			},
		});

		expect(outcomes).toEqual([
			{
				runId: "run-1",
				conversationId: "conv-1",
				inboundMessageId: "msg-1",
				status: "started",
			},
		]);
	});

	it("reconnect() tears down channels and re-opens them", async () => {
		let opened = 0;
		const client = {
			removeChannel: vi.fn(),
			auth: {
				getSession: vi.fn().mockResolvedValue({
					data: { session: { access_token: "jwt" } },
				}),
				onAuthStateChange: vi.fn(() => ({
					data: { subscription: { unsubscribe: vi.fn() } },
				})),
			},
			realtime: {
				setAuth: vi.fn(),
				connect: vi.fn(),
				isConnected: () => false,
			},
			channel: vi.fn((name: string) => {
				opened += 1;
				const channel = {
					name,
					on: vi.fn(() => channel),
					subscribe: vi.fn(() => channel),
				};
				return channel;
			}),
		} as unknown as SupabaseClient;

		const subscription = subscribeToWorkspace(client, "ws-1", {});
		await vi.waitFor(() => expect(opened).toBe(3));

		subscription.reconnect();
		// Old 3 channels removed, socket kicked, 3 fresh channels opened.
		await vi.waitFor(() => expect(opened).toBe(6));
		expect(client.removeChannel).toHaveBeenCalledTimes(3);
		expect(
			(client as unknown as { realtime: { connect: () => void } }).realtime
				.connect,
		).toHaveBeenCalled();
	});
});
