// BORD-297: tests for centralised template field handlers.
//
// We exercise `processTemplateFieldChangesInSupabase` directly with a tiny
// in-memory fake Supabase client covering the `templates` and `audit_logs`
// tables.  Each test confirms a single field produces the expected DB side
// effect, that replay is idempotent, and that /webhooks/meta and
// /webhooks/whatsapp converge (verified at the processor level — the input
// to the shared handler is identical regardless of ingress).

import { describe, expect, it } from "vitest";
import { processTemplateFieldChangesInSupabase } from "../webhook-templates";

type Row = Record<string, unknown>;

interface Store {
	readonly templates: Row[];
	readonly audit_logs: Row[];
}

const buildFake = (seedTemplates: Row[] = []) => {
	const store: Store = {
		templates: [...seedTemplates],
		audit_logs: [],
	};

	const fromTable = (table: keyof Store) => {
		const rows = store[table];
		const state = {
			filters: [] as Array<[string, unknown]>,
			limitN: null as number | null,
			pendingUpdate: null as Row | null,
			pendingInsert: null as Row | null,
		};

		const match = (row: Row) =>
			state.filters.every(([col, val]) => row[col] === val);

		const api: Record<string, (...args: unknown[]) => unknown> = {
			select: () => api,
			eq: (col: unknown, val: unknown) => {
				state.filters.push([col as string, val]);
				return api;
			},
			limit: (n: unknown) => {
				state.limitN = n as number;
				return api;
			},
			maybeSingle: async () => {
				const matching = rows.filter(match);
				return { data: matching[0] ?? null, error: null };
			},
			single: async () => {
				const matching = rows.filter(match);
				if (matching.length === 0)
					return { data: null, error: { message: "no rows" } };
				return { data: matching[0], error: null };
			},
			update: (patch: unknown) => {
				state.pendingUpdate = patch as Row;
				return {
					eq: (col: unknown, val: unknown) => {
						state.filters.push([col as string, val]);
						for (const row of rows.filter(match)) {
							Object.assign(row, state.pendingUpdate);
						}
						return Promise.resolve({ error: null });
					},
				};
			},
			insert: (value: unknown) => {
				state.pendingInsert = value as Row;
				rows.push({ id: rows.length + 1, ...(value as Row) });
				return Promise.resolve({ error: null });
			},
		};

		return api;
	};

	const admin = {
		from: (table: string) => fromTable(table as keyof Store),
	};

	return { admin, store };
};

// ─── Fixtures ─────────────────────────────────────────────────────────────

const WORKSPACE = "ws-1";
const WEBHOOK_EVENT = "11111111-1111-1111-1111-111111111111";

const seedTemplate = (extra: Partial<Row> = {}): Row => ({
	id: "tpl-1",
	workspace_id: WORKSPACE,
	name: "order_update",
	locale: "en_US",
	meta_template_id: "9999",
	status: "pending_approval",
	category: "utility",
	components: [],
	...extra,
});

const envelope = (field: string, value: Record<string, unknown>) => ({
	object: "whatsapp_business_account",
	entry: [
		{
			id: "waba-1",
			changes: [{ field, value }],
		},
	],
});

// ─── Tests ────────────────────────────────────────────────────────────────

