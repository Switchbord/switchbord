// BORD-298 + BORD-299: Tests for the webhook domain event dispatcher.
//
// The tests wire up a tiny in-memory Supabase stub that records all
// `insert`s into webhook_domain_events and audit_logs. We assert:
//   1. one test per field routes to the right family / entityId
//   2. replaying the same (webhook_event_id, field, entity_id) dedupes
//   3. phone_number_quality_update quality=RED → severity='critical'
//   4. the ops counter helper sums per-field totals + critical counts

import { describe, expect, it } from "vitest";
import {
	DOMAIN_EVENT_FIELDS,
	type DomainEventFamily,
	getDomainEventCounts,
	handleDomainWebhookField,
} from "../webhook-domain";

type DomainRow = {
	workspace_id: string;
	webhook_event_id: string;
	event_family: DomainEventFamily;
	field_name: string;
	entity_id: string | null;
	severity: "info" | "warning" | "critical";
	payload: Record<string, unknown>;
	occurred_at: string;
};

type AuditRow = {
	workspace_id: string;
	actor_type: string;
	action: string;
	entity_type: string;
	entity_id: string | null;
	metadata: Record<string, unknown>;
};

const buildFakeAdmin = () => {
	const domainRows: DomainRow[] = [];
	const auditRows: AuditRow[] = [];

	const admin = {
		from(table: string) {
			if (table === "webhook_domain_events") {
				return {
					insert(row: DomainRow) {
						const key = `${row.webhook_event_id}|${row.field_name}|${row.entity_id ?? ""}`;
						const clash = domainRows.some(
							(existing) =>
								`${existing.webhook_event_id}|${existing.field_name}|${existing.entity_id ?? ""}` ===
								key,
						);
						if (clash) {
							return Promise.resolve({
								data: null,
								error: {
									code: "23505",
									message:
										'duplicate key value violates unique constraint "webhook_domain_events_replay_uidx"',
								},
							});
						}
						domainRows.push(row);
						return Promise.resolve({ data: null, error: null });
					},
					select(_cols: string) {
						const builder = {
							_workspace: "" as string,
							_since: "" as string,
							eq(col: string, value: string) {
								if (col === "workspace_id") builder._workspace = value;
								return builder;
							},
							gte(col: string, value: string) {
								if (col === "occurred_at") builder._since = value;
								const filtered = domainRows.filter(
									(r) =>
										r.workspace_id === builder._workspace &&
										r.occurred_at >= builder._since,
								);
								return Promise.resolve({
									data: filtered.map((r) => ({
										field_name: r.field_name,
										severity: r.severity,
									})),
									error: null,
								});
							},
						};
						return builder;
					},
				};
			}
			if (table === "audit_logs") {
				return {
					insert(row: AuditRow) {
						auditRows.push(row);
						return Promise.resolve({ data: null, error: null });
					},
				};
			}
			throw new Error(`unexpected table ${table}`);
		},
	};

	// biome-ignore lint/suspicious/noExplicitAny: test-only SupabaseClient stub
	return { admin: admin as any, domainRows, auditRows };
};

const BASE = {
	workspaceId: "ws-test",
	webhookEventId: "evt-test",
	occurredAt: "2026-04-27T12:00:00.000Z",
};

