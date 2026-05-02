import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { subscribeToWorkspace } from "./subscribe";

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
});
