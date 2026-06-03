import { describe, expect, it } from "vitest";
import { recordConsentOverrideInSupabase } from "./consent";

// Minimal fake admin client capturing the consent_events insert and the
// contacts subscriber_status sync, plus serving the pre-override consent_state
// read. No real Supabase; we only assert the adapter's write contract.
const makeAdmin = (currentConsentState: string) => {
	const calls = {
		insertedConsentEvent: null as Record<string, unknown> | null,
		contactUpdate: null as Record<string, unknown> | null,
	};
	const admin = {
		from(table: string) {
			if (table === "consent_events") {
				return {
					insert(row: Record<string, unknown>) {
						calls.insertedConsentEvent = row;
						return {
							select: () => ({
								single: async () => ({
									data: {
										id: "evt-1",
										workspace_id: row.workspace_id,
										contact_id: row.contact_id,
										channel_id: row.channel_id ?? null,
										event_type: row.event_type,
										source: row.source,
										actor: row.actor ?? null,
										metadata: row.metadata ?? {},
										created_at: "2026-06-02T00:00:00.000Z",
									},
									error: null,
								}),
							}),
						};
					},
				};
			}
			if (table === "contacts") {
				return {
					// getConsentStateInSupabase path
					select: () => ({
						eq: () => ({
							eq: () => ({
								maybeSingle: async () => ({
									data: { consent_state: currentConsentState },
									error: null,
								}),
							}),
						}),
					}),
					// subscriber_status sync path
					update(patch: Record<string, unknown>) {
						calls.contactUpdate = patch;
						return {
							eq: () => ({
								eq: async () => ({ error: null }),
							}),
						};
					},
				};
			}
			throw new Error(`unexpected table ${table}`);
		},
	};
	// biome-ignore lint/suspicious/noExplicitAny: test double
	return { admin: admin as any, calls };
};

describe("recordConsentOverrideInSupabase", () => {
	it("records an opted_in override event with operator + reason audit metadata", async () => {
		const { admin, calls } = makeAdmin("opted_out");

		const result = await recordConsentOverrideInSupabase(admin, {
			workspaceId: "ws-1",
			contactId: "contact-1",
			channelId: "channel-1",
			overriddenBy: "user-1",
			overriddenByName: "Nadia Operator",
			reason: "Customer confirmed consent by phone",
		});

		expect(result.previousConsentState).toBe("opted_out");
		expect(calls.insertedConsentEvent).toMatchObject({
			workspace_id: "ws-1",
			contact_id: "contact-1",
			channel_id: "channel-1",
			event_type: "opted_in",
			source: "override",
			actor: "user-1",
		});
		const metadata = calls.insertedConsentEvent?.metadata as Record<
			string,
			unknown
		>;
		expect(metadata).toMatchObject({
			overriddenBy: "user-1",
			overriddenByName: "Nadia Operator",
			reason: "Customer confirmed consent by phone",
			previousConsentState: "opted_out",
		});
	});

	it("re-syncs the legacy subscriber_status to subscribed", async () => {
		const { admin, calls } = makeAdmin("opted_out");

		await recordConsentOverrideInSupabase(admin, {
			workspaceId: "ws-1",
			contactId: "contact-1",
			overriddenBy: "user-1",
		});

		expect(calls.contactUpdate).toEqual({ subscriber_status: "subscribed" });
	});

	it("omits reason from metadata when it is blank/whitespace", async () => {
		const { admin, calls } = makeAdmin("opted_out");

		await recordConsentOverrideInSupabase(admin, {
			workspaceId: "ws-1",
			contactId: "contact-1",
			overriddenBy: "user-1",
			reason: "   ",
		});

		const metadata = calls.insertedConsentEvent?.metadata as Record<
			string,
			unknown
		>;
		expect(metadata).not.toHaveProperty("reason");
		expect(metadata).not.toHaveProperty("overriddenByName");
	});
});