describe("handleDomainWebhookField — fixture per field", () => {
	const fixtures: ReadonlyArray<{
		field: string;
		value: Record<string, unknown>;
		family: DomainEventFamily;
		entityId?: string | null;
	}> = [
		// BORD-298
		{
			field: "account_review_update",
			value: { decision: "APPROVED", waba_id: "waba-1" },
			family: "account",
			entityId: "waba-1",
		},
		{
			field: "account_settings_update",
			value: { waba_id: "waba-1" },
			family: "account",
			entityId: "waba-1",
		},
		{
			field: "account_update",
			value: { waba_id: "waba-1", event: "VERIFIED_ACCOUNT" },
			family: "account",
			entityId: "waba-1",
		},
		{
			field: "automatic_events",
			value: { waba_id: "waba-1" },
			family: "account",
			entityId: "waba-1",
		},
		{
			field: "business_capability_update",
			value: { business_id: "biz-1" },
			family: "business",
			entityId: "biz-1",
		},
		{
			field: "business_status_update",
			value: { business_status: "VERIFIED", waba_id: "waba-1" },
			family: "business",
			entityId: "waba-1",
		},
		{
			field: "phone_number_name_update",
			value: { phone_number_id: "pn-1" },
			family: "phone",
			entityId: "pn-1",
		},
		{
			field: "phone_number_quality_update",
			value: { phone_number_id: "pn-1", event: "GREEN" },
			family: "phone",
			entityId: "pn-1",
		},
		{
			field: "security",
			value: { waba_id: "waba-1" },
			family: "security",
			entityId: "waba-1",
		},
		{
			field: "user_preferences",
			value: { user_id: "u-1" },
			family: "user",
			entityId: "u-1",
		},
		// BORD-299
		{
			field: "calls",
			value: { call_id: "call-1" },
			family: "calls",
			entityId: "call-1",
		},
		{
			field: "flows",
			value: { flow_id: "flow-1" },
			family: "flows",
			entityId: "flow-1",
		},
		{
			field: "group_lifecycle_update",
			value: { group_id: "g-1" },
			family: "groups",
			entityId: "g-1",
		},
		{
			field: "group_participants_update",
			value: { group_id: "g-1" },
			family: "groups",
			entityId: "g-1",
		},
		{
			field: "group_settings_update",
			value: { group_id: "g-1" },
			family: "groups",
			entityId: "g-1",
		},
		{
			field: "group_status_update",
			value: { group_id: "g-1" },
			family: "groups",
			entityId: "g-1",
		},
		{
			field: "history",
			value: { phone_number_id: "pn-1" },
			family: "history",
			entityId: "pn-1",
		},
		{
			field: "partner_solutions",
			value: { waba_id: "waba-1" },
			family: "account",
			entityId: "waba-1",
		},
		{
			field: "payment_configuration_update",
			value: { configuration_name: "cfg-1" },
			family: "payments",
			entityId: "cfg-1",
		},
		{
			field: "smb_app_state_sync",
			value: { phone_number_id: "pn-1" },
			family: "smb",
			entityId: "pn-1",
		},
		{
			field: "smb_message_echoes",
			value: { phone_number_id: "pn-1" },
			family: "smb",
			entityId: "pn-1",
		},
		{
			field: "tracking_events",
			value: { tracking_id: "trk-1" },
			family: "tracking",
			entityId: "trk-1",
		},
		{
			field: "product_policy",
			value: { policy_name: "commerce", status: "approved" },
			family: "tracking",
			entityId: "commerce",
		},
		{
			field: "marketing_lite",
			value: { wa_id: "u-1", status: "opted_in" },
			family: "user",
			entityId: "u-1",
		},
	];

	for (const fixture of fixtures) {
		it(`routes ${fixture.field} → ${fixture.family}`, async () => {
			const { admin, domainRows } = buildFakeAdmin();
			const result = await handleDomainWebhookField(admin, {
				...BASE,
				webhookEventId: `evt-${fixture.field}`,
				field: fixture.field,
				value: fixture.value,
			});

			expect(result.handled).toBe(true);
			expect(result.family).toBe(fixture.family);
			expect(domainRows).toHaveLength(1);
			expect(domainRows[0]?.field_name).toBe(fixture.field);
			expect(domainRows[0]?.event_family).toBe(fixture.family);
			if (fixture.entityId !== undefined) {
				expect(domainRows[0]?.entity_id).toBe(fixture.entityId);
			}
		});
	}

	it("covers every field in DOMAIN_EVENT_FIELDS", () => {
		const covered = new Set(fixtures.map((f) => f.field));
		for (const field of Object.keys(DOMAIN_EVENT_FIELDS)) {
			expect(covered.has(field)).toBe(true);
		}
	});

	it("returns handled=false for unknown fields", async () => {
		const { admin, domainRows } = buildFakeAdmin();
		const result = await handleDomainWebhookField(admin, {
			...BASE,
			field: "some_unknown_field",
			value: {},
		});
		expect(result.handled).toBe(false);
		expect(domainRows).toHaveLength(0);
	});
});

describe("handleDomainWebhookField — replay idempotency", () => {
	it("does not duplicate rows when the same webhook_event_id is processed twice", async () => {
		const { admin, domainRows } = buildFakeAdmin();
		const args = {
			...BASE,
			field: "phone_number_quality_update",
			value: { phone_number_id: "pn-1", event: "GREEN" },
		};
		await handleDomainWebhookField(admin, args);
		await handleDomainWebhookField(admin, args);
		expect(domainRows).toHaveLength(1);
	});
});