describe("processTemplateFieldChangesInSupabase", () => {
	it("is a no-op for payloads without template fields", async () => {
		const { admin, store } = buildFake([seedTemplate()]);
		const payload = envelope("messages", { messages: [] });
		const result = await processTemplateFieldChangesInSupabase(admin as never, {
			workspaceId: WORKSPACE,
			webhookEventId: WEBHOOK_EVENT,
			payload,
		});
		expect(result.processed).toBe(0);
		expect(result.fields).toEqual([]);
		expect(store.audit_logs).toHaveLength(0);
	});

	it("message_template_status_update: flips status and writes audit", async () => {
		const { admin, store } = buildFake([seedTemplate()]);
		const payload = envelope("message_template_status_update", {
			event: "APPROVED",
			message_template_id: "9999",
			message_template_name: "order_update",
			message_template_language: "en_US",
		});
		const result = await processTemplateFieldChangesInSupabase(admin as never, {
			workspaceId: WORKSPACE,
			webhookEventId: WEBHOOK_EVENT,
			payload,
		});
		expect(result.processed).toBe(1);
		expect(result.fields).toEqual(["message_template_status_update"]);
		expect(store.templates[0]?.status).toBe("approved");
		expect(store.audit_logs).toHaveLength(1);
		expect(store.audit_logs[0]?.action).toBe(
			"template.webhook.message_template_status_update:9999",
		);
	});

	it("message_template_status_update: REJECTED carries reason", async () => {
		const { admin, store } = buildFake([seedTemplate()]);
		const payload = envelope("message_template_status_update", {
			event: "REJECTED",
			message_template_id: "9999",
			reason: "INVALID_FORMAT",
		});
		await processTemplateFieldChangesInSupabase(admin as never, {
			workspaceId: WORKSPACE,
			webhookEventId: WEBHOOK_EVENT,
			payload,
		});
		expect(store.templates[0]?.status).toBe("rejected");
		expect(store.templates[0]?.rejection_reason).toBe("INVALID_FORMAT");
	});

	it("message_template_quality_update: records quality transition", async () => {
		const { admin, store } = buildFake([seedTemplate()]);
		const payload = envelope("message_template_quality_update", {
			message_template_id: "9999",
			previous_quality_score: "GREEN",
			new_quality_score: "YELLOW",
		});
		const result = await processTemplateFieldChangesInSupabase(admin as never, {
			workspaceId: WORKSPACE,
			webhookEventId: WEBHOOK_EVENT,
			payload,
		});
		expect(result.processed).toBe(1);
		const q = store.templates[0]?.quality_score as Record<string, unknown>;
		expect(q?.previous).toBe("GREEN");
		expect(q?.current).toBe("YELLOW");
	});

	it("message_template_components_update: rewrites components", async () => {
		const { admin, store } = buildFake([seedTemplate()]);
		const newComponents = [{ type: "BODY", text: "updated body {{1}}" }];
		const payload = envelope("message_template_components_update", {
			message_template_id: "9999",
			message_template_components: newComponents,
		});
		await processTemplateFieldChangesInSupabase(admin as never, {
			workspaceId: WORKSPACE,
			webhookEventId: WEBHOOK_EVENT,
			payload,
		});
		expect(store.templates[0]?.components).toEqual(newComponents);
	});

	it("template_category_update: rewrites category via Meta→local mapping", async () => {
		const { admin, store } = buildFake([seedTemplate({ category: "utility" })]);
		const payload = envelope("template_category_update", {
			message_template_id: "9999",
			new_category: "MARKETING",
		});
		await processTemplateFieldChangesInSupabase(admin as never, {
			workspaceId: WORKSPACE,
			webhookEventId: WEBHOOK_EVENT,
			payload,
		});
		expect(store.templates[0]?.category).toBe("marketing");
	});

	it("template_correct_category_detection: records audit but does not mutate category", async () => {
		const { admin, store } = buildFake([seedTemplate({ category: "utility" })]);
		const payload = envelope("template_correct_category_detection", {
			message_template_id: "9999",
			correct_category: "MARKETING",
		});
		const result = await processTemplateFieldChangesInSupabase(admin as never, {
			workspaceId: WORKSPACE,
			webhookEventId: WEBHOOK_EVENT,
			payload,
		});
		expect(result.processed).toBe(1);
		// category unchanged — suggestion is advisory only
		expect(store.templates[0]?.category).toBe("utility");
		expect(store.audit_logs[0]?.action).toContain(
			"template_correct_category_detection",
		);
	});

	it("falls back to (name, language) when meta_template_id is absent", async () => {
		const { admin, store } = buildFake([
			seedTemplate({ meta_template_id: null }),
		]);
		const payload = envelope("message_template_status_update", {
			event: "APPROVED",
			message_template_name: "order_update",
			message_template_language: "en_US",
		});
		const result = await processTemplateFieldChangesInSupabase(admin as never, {
			workspaceId: WORKSPACE,
			webhookEventId: WEBHOOK_EVENT,
			payload,
		});
		expect(result.processed).toBe(1);
		expect(store.templates[0]?.status).toBe("approved");
	});

	it("skips changes with no usable identifiers", async () => {
		const { admin, store } = buildFake([seedTemplate()]);
		const payload = envelope("message_template_status_update", {
			event: "APPROVED",
		});
		const result = await processTemplateFieldChangesInSupabase(admin as never, {
			workspaceId: WORKSPACE,
			webhookEventId: WEBHOOK_EVENT,
			payload,
		});
		expect(result.processed).toBe(0);
		expect(result.skipped).toBe(1);
		expect(store.templates[0]?.status).toBe("pending_approval");
	});

	it("replay is idempotent: running twice yields one audit row", async () => {
		const { admin, store } = buildFake([seedTemplate()]);
		const payload = envelope("message_template_status_update", {
			event: "APPROVED",
			message_template_id: "9999",
		});
		await processTemplateFieldChangesInSupabase(admin as never, {
			workspaceId: WORKSPACE,
			webhookEventId: WEBHOOK_EVENT,
			payload,
		});
		await processTemplateFieldChangesInSupabase(admin as never, {
			workspaceId: WORKSPACE,
			webhookEventId: WEBHOOK_EVENT,
			payload,
		});
		expect(store.audit_logs).toHaveLength(1);
		expect(store.templates[0]?.status).toBe("approved");
	});

	it("/webhooks/meta and /webhooks/whatsapp converge — same payload, same outcome", async () => {
		const payload = envelope("message_template_status_update", {
			event: "REJECTED",
			message_template_id: "9999",
			message_template_name: "order_update",
			message_template_language: "en_US",
			reason: "POLICY_VIOLATION",
		});

		const via = async (webhookEventId: string) => {
			const { admin, store } = buildFake([seedTemplate()]);
			await processTemplateFieldChangesInSupabase(admin as never, {
				workspaceId: WORKSPACE,
				webhookEventId,
				payload,
			});
			return store;
		};

		const meta = await via("22222222-2222-2222-2222-222222222222");
		const whatsapp = await via("33333333-3333-3333-3333-333333333333");

		// Same status, same rejection_reason, regardless of ingress
		expect(meta.templates[0]?.status).toBe(whatsapp.templates[0]?.status);
		expect(meta.templates[0]?.rejection_reason).toBe(
			whatsapp.templates[0]?.rejection_reason,
		);
		expect(meta.audit_logs).toHaveLength(whatsapp.audit_logs.length);
		// Audit action shape identical (only entity_id differs because that
		// is the webhook_event_id — which is by design per-ingress).
		expect(meta.audit_logs[0]?.action).toBe(whatsapp.audit_logs[0]?.action);
	});
});
