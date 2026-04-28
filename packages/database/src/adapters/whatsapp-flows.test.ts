import { describe, expect, it } from "vitest";
import {
	getWhatsappFlowByIdInSupabase,
	listWhatsappFlowsInSupabase,
	normalizeWhatsappFlowStatus,
	recordWhatsappFlowEventInSupabase,
	resolveWhatsappFlowForSendInSupabase,
	updateWhatsappFlowLifecycleStatusInSupabase,
	upsertWhatsappFlowInSupabase,
	validateWhatsappFlowInSupabase,
} from "./whatsapp-flows";

type Row = Record<string, unknown>;

type FakeDb = {
	campaign_recipients: Row[];
	campaigns: Row[];
	channels: Row[];
	contacts: Row[];
	conversations: Row[];
	messages: Row[];
	whatsapp_flow_events: Row[];
	whatsapp_flows: Row[];
};

const baseTimestamp = "2026-04-28T10:00:00.000Z";

const validFlowJson = {
	version: "5.0",
	screens: [
		{
			id: "START",
			terminal: true,
			layout: {
				type: "SingleColumnLayout",
				children: [
					{
						type: "Footer",
						"on-click-action": { name: "complete", payload: {} },
					},
				],
			},
		},
	],
};

const invalidFlowJson = {
	version: "5.0",
	screens: [
		{
			id: "SUCCESS",
			terminal: false,
			layout: { type: "SingleColumnLayout", children: [] },
		},
	],
};