describe("handleDomainWebhookField — severity tagging", () => {
	it("tags phone_number_quality_update quality=RED as critical", async () => {
		const { admin, domainRows, auditRows } = buildFakeAdmin();
		const result = await handleDomainWebhookField(admin, {
			...BASE,
			field: "phone_number_quality_update",
			value: { phone_number_id: "pn-1", event: "RED" },
		});
		expect(result.severity).toBe("critical");
		expect(domainRows[0]?.severity).toBe("critical");
		expect(auditRows[0]?.action).toBe("phone.quality.red");
	});

	it("tags account_review_update decision=DISAPPROVED as critical", async () => {
		const { admin, domainRows, auditRows } = buildFakeAdmin();
		await handleDomainWebhookField(admin, {
			...BASE,
			field: "account_review_update",
			value: { decision: "DISAPPROVED", waba_id: "waba-1" },
		});
		expect(domainRows[0]?.severity).toBe("critical");
		expect(auditRows[0]?.action).toBe("account.review.disapproved");
	});

	it("tags business_status_update status=RESTRICTED as critical", async () => {
		const { admin, domainRows } = buildFakeAdmin();
		await handleDomainWebhookField(admin, {
			...BASE,
			field: "business_status_update",
			value: { business_status: "RESTRICTED", waba_id: "waba-1" },
		});
		expect(domainRows[0]?.severity).toBe("critical");
	});

	it("tags security events as critical", async () => {
		const { admin, domainRows } = buildFakeAdmin();
		await handleDomainWebhookField(admin, {
			...BASE,
			field: "security",
			value: { waba_id: "waba-1" },
		});
		expect(domainRows[0]?.severity).toBe("critical");
	});
});

describe("getDomainEventCounts", () => {
	it("sums per-field totals and critical counts since a timestamp", async () => {
		const { admin } = buildFakeAdmin();
		await handleDomainWebhookField(admin, {
			...BASE,
			webhookEventId: "evt-a",
			field: "phone_number_quality_update",
			value: { phone_number_id: "pn-1", event: "RED" },
		});
		await handleDomainWebhookField(admin, {
			...BASE,
			webhookEventId: "evt-b",
			field: "phone_number_quality_update",
			value: { phone_number_id: "pn-2", event: "GREEN" },
		});
		await handleDomainWebhookField(admin, {
			...BASE,
			webhookEventId: "evt-c",
			field: "calls",
			value: { call_id: "call-1" },
		});

		const counts = await getDomainEventCounts(
			admin,
			BASE.workspaceId,
			"2026-04-01T00:00:00.000Z",
		);
		const quality = counts.find(
			(c) => c.field_name === "phone_number_quality_update",
		);
		const calls = counts.find((c) => c.field_name === "calls");
		expect(quality).toEqual({
			field_name: "phone_number_quality_update",
			count: 2,
			failure_count: 1,
		});
		expect(calls).toEqual({
			field_name: "calls",
			count: 1,
			failure_count: 0,
		});
	});
});

