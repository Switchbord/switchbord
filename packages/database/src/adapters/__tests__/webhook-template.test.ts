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
	readonly template_version_events: Row[];
}

interface BuildFakeOptions {
	readonly failTemplateVersionEventInsert?: boolean;
}

const buildFake = (
	seedTemplates: Row[] = [],
	options: BuildFakeOptions = {},
) => {
	const store: Store = {
		templates: [...seedTemplates],
		audit_logs: [],
		template_version_events: [],
	};

	const fromTable = (table: keyof Store) => {
		const rows = store[table];
		const state = {
			filters: [] as Array<[string, unknown]>,
			limitN: null as number | null,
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
				let applied: Row[] | null = null;
				const apply = () => {
					if (applied) return applied;
					applied = rows.filter(match);
					for (const row of applied) {
						Object.assign(row, patch as Row);
					}
					return applied;
				};
				const updateApi: Record<string, (...args: unknown[]) => unknown> = {
					eq: (col: unknown, val: unknown) => {
						state.filters.push([col as string, val]);
						return updateApi;
					},
					select: () => updateApi,
					maybeSingle: async () => ({ data: apply()[0] ?? null, error: null }),
					single: async () => {
						const updated = apply();
						if (updated.length === 0)
							return { data: null, error: { message: "no rows" } };
						return { data: updated[0], error: null };
					},
					// biome-ignore lint/suspicious/noThenProperty: fake Supabase mutation builders are awaitable in adapter tests.
					then: (resolve: unknown) =>
						Promise.resolve({ data: apply(), error: null }).then(
							resolve as (value: unknown) => unknown,
						),
				};
				return updateApi;
			},
			insert: (value: unknown) => {
				const entry = value as Row;
				if (
					table === "template_version_events" &&
					options.failTemplateVersionEventInsert
				) {
					return Promise.resolve({
						data: null,
						error: { code: "XX000", message: "forced event insert failure" },
					});
				}
				if (
					table === "template_version_events" &&
					rows.some(
						(row) =>
							row.workspace_id === entry.workspace_id &&
							row.event_key === entry.event_key,
					)
				) {
					return Promise.resolve({
						data: null,
						error: { code: "23505", message: "duplicate event_key" },
					});
				}
				rows.push({ id: rows.length + 1, ...(value as Row) });
				return Promise.resolve({ error: null });
			},
		};

		return api;
	};

	const applyTemplateUpdateEvent = async (args: Row) => {
		if (options.failTemplateVersionEventInsert) {
			return {
				data: null,
				error: { message: "forced event insert failure" },
			};
		}

		const template = store.templates.find(
			(row) =>
				row.id === args.p_template_id &&
				row.workspace_id === args.p_workspace_id,
		);
		if (!template) {
			return { data: null, error: { message: "template not found" } };
		}

		Object.assign(template, args.p_template_patch as Row);
		const templateVersionId =
			args.p_template_version_id ?? template.current_version_id ?? null;
		const eventKey = args.p_event_key;
		const alreadyInserted = store.template_version_events.some(
			(row) =>
				row.workspace_id === args.p_workspace_id && row.event_key === eventKey,
		);
		if (!alreadyInserted) {
			store.template_version_events.push({
				id: store.template_version_events.length + 1,
				workspace_id: args.p_workspace_id,
				template_id: args.p_template_id,
				template_version_id: templateVersionId,
				webhook_event_id: args.p_webhook_event_id ?? null,
				event_key: eventKey,
				event_type: args.p_event_type,
				source: args.p_source,
				meta_template_id: args.p_meta_template_id ?? null,
				field: args.p_field ?? null,
				previous_values: args.p_previous_values ?? {},
				new_values: args.p_new_values ?? {},
				payload: args.p_payload ?? {},
				drift_detected: args.p_drift_detected ?? false,
				summary: args.p_summary ?? null,
			});
		}

		return {
			data: [
				{
					template_id: args.p_template_id,
					current_version_id: template.current_version_id ?? null,
					event_inserted: !alreadyInserted,
				},
			],
			error: null,
		};
	};

	const admin = {
		from: (table: string) => fromTable(table as keyof Store),
		rpc: (name: string, args: Row) => {
			if (name === "apply_template_update_event") {
				return applyTemplateUpdateEvent(args);
			}
			return Promise.resolve({ data: null, error: { message: "unknown rpc" } });
		},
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
	current_version_id: "version-1",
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
		expect(store.template_version_events).toHaveLength(1);
		expect(store.template_version_events[0]).toMatchObject({
			workspace_id: WORKSPACE,
			template_id: "tpl-1",
			template_version_id: "version-1",
			webhook_event_id: WEBHOOK_EVENT,
			event_key: `${WEBHOOK_EVENT}:message_template_status_update:tpl-1:9999`,
			event_type: "template.webhook.message_template_status_update",
			source: "meta_webhook",
			meta_template_id: "9999",
			field: "message_template_status_update",
			drift_detected: false,
		});
		expect(store.template_version_events[0]?.previous_values).toEqual({
			status: "pending_approval",
		});
		expect(store.template_version_events[0]?.new_values).toEqual({
			status: "approved",
		});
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

	it("does not mutate template content when transactional event append fails", async () => {
		const { admin, store } = buildFake([seedTemplate()], {
			failTemplateVersionEventInsert: true,
		});
		const payload = envelope("message_template_status_update", {
			event: "APPROVED",
			message_template_id: "9999",
		});

		await expect(
			processTemplateFieldChangesInSupabase(admin as never, {
				workspaceId: WORKSPACE,
				webhookEventId: WEBHOOK_EVENT,
				payload,
			}),
		).rejects.toThrow("apply template update event");

		expect(store.templates[0]?.status).toBe("pending_approval");
		expect(store.templates[0]?.current_version_id).toBe("version-1");
		expect(store.template_version_events).toHaveLength(0);
		expect(store.audit_logs).toHaveLength(0);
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
		expect(store.template_version_events).toHaveLength(1);
		expect(store.template_version_events[0]).toMatchObject({
			event_type: "template.webhook.message_template_quality_update",
			field: "message_template_quality_update",
			source: "meta_webhook",
			new_values: {
				quality_score: {
					previous: "GREEN",
					current: "YELLOW",
					raw: {
						message_template_id: "9999",
						previous_quality_score: "GREEN",
						new_quality_score: "YELLOW",
					},
				},
			},
		});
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
		expect(store.template_version_events).toHaveLength(1);
		expect(store.template_version_events[0]).toMatchObject({
			event_type: "template.webhook.message_template_components_update",
			field: "message_template_components_update",
			source: "meta_webhook",
			previous_values: { components: [] },
			new_values: { components: newComponents },
		});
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
		expect(store.template_version_events).toHaveLength(1);
		expect(store.template_version_events[0]).toMatchObject({
			event_type: "template.webhook.template_category_update",
			field: "template_category_update",
			source: "meta_webhook",
			previous_values: { category: "utility" },
			new_values: { category: "marketing" },
		});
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
		expect(store.template_version_events).toHaveLength(1);
		expect(store.template_version_events[0]).toMatchObject({
			event_type: "template.webhook.template_correct_category_detection",
			field: "template_correct_category_detection",
			source: "meta_webhook",
			previous_values: {},
			new_values: {},
			payload: {
				correct_category: "MARKETING",
			},
		});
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
		expect(store.template_version_events).toHaveLength(1);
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