const createFakeAdmin = (seed: Partial<FakeDb>) => {
	const db: FakeDb = {
		campaign_recipients: [],
		campaigns: [],
		channels: [],
		contacts: [],
		conversations: [],
		messages: [],
		whatsapp_flow_events: [],
		whatsapp_flows: [],
		...seed,
	};
	const idCounters: Record<string, number> = {};

	const nextId = (table: string) => {
		idCounters[table] = (idCounters[table] ?? 0) + 1;
		return `${table}-${idCounters[table]}`;
	};

	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private sort: { column: string; ascending: boolean } | null = null;

		constructor(private readonly table: keyof FakeDb) {}

		select(_clause = "*") {
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		or(expression: string) {
			const alternatives = expression.split(",").map((part) => {
				const [column, operator, ...rest] = part.split(".");
				return { column, operator, value: rest.join(".") };
			});
			this.filters.push((row) =>
				alternatives.some(
					(alt) => alt.operator === "eq" && row[alt.column ?? ""] === alt.value,
				),
			);
			return this;
		}

		order(column: string, options?: { ascending?: boolean }) {
			this.sort = { column, ascending: options?.ascending ?? true };
			return this;
		}

		insert(row: Row | Row[]) {
			const inserted = (Array.isArray(row) ? row : [row]).map((entry) => ({
				id: entry.id ?? nextId(String(this.table)),
				created_at: entry.created_at ?? baseTimestamp,
				updated_at: entry.updated_at ?? baseTimestamp,
				...entry,
			}));
			db[this.table].push(...inserted);
			return new MutationQuery(inserted);
		}

		upsert(row: Row | Row[], options?: { onConflict?: string }) {
			const upserted: Row[] = [];
			for (const entry of Array.isArray(row) ? row : [row]) {
				const existing = db[this.table].find((candidate) => {
					if (
						this.table === "whatsapp_flow_events" &&
						options?.onConflict === "workspace_id,event_key"
					) {
						return (
							candidate.workspace_id === entry.workspace_id &&
							candidate.event_key === entry.event_key
						);
					}
					if (
						this.table === "whatsapp_flows" &&
						options?.onConflict === "workspace_id,slug"
					) {
						return (
							candidate.workspace_id === entry.workspace_id &&
							candidate.slug === entry.slug
						);
					}
					return candidate.id === entry.id && entry.id != null;
				});
				if (existing) {
					const patch = Object.fromEntries(
						Object.entries(entry).filter(([, value]) => value !== undefined),
					);
					Object.assign(existing, patch, { updated_at: baseTimestamp });
					upserted.push(existing);
					continue;
				}
				const inserted = {
					id: entry.id ?? nextId(String(this.table)),
					created_at: entry.created_at ?? baseTimestamp,
					updated_at: entry.updated_at ?? baseTimestamp,
					...entry,
				};
				db[this.table].push(inserted);
				upserted.push(inserted);
			}
			return new MutationQuery(upserted);
		}

		update(patch: Row) {
			return new UpdateQuery(this.table, this.filters, patch);
		}

		maybeSingle() {
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.rows(), error: null }).then(resolve);
		}

		private rows() {
			const rows = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			if (this.sort) {
				const { column, ascending } = this.sort;
				rows.sort(
					(left, right) =>
						String(left[column] ?? "").localeCompare(
							String(right[column] ?? ""),
						) * (ascending ? 1 : -1),
				);
			}
			return rows;
		}
	}

	class MutationQuery {
		constructor(private readonly rows: Row[]) {}

		select() {
			return this;
		}

		single() {
			return Promise.resolve({ data: this.rows[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase mutation builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.rows, error: null }).then(resolve);
		}
	}

	class UpdateQuery {
		private filters: Array<(row: Row) => boolean>;

		constructor(
			private readonly table: keyof FakeDb,
			filters: Array<(row: Row) => boolean>,
			private readonly patch: Row,
		) {
			this.filters = [...filters];
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		select() {
			return this;
		}

		maybeSingle() {
			return Promise.resolve({ data: this.apply()[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase mutation builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.apply(), error: null }).then(resolve);
		}

		private apply() {
			const updated: Row[] = [];
			for (const row of db[this.table]) {
				if (this.filters.every((filter) => filter(row))) {
					Object.assign(row, this.patch);
					updated.push(row);
				}
			}
			return updated;
		}
	}

	return {
		db,
		admin: {
			from(table: keyof FakeDb) {
				if (!(table in db)) {
					throw new Error(`missing fake table: ${String(table)}`);
				}
				return new Query(table);
			},
		},
	};
};

const createFlowRow = (overrides: Row = {}): Row => ({
	id: "flow-1",
	workspace_id: "ws-1",
	channel_id: "channel-1",
	name: "Quote flow",
	slug: "quote_flow",
	categories: ["OTHER"],
	flow_json_version: "5.0",
	data_api_version: null,
	meta_flow_id: "meta-1",
	meta_status: "published",
	local_status: "published",
	flow_json: validFlowJson,
	validation_errors: [],
	preview_url: null,
	endpoint_uri: null,
	last_uploaded_flow_json_hash: null,
	published_flow_json_hash: null,
	published_at: null,
	last_synced_at: null,
	created_by: null,
	created_at: baseTimestamp,
	updated_at: baseTimestamp,
	...overrides,
});

describe("whatsapp flows adapter", () => {
	it("scopes list and get by workspace and omits raw flow JSON from summaries", async () => {
		const { admin } = createFakeAdmin({
			whatsapp_flows: [
				createFlowRow(),
				createFlowRow({ id: "flow-2", workspace_id: "ws-2", slug: "other" }),
			],
		});

		const list = await listWhatsappFlowsInSupabase(admin as never, "ws-1");
		expect(list).toHaveLength(1);
		expect(list[0]?.id).toBe("flow-1");
		expect(list[0]).not.toHaveProperty("flowJson");

		expect(
			await getWhatsappFlowByIdInSupabase(admin as never, "ws-1", "flow-2"),
		).toBeNull();
	});

	it("upserts only within the caller workspace", async () => {
		const { admin, db } = createFakeAdmin({
			whatsapp_flows: [createFlowRow({ workspace_id: "ws-2", slug: "shared" })],
		});

		const result = await upsertWhatsappFlowInSupabase(admin as never, {
			workspaceId: "ws-1",
			name: "Shared",
			slug: "shared",
			flowJson: validFlowJson,
		});

		expect(result.workspaceId).toBe("ws-1");
		expect(db.whatsapp_flows).toHaveLength(2);
		expect(
			db.whatsapp_flows.find((flow) => flow.id === "flow-1")?.workspace_id,
		).toBe("ws-2");
	});

	it("rejects explicit flow id updates outside the caller workspace", async () => {
		const { admin, db } = createFakeAdmin({
			whatsapp_flows: [
				createFlowRow({ id: "flow-foreign", workspace_id: "ws-2" }),
			],
		});

		await expect(
			upsertWhatsappFlowInSupabase(admin as never, {
				workspaceId: "ws-1",
				flowId: "flow-foreign",
				name: "Foreign",
				slug: "foreign",
				flowJson: validFlowJson,
			}),
		).rejects.toThrow("flow_not_found_in_workspace");
		expect(db.whatsapp_flows).toHaveLength(1);
		expect(db.whatsapp_flows[0]?.workspace_id).toBe("ws-2");
	});

	it("persists validation errors on invalid local flow JSON", async () => {
		const { admin, db } = createFakeAdmin({
			whatsapp_flows: [createFlowRow({ flow_json: invalidFlowJson })],
		});

		const result = await validateWhatsappFlowInSupabase(
			admin as never,
			"ws-1",
			"flow-1",
		);

		expect(result.ok).toBe(false);
		expect(result.issues.length).toBeGreaterThan(0);
		expect(db.whatsapp_flows[0]?.validation_errors).toEqual(result.issues);
		expect(db.whatsapp_flows[0]?.local_status).toBe("failed");
	});

	it("records flow events idempotently by workspace event key", async () => {
		const { admin, db } = createFakeAdmin({});

		await recordWhatsappFlowEventInSupabase(admin as never, {
			workspaceId: "ws-1",
			eventType: "flow.completed",
			eventKey: "event-1",
			flowToken: "raw-token",
			responseRedacted: { interest: "call_me" },
			responseJson: { interest: "call_me", phone: "+390000" },
		});
		await recordWhatsappFlowEventInSupabase(admin as never, {
			workspaceId: "ws-1",
			eventType: "flow.completed",
			eventKey: "event-1",
			flowToken: "raw-token",
			responseRedacted: { interest: "send_options" },
		});

		expect(db.whatsapp_flow_events).toHaveLength(1);
		expect(db.whatsapp_flow_events[0]?.flow_token_hash).toMatch(
			/^[a-f0-9]{64}$/,
		);
		expect(db.whatsapp_flow_events[0]?.flow_token_hash).not.toBe("raw-token");
		expect(db.whatsapp_flow_events[0]?.response_json).toEqual({
			interest: "call_me",
			phone: "+390000",
		});
	});

	it("rejects flow events referencing records from another workspace", async () => {
		const { admin } = createFakeAdmin({
			contacts: [{ id: "contact-1", workspace_id: "ws-2" }],
			whatsapp_flows: [createFlowRow({ id: "flow-1", workspace_id: "ws-1" })],
		});

		await expect(
			recordWhatsappFlowEventInSupabase(admin as never, {
				workspaceId: "ws-1",
				eventType: "flow.completed",
				eventKey: "event-cross",
				flowId: "flow-1",
				contactId: "contact-1",
				responseRedacted: { interest: "call_me" },
			}),
		).rejects.toThrow("contact_not_found_in_workspace");
	});

	it("does not expose raw response payloads from flow summaries", async () => {
		const { admin } = createFakeAdmin({
			whatsapp_flow_events: [
				{
					id: "event-1",
					workspace_id: "ws-1",
					event_key: "event-1",
					event_type: "flow.completed",
					response_json: { phone: "+390000" },
					raw_payload: { nested: "secret" },
				},
			],
			whatsapp_flows: [createFlowRow()],
		});

		const summary = await listWhatsappFlowsInSupabase(admin as never, "ws-1");
		expect(JSON.stringify(summary)).not.toContain("+390000");
		expect(JSON.stringify(summary)).not.toContain("secret");
	});

	it("maps Meta statuses to normalized lowercase runtime statuses", () => {
		expect(normalizeWhatsappFlowStatus("DRAFT")).toBe("draft");
		expect(normalizeWhatsappFlowStatus("PUBLISHED")).toBe("published");
		expect(normalizeWhatsappFlowStatus("THROTTLED")).toBe("throttled");
		expect(normalizeWhatsappFlowStatus("BLOCKED")).toBe("blocked");
		expect(normalizeWhatsappFlowStatus("mystery")).toBe("unknown");
	});

	it("updates lifecycle status by workspace-scoped Meta Flow id", async () => {
		const { admin, db } = createFakeAdmin({
			whatsapp_flows: [
				createFlowRow({ meta_flow_id: "meta-shared", local_status: "draft" }),
				createFlowRow({
					id: "flow-other-ws",
					workspace_id: "ws-2",
					meta_flow_id: "meta-shared",
					local_status: "draft",
				}),
			],
		});

		expect(
			await updateWhatsappFlowLifecycleStatusInSupabase(admin as never, {
				workspaceId: "ws-1",
				metaFlowId: "meta-shared",
				status: "PUBLISHED",
			}),
		).toBe(true);

		expect(db.whatsapp_flows[0]).toMatchObject({
			workspace_id: "ws-1",
			meta_flow_id: "meta-shared",
			meta_status: "published",
			local_status: "published",
		});
		expect(db.whatsapp_flows[1]).toMatchObject({
			workspace_id: "ws-2",
			meta_flow_id: "meta-shared",
			local_status: "draft",
		});
	});

	it("resolves sendable flows by local id or Meta id while enforcing workspace/channel/status", async () => {
		const { admin } = createFakeAdmin({
			whatsapp_flows: [
				createFlowRow(),
				createFlowRow({
					id: "draft",
					meta_flow_id: "meta-draft",
					local_status: "draft",
				}),
				createFlowRow({
					id: "other-ws",
					workspace_id: "ws-2",
					meta_flow_id: "meta-2",
				}),
			],
		});

		await expect(
			resolveWhatsappFlowForSendInSupabase(admin as never, {
				workspaceId: "ws-1",
				flowIdOrMetaId: "draft",
			}),
		).rejects.toThrow("flow_not_published");
		await expect(
			resolveWhatsappFlowForSendInSupabase(admin as never, {
				workspaceId: "ws-1",
				flowIdOrMetaId: "flow-1",
				channelId: "channel-2",
			}),
		).rejects.toThrow("flow_channel_mismatch");
		expect(
			await resolveWhatsappFlowForSendInSupabase(admin as never, {
				workspaceId: "ws-1",
				flowIdOrMetaId: "meta-1",
				channelId: "channel-1",
			}),
		).toMatchObject({
			localFlowId: "flow-1",
			metaFlowId: "meta-1",
			firstScreenId: "START",
		});
		expect(
			await resolveWhatsappFlowForSendInSupabase(admin as never, {
				workspaceId: "ws-1",
				flowIdOrMetaId: "meta-2",
			}),
		).toBeNull();
	});
});
