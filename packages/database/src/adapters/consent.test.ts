import { describe, expect, it } from "vitest";
import { recordConsentOverrideInSupabase } from "./consent";

// The adapter now delegates to the transactional apply_consent_override RPC.
// We mock admin.rpc() and assert the adapter forwards the right params and maps
// the jsonb result (applied / blocked / contact_not_found) correctly.
const makeAdmin = (rpcResult: {
	data?: unknown;
	error?: { message: string } | null;
}) => {
	const calls: { rpcName?: string; params?: Record<string, unknown> } = {};
	const admin = {
		rpc(name: string, params: Record<string, unknown>) {
			calls.rpcName = name;
			calls.params = params;
			return Promise.resolve(rpcResult);
		},
	};
	// biome-ignore lint/suspicious/noExplicitAny: test double
	return { admin: admin as any, calls };
};

describe("recordConsentOverrideInSupabase", () => {
	it("calls apply_consent_override with operator + reason params", async () => {
		const { admin, calls } = makeAdmin({
			data: {
				ok: true,
				event_id: "evt-1",
				previous_consent_state: "opted_out",
			},
			error: null,
		});

		const result = await recordConsentOverrideInSupabase(admin, {
			workspaceId: "ws-1",
			contactId: "contact-1",
			channelId: "channel-1",
			overriddenBy: "user-1",
			overriddenByName: "Nadia Operator",
			reason: "Customer confirmed consent by phone",
		});

		expect(calls.rpcName).toBe("apply_consent_override");
		expect(calls.params).toEqual({
			p_workspace_id: "ws-1",
			p_contact_id: "contact-1",
			p_channel_id: "channel-1",
			p_overridden_by: "user-1",
			p_overridden_by_name: "Nadia Operator",
			p_reason: "Customer confirmed consent by phone",
		});
		expect(result.status).toBe("applied");
		expect(result.previousConsentState).toBe("opted_out");
		expect(result.event?.source).toBe("override");
		expect(result.event?.eventType).toBe("opted_in");
	});

	it("maps a hard-blocked contact to status 'blocked' (does NOT un-block)", async () => {
		const { admin } = makeAdmin({
			data: {
				ok: false,
				reason: "contact_blocked",
				previous_consent_state: "opted_out",
			},
			error: null,
		});

		const result = await recordConsentOverrideInSupabase(admin, {
			workspaceId: "ws-1",
			contactId: "contact-1",
			overriddenBy: "user-1",
		});

		expect(result.status).toBe("blocked");
		expect(result.event).toBeUndefined();
		expect(result.previousConsentState).toBe("opted_out");
	});

	it("maps a missing contact to status 'contact_not_found'", async () => {
		const { admin } = makeAdmin({
			data: { ok: false, reason: "contact_not_found" },
			error: null,
		});

		const result = await recordConsentOverrideInSupabase(admin, {
			workspaceId: "ws-1",
			contactId: "missing",
			overriddenBy: "user-1",
		});

		expect(result.status).toBe("contact_not_found");
		expect(result.previousConsentState).toBe("unknown");
	});

	it("passes nulls through for optional channel/name/reason", async () => {
		const { admin, calls } = makeAdmin({
			data: { ok: true, event_id: "evt-2", previous_consent_state: "unknown" },
			error: null,
		});

		await recordConsentOverrideInSupabase(admin, {
			workspaceId: "ws-1",
			contactId: "contact-1",
			overriddenBy: "user-1",
		});

		expect(calls.params).toMatchObject({
			p_channel_id: null,
			p_overridden_by_name: null,
			p_reason: null,
		});
	});

	it("throws when the RPC errors", async () => {
		const { admin } = makeAdmin({
			data: null,
			error: { message: "boom" },
		});

		await expect(
			recordConsentOverrideInSupabase(admin, {
				workspaceId: "ws-1",
				contactId: "contact-1",
				overriddenBy: "user-1",
			}),
		).rejects.toThrow(/apply_consent_override: boom/);
	});
});
