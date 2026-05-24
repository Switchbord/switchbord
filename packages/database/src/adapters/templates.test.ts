import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	computeTemplateContentHash,
	createTemplateInSupabase,
	syncTemplatesFromMetaInSupabase,
} from "./templates";

const fetchMetaTemplatesMock = vi.hoisted(() => vi.fn());
const readWorkspaceSecretMock = vi.hoisted(() => vi.fn());
const insertAuditLogMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/whatsapp", () => ({
	fetchMetaTemplates: fetchMetaTemplatesMock,
}));

vi.mock("../vault-store", () => ({
	readWorkspaceSecret: readWorkspaceSecretMock,
}));

vi.mock("./messages", () => ({
	insertAuditLog: insertAuditLogMock,
}));

type FakeRow = Record<string, unknown>;

type FakeDb = {
	channels: FakeRow[];
	templates: FakeRow[];
	template_versions: FakeRow[];
	workspaces: FakeRow[];
};

const baseTimestamp = "2026-05-04T10:00:00.000Z";

const createFakeAdmin = (seed: Partial<FakeDb>) => {
	const db: FakeDb = {
		channels: [],
		templates: [],
		template_versions: [],
		workspaces: [],
		...seed,
	};
	const idCounters: Record<string, number> = {};

	const nextId = (table: string) => {
		idCounters[table] = (idCounters[table] ?? 0) + 1;
		return `${table}-${idCounters[table]}`;
	};

	class Query {
		private filters: Array<(row: FakeRow) => boolean> = [];
		private orderBy: Array<{ column: string; ascending: boolean }> = [];
		private limitCount: number | null = null;

		constructor(private readonly table: keyof FakeDb) {}

		select(_clause = "*") {
			return this;
		}

		maybeSingle() {
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		single() {
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		in(column: string, values: readonly unknown[]) {
			const valueSet = new Set(values);
			this.filters.push((row) => valueSet.has(row[column]));
			return this;
		}

		order(column: string, options: { ascending?: boolean } = {}) {
			this.orderBy.push({ column, ascending: options.ascending ?? true });
			return this;
		}

		limit(count: number) {
			this.limitCount = count;
			return this;
		}

		insert(row: FakeRow | FakeRow[]) {
			const entries = Array.isArray(row) ? row : [row];
			const inserted = entries.map((entry) => ({
				id: entry.id ?? nextId(String(this.table)),
				created_at: entry.created_at ?? baseTimestamp,
				updated_at: entry.updated_at ?? baseTimestamp,
				...entry,
			}));
			db[this.table].push(...inserted);
			return new MutationQuery(inserted);
		}

		update(patch: FakeRow) {
			return new UpdateQuery(this.table, this.filters, patch);
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then(resolve: (value: { data: FakeRow[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.rows(), error: null }).then(resolve);
		}

		private rows() {
			let rows = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			for (const { column, ascending } of this.orderBy) {
				rows = [...rows].sort((left, right) => {
					const leftValue = String(left[column] ?? "");
					const rightValue = String(right[column] ?? "");
					return ascending
						? leftValue.localeCompare(rightValue)
						: rightValue.localeCompare(leftValue);
				});
			}
			if (this.limitCount !== null) {
				rows = rows.slice(0, this.limitCount);
			}
			return rows;
		}
	}

	class MutationQuery {
		constructor(private readonly rows: FakeRow[]) {}

		select() {
			return this;
		}

		single() {
			return Promise.resolve({ data: this.rows[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase mutation builders are awaitable in adapter tests.
		then(resolve: (value: { data: FakeRow[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.rows, error: null }).then(resolve);
		}
	}

	class UpdateQuery {
		private filters: Array<(row: FakeRow) => boolean>;

		constructor(
			private readonly table: keyof FakeDb,
			filters: Array<(row: FakeRow) => boolean>,
			private readonly patch: FakeRow,
		) {
			this.filters = [...filters];
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		select(_clause = "*") {
			return this;
		}

		maybeSingle() {
			return Promise.resolve({
				data: this.updatedRows()[0] ?? null,
				error: null,
			});
		}

		single() {
			return Promise.resolve({
				data: this.updatedRows()[0] ?? null,
				error: null,
			});
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase mutation builders are awaitable in adapter tests.
		then(resolve: (value: { data: FakeRow[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.updatedRows(), error: null }).then(
				resolve,
			);
		}

		private updatedRows() {
			const updated = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			for (const row of updated) {
				Object.assign(row, this.patch);
			}
			return updated;
		}
	}

	return {
		admin: {
			from(table: keyof FakeDb) {
				return new Query(table);
			},
		},
		db,
	};
};

const createWorkspace = (overrides: FakeRow = {}): FakeRow => ({
	id: "ws-1",
	metadata: { activeChannelId: "channel-b" },
	...overrides,
});

const createChannel = (overrides: FakeRow = {}): FakeRow => ({
	id: "channel-b",
	workspace_id: "ws-1",
	provider: "meta_whatsapp_cloud",
	channel_type: "production",
	display_name: "WhatsApp B",
	phone_number_id: "phone-b",
	phone_number_e164: "+15550000002",
	waba_id: "waba-b",
	quality_rating: null,
	throughput_tier: null,
	is_active: true,
	created_at: baseTimestamp,
	updated_at: baseTimestamp,
	...overrides,
});

const createTemplate = (overrides: FakeRow = {}): FakeRow => ({
	id: "template-a",
	workspace_id: "ws-1",
	channel_id: "channel-a",
	name: "shared_template",
	locale: "it",
	category: "utility",
	status: "approved",
	meta_template_id: "meta-a-old",
	components: [],
	variables: [],
	preview: "Old",
	last_synced_at: baseTimestamp,
	created_at: baseTimestamp,
	updated_at: baseTimestamp,
	...overrides,
});

const createMetaTemplate = (overrides: FakeRow = {}) => ({
	id: "meta-b",
	name: "shared_template",
	language: "it",
	category: "UTILITY",
	status: "APPROVED",
	components: [{ type: "BODY", text: "Ciao {{1}}" }],
	...overrides,
});

beforeEach(() => {
	fetchMetaTemplatesMock.mockReset();
	readWorkspaceSecretMock.mockReset();
	insertAuditLogMock.mockReset();
	readWorkspaceSecretMock.mockResolvedValue("meta-token");
});

describe("template version helpers", () => {
	it("computes a stable hash that changes when components, preview, or variables differ", () => {
		const base = {
			metaTemplateId: null,
			name: "order_update",
			locale: "en_US",
			category: "utility",
			status: "draft",
			components: [{ type: "BODY", text: "Hello {{1}}" }],
			variables: ["{{1}}"],
			preview: "Hello {{1}}",
		} as const;

		const baseHash = computeTemplateContentHash(base);

		expect(baseHash).toMatch(/^[a-f0-9]{32}$/);
		expect(computeTemplateContentHash(base)).toBe(baseHash);
		expect(
			computeTemplateContentHash({
				...base,
				components: [{ type: "BODY", text: "Hi {{1}}" }],
			}),
		).not.toBe(baseHash);
		expect(
			computeTemplateContentHash({ ...base, preview: "Different preview" }),
		).not.toBe(baseHash);
		expect(
			computeTemplateContentHash({ ...base, variables: ["{{1}}", "{{2}}"] }),
		).not.toBe(baseHash);
	});
});

describe("createTemplateInSupabase", () => {
	it("creates an initial immutable version and stores it as the current template version", async () => {
		const { admin, db } = createFakeAdmin({
			workspaces: [createWorkspace()],
			channels: [createChannel()],
		});

		const template = await createTemplateInSupabase(admin as never, {
			workspaceId: "ws-1",
			name: "order_update",
			category: "UTILITY",
			bodyText: "Hello {{1}}",
			headerText: "Order update",
			footerText: "Thanks",
		});

		expect(db.template_versions).toHaveLength(1);
		const version = db.template_versions[0];
		expect(version).toMatchObject({
			workspace_id: "ws-1",
			template_id: template.id,
			channel_id: "channel-b",
			version_number: 1,
			source: "switchbord",
			category: "utility",
			locale: "en_US",
			status: "draft",
			preview: "Hello {{1}}",
			variables: ["{{1}}"],
		});
		expect(version.content_hash).toBe(
			computeTemplateContentHash({
				metaTemplateId: null,
				name: "order_update",
				locale: "en_US",
				category: "utility",
				status: "draft",
				components: version.components,
				variables: ["{{1}}"],
				preview: "Hello {{1}}",
			}),
		);
		expect(version.content_hash).toMatch(/^[a-f0-9]{32}$/);
		expect(db.templates[0]?.current_version_id).toBe(version.id);
	});
});

describe("syncTemplatesFromMetaInSupabase", () => {
	it("does not update same-name templates scoped to a different WABA", async () => {
		fetchMetaTemplatesMock.mockResolvedValue([createMetaTemplate()]);
		const { admin, db } = createFakeAdmin({
			workspaces: [createWorkspace()],
			channels: [
				createChannel({ id: "channel-a", waba_id: "waba-a" }),
				createChannel(),
			],
			templates: [createTemplate()],
		});

		const summary = await syncTemplatesFromMetaInSupabase(
			admin as never,
			"ws-1",
		);

		expect(summary).toEqual({ added: 1, updated: 0, unchanged: 0, total: 1 });
		expect(db.templates).toHaveLength(2);
		expect(db.templates[0]).toMatchObject({
			id: "template-a",
			channel_id: "channel-a",
			meta_template_id: "meta-a-old",
		});
		expect(db.templates[1]).toMatchObject({
			channel_id: "channel-b",
			meta_template_id: "meta-b",
			name: "shared_template",
			locale: "it",
		});
		expect(fetchMetaTemplatesMock).toHaveBeenCalledWith({
			accessToken: "meta-token",
			wabaId: "waba-b",
		});
	});

	it("reuses an existing template version for unchanged Meta syncs", async () => {
		fetchMetaTemplatesMock.mockResolvedValue([createMetaTemplate()]);
		const template = createTemplate({
			id: "template-b",
			channel_id: "channel-b",
			meta_template_id: "meta-b",
			components: [{ type: "BODY", text: "Ciao {{1}}" }],
			variables: ["{{1}}"],
			preview: "Ciao {{1}}",
		});
		const existingHash = computeTemplateContentHash({
			metaTemplateId: "meta-b",
			name: "shared_template",
			locale: "it",
			category: "utility",
			status: "approved",
			components: template.components,
			variables: ["{{1}}"],
			preview: "Ciao {{1}}",
		});
		template.current_version_id = "version-existing";
		const { admin, db } = createFakeAdmin({
			workspaces: [createWorkspace()],
			channels: [createChannel()],
			templates: [template],
			template_versions: [
				{
					id: "version-existing",
					workspace_id: "ws-1",
					template_id: "template-b",
					channel_id: "channel-b",
					version_number: 1,
					content_hash: existingHash,
					source: "backfill",
				},
			],
		});

		const summary = await syncTemplatesFromMetaInSupabase(
			admin as never,
			"ws-1",
		);

		expect(summary).toEqual({ added: 0, updated: 0, unchanged: 1, total: 1 });
		expect(db.template_versions).toHaveLength(1);
		expect(db.templates[0]?.current_version_id).toBe("version-existing");
	});

	it("creates an immutable version for templates inserted from Meta sync", async () => {
		fetchMetaTemplatesMock.mockResolvedValue([createMetaTemplate()]);
		const { admin, db } = createFakeAdmin({
			workspaces: [createWorkspace()],
			channels: [createChannel()],
		});

		const summary = await syncTemplatesFromMetaInSupabase(
			admin as never,
			"ws-1",
		);

		expect(summary).toEqual({ added: 1, updated: 0, unchanged: 0, total: 1 });
		expect(db.template_versions).toHaveLength(1);
		expect(db.templates[0]?.current_version_id).toBe(
			db.template_versions[0]?.id,
		);
		expect(db.template_versions[0]).toMatchObject({
			workspace_id: "ws-1",
			template_id: db.templates[0]?.id,
			channel_id: "channel-b",
			version_number: 1,
			source: "meta",
			meta_template_id: "meta-b",
		});
	});

	it("updates a same-WABA template even when it belongs to another phone channel", async () => {
		fetchMetaTemplatesMock.mockResolvedValue([createMetaTemplate()]);
		const { admin, db } = createFakeAdmin({
			workspaces: [createWorkspace()],
			channels: [
				createChannel({ id: "channel-a", waba_id: "waba-shared" }),
				createChannel({ waba_id: "waba-shared" }),
			],
			templates: [createTemplate()],
		});

		const summary = await syncTemplatesFromMetaInSupabase(
			admin as never,
			"ws-1",
		);

		expect(summary).toEqual({ added: 0, updated: 1, unchanged: 0, total: 1 });
		expect(db.templates).toHaveLength(1);
		expect(db.templates[0]).toMatchObject({
			id: "template-a",
			channel_id: "channel-a",
			meta_template_id: "meta-b",
			preview: "Ciao {{1}}",
		});
		expect(fetchMetaTemplatesMock).toHaveBeenCalledWith({
			accessToken: "meta-token",
			wabaId: "waba-shared",
		});
	});
});