// BORD-358: user_preferences stop/start normalisation
describe("handleDomainWebhookField — user_preferences opt-in/opt-out", () => {
	it("maps user_preferences[status=stop] to userPreferencesUpdate={status:unsubscribed}", async () => {
		const { admin, domainRows } = buildFakeAdmin();
		const result = await handleDomainWebhookField(admin, {
			...BASE,
			webhookEventId: "evt-up-stop",
			field: "user_preferences",
			value: {
				wa_id: "15551234567",
				user_preferences: [{ type: "marketing", status: "stop" }],
			},
		});
		expect(result.handled).toBe(true);
		expect(result.family).toBe("user");
		expect(result.entityId).toBe("15551234567");
		expect(result.userPreferencesUpdate).toEqual({
			waId: "15551234567",
			status: "unsubscribed",
		});
		expect(domainRows[0]?.entity_id).toBe("15551234567");
	});

	it("maps user_preferences[status=start] to userPreferencesUpdate={status:subscribed}", async () => {
		const { admin } = buildFakeAdmin();
		const result = await handleDomainWebhookField(admin, {
			...BASE,
			webhookEventId: "evt-up-start",
			field: "user_preferences",
			value: {
				wa_id: "15551234567",
				user_preferences: [{ type: "marketing", status: "start" }],
			},
		});
		expect(result.userPreferencesUpdate).toEqual({
			waId: "15551234567",
			status: "subscribed",
		});
	});

	it("maps statuses[type=stop] to userPreferencesUpdate={status:unsubscribed}", async () => {
		const { admin } = buildFakeAdmin();
		const result = await handleDomainWebhookField(admin, {
			...BASE,
			webhookEventId: "evt-statuses-stop",
			field: "user_preferences",
			value: {
				wa_id: "15559876543",
				statuses: [{ type: "stop" }],
			},
		});
		expect(result.userPreferencesUpdate).toEqual({
			waId: "15559876543",
			status: "unsubscribed",
		});
	});

	it("maps statuses[type=resume] to userPreferencesUpdate={status:subscribed}", async () => {
		const { admin } = buildFakeAdmin();
		const result = await handleDomainWebhookField(admin, {
			...BASE,
			webhookEventId: "evt-statuses-resume",
			field: "user_preferences",
			value: {
				wa_id: "15559876543",
				statuses: [{ type: "resume" }],
			},
		});
		expect(result.userPreferencesUpdate).toEqual({
			waId: "15559876543",
			status: "subscribed",
		});
	});

	it("returns no userPreferencesUpdate when wa_id is absent", async () => {
		const { admin } = buildFakeAdmin();
		const result = await handleDomainWebhookField(admin, {
			...BASE,
			webhookEventId: "evt-up-no-waid",
			field: "user_preferences",
			value: { user_preferences: [{ type: "marketing", status: "stop" }] },
		});
		expect(result.handled).toBe(true);
		expect(result.userPreferencesUpdate).toBeUndefined();
		expect(result.entityId).toBeNull();
	});

	it("returns no userPreferencesUpdate when signal is missing (no actionable status)", async () => {
		const { admin } = buildFakeAdmin();
		const result = await handleDomainWebhookField(admin, {
			...BASE,
			webhookEventId: "evt-up-no-signal",
			field: "user_preferences",
			value: { wa_id: "15551234567" },
		});
		expect(result.handled).toBe(true);
		expect(result.entityId).toBe("15551234567");
		expect(result.userPreferencesUpdate).toBeUndefined();
	});
});
describe("handleDomainWebhookField — account_update MM API events", () => {
	it("returns mmTermsSigned=true and wabaId for MM_LITE_TERMS_SIGNED", async () => {
		const { admin, domainRows } = buildFakeAdmin();
		const result = await handleDomainWebhookField(admin, {
			...BASE,
			webhookEventId: "evt-mm-terms",
			field: "account_update",
			value: {
				event: "MM_LITE_TERMS_SIGNED",
				waba_info: {
					waba_id: "waba-mm-123",
					owner_business_id: "biz-999",
				},
			},
		});
		expect(result.handled).toBe(true);
		expect(result.family).toBe("account");
		expect(result.severity).toBe("info");
		expect(result.mmTermsSigned).toBe(true);
		expect(result.wabaId).toBe("waba-mm-123");
		expect(result.ownerBusinessId).toBe("biz-999");
		expect(result.adAccountLinked).toBeUndefined();
		expect(domainRows[0]?.entity_id).toBe("waba-mm-123");
	});

	it("returns adAccountLinked=true and adAccountId for AD_ACCOUNT_LINKED", async () => {
		const { admin, domainRows } = buildFakeAdmin();
		const result = await handleDomainWebhookField(admin, {
			...BASE,
			webhookEventId: "evt-ad-account",
			field: "account_update",
			value: {
				event: "AD_ACCOUNT_LINKED",
				waba_info: {
					waba_id: "waba-mm-456",
					ad_account_id: "act_12345",
				},
			},
		});
		expect(result.handled).toBe(true);
		expect(result.adAccountLinked).toBe(true);
		expect(result.adAccountId).toBe("act_12345");
		expect(result.wabaId).toBe("waba-mm-456");
		expect(result.mmTermsSigned).toBeUndefined();
		expect(domainRows[0]?.entity_id).toBe("waba-mm-456");
	});

	it("returns entityId from waba_id for generic account_update (no MM event)", async () => {
		const { admin, domainRows } = buildFakeAdmin();
		const result = await handleDomainWebhookField(admin, {
			...BASE,
			webhookEventId: "evt-acct-generic",
			field: "account_update",
			value: { waba_id: "waba-gen-1", event: "VERIFIED_ACCOUNT" },
		});
		expect(result.handled).toBe(true);
		expect(result.mmTermsSigned).toBeUndefined();
		expect(result.adAccountLinked).toBeUndefined();
		expect(result.entityId).toBe("waba-gen-1");
		expect(domainRows[0]?.entity_id).toBe("waba-gen-1");
	});

	it("returns entityId null for account_update with no identifiers", async () => {
		const { admin } = buildFakeAdmin();
		const result = await handleDomainWebhookField(admin, {
			...BASE,
			webhookEventId: "evt-acct-bare",
			field: "account_update",
			value: { event: "SOME_UNKNOWN_EVENT" },
		});
		expect(result.handled).toBe(true);
		expect(result.entityId).toBeNull();
		expect(result.mmTermsSigned).toBeUndefined();
	});
});
