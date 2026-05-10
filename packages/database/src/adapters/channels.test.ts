import { describe, expect, it } from "vitest";
import {
	createWebsiteWidgetChannel,
	createWorkspaceChannel,
	deactivateWorkspaceChannel,
	getWebsiteWidgetChannelBySlug,
	listWebsiteWidgetChannels,
	listWorkspaceChannels,
	resolveWorkspaceChannel,
	setWebsiteWidgetChannelEnabled,
	updateChannelSettingsInSupabase,
	updateWebsiteWidgetChannel,
	updateWorkspaceChannel,
	WORKSPACE_CHANNEL_AMBIGUOUS_ERROR,
	WORKSPACE_CHANNEL_NOT_FOUND_ERROR,
	WORKSPACE_CHANNEL_ROUTING_CONFLICT_ERROR,
} from "./channels";
import { ensureChannelForSignal } from "./messages";

type Row = Record<string, unknown>;

type FakeDb = {
	audit_logs: Row[];
	ai_privacy_settings: Row[];
	channels: Row[];
	workspace_members: Row[];
	workspace_invites: Row[];
	phone_number_routing: Row[];
	website_widget_channels: Row[];
	whatsapp_provider_accounts: Row[];
	workspaces: Row[];
};

const createChannel = (overrides: Partial<Row>): Row => ({
	id: "ch-1",
	workspace_id: "ws-1",
	provider: "meta_whatsapp_cloud",
	provider_account_id: null,
	channel_type: "production",
	display_name: "Main channel",
	phone_number_id: "111",
	waba_id: "waba-1",
	phone_number_e164: "+111",
	quality_rating: null,
	throughput_tier: null,
	is_active: true,
	metadata: {},
	created_at: "2026-01-01T00:00:00.000Z",
	updated_at: "2026-01-01T00:00:00.000Z",
	...overrides,
});

const parseSelectColumns = (clause: string) =>
	clause
		.split(",")
		.map((column) => column.trim())
		.filter(Boolean);

const createFakeAdmin = (db: FakeDb) => {
	class Query {
		private readonly filters: Array<(row: Row) => boolean> = [];
		private readonly orderings: Array<{
			readonly column: string;
			readonly ascending: boolean;
		}> = [];
		private selectedColumns: readonly string[] | null = null;
		private limitCount: number | null = null;
		private pendingInsert: Row | null = null;
		private pendingUpdate: Row | null = null;
		private pendingUpsert: {
			readonly payload: Row;
			readonly conflictKey: string;
		} | null = null;

		constructor(private readonly table: keyof FakeDb) {}

		select(clause = "*") {
			if (clause !== "*") {
				this.selectedColumns = parseSelectColumns(clause);
			}
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		order(column: string, options?: { readonly ascending?: boolean }) {
			this.orderings.push({
				column,
				ascending: options?.ascending ?? true,
			});
			return this;
		}

		limit(count: number) {
			this.limitCount = count;
			return this;
		}

		insert(payload: Row) {
			this.pendingInsert = { ...payload };
			return this;
		}

		update(payload: Row) {
			this.pendingUpdate = { ...payload };
			return this;
		}

		upsert(payload: Row, options?: { readonly onConflict?: string }) {
			this.pendingUpsert = {
				payload: { ...payload },
				conflictKey: options?.onConflict ?? "id",
			};
			return this;
		}

		in(column: string, values: readonly unknown[]) {
			const valueSet = new Set(values);
			this.filters.push((row) => valueSet.has(row[column]));
			return this;
		}

		maybeSingle() {
			const rows = this.executeRows();
			return Promise.resolve({ data: rows[0] ?? null, error: null });
		}

		single() {
			const rows = this.executeRows();
			return Promise.resolve({ data: rows[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: Supabase query builders are thenable; tests model that contract.
		then<TResult1 = { data: Row[]; error: null }, TResult2 = never>(
			onfulfilled?:
				| ((value: {
						data: Row[];
						error: null;
				  }) => TResult1 | PromiseLike<TResult1>)
				| null,
			onrejected?:
				| ((reason: unknown) => TResult2 | PromiseLike<TResult2>)
				| null,
		) {
			return Promise.resolve({ data: this.executeRows(), error: null }).then(
				onfulfilled,
				onrejected,
			);
		}

		private executeRows() {
			if (!(this.table in db)) {
				throw new Error(`missing fake table: ${String(this.table)}`);
			}
			if (this.pendingInsert) {
				const row = {
					id: `${this.table}-${db[this.table].length + 1}`,
					created_at: "2026-01-02T00:00:00.000Z",
					updated_at: "2026-01-02T00:00:00.000Z",
					...this.pendingInsert,
				};
				db[this.table].push(row);
				this.pendingInsert = null;
				return this.project([row]);
			}

			if (this.pendingUpsert) {
				const conflictColumns = this.pendingUpsert.conflictKey
					.split(",")
					.map((column) => column.trim())
					.filter(Boolean);
				const existing = db[this.table].find((row) =>
					conflictColumns.every(
						(column) => row[column] === this.pendingUpsert?.payload[column],
					),
				);
				const row = existing ?? {
					id: `${this.table}-${db[this.table].length + 1}`,
					created_at: "2026-01-02T00:00:00.000Z",
					updated_at: "2026-01-02T00:00:00.000Z",
				};
				Object.assign(row, this.pendingUpsert.payload);
				if (!existing) {
					db[this.table].push(row);
				}
				this.pendingUpsert = null;
				return this.project([row]);
			}

			let rows = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);

			if (this.pendingUpdate) {
				for (const row of rows) {
					Object.assign(row, this.pendingUpdate, {
						updated_at: "2026-01-03T00:00:00.000Z",
					});
				}
				this.pendingUpdate = null;
			}

			for (const ordering of this.orderings) {
				rows = [...rows].sort((left, right) => {
					const leftValue = left[ordering.column];
					const rightValue = right[ordering.column];
					if (leftValue === rightValue) return 0;
					const direction = ordering.ascending ? 1 : -1;
					return leftValue > rightValue ? direction : -direction;
				});
			}

			if (this.limitCount !== null) {
				rows = rows.slice(0, this.limitCount);
			}

			return this.project(rows);
		}

		private project(rows: readonly Row[]) {
			if (!this.selectedColumns) {
				return rows.map((row) => ({ ...row }));
			}
			return rows.map((row) =>
				Object.fromEntries(
					this.selectedColumns?.map((column) => [column, row[column]]) ?? [],
				),
			);
		}
	}

	return {
		db,
		from(table: keyof FakeDb) {
			return new Query(table);
		},
	};
};

const asAdmin = (db: FakeDb) => createFakeAdmin(db) as never;

const createDb = (overrides: Partial<FakeDb> = {}): FakeDb => ({
	audit_logs: [],
	ai_privacy_settings: [],
	channels: [],
	workspace_members: [],
	workspace_invites: [],
	phone_number_routing: [],
	website_widget_channels: [],
	whatsapp_provider_accounts: [],
	workspaces: [{ id: "ws-1", metadata: {} }],
	...overrides,
});

describe("workspace channel resolver", () => {
	it("resolves an explicit active channel scoped to the workspace", async () => {
		const db = createDb({
			workspaces: [{ id: "ws-1", metadata: { activeChannelId: "ch-default" } }],
			channels: [
				createChannel({ id: "ch-explicit", workspace_id: "ws-1" }),
				createChannel({ id: "ch-foreign", workspace_id: "ws-2" }),
			],
		});

		await expect(
			resolveWorkspaceChannel(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
				channelId: "ch-explicit",
			}),
		).resolves.toMatchObject({ id: "ch-explicit", isActive: true });
	});

	it("rejects an explicit channel from another workspace", async () => {
		const db = createDb({
			channels: [createChannel({ id: "ch-foreign", workspace_id: "ws-2" })],
		});

		await expect(
			resolveWorkspaceChannel(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
				channelId: "ch-foreign",
			}),
		).rejects.toThrow(WORKSPACE_CHANNEL_NOT_FOUND_ERROR);
	});

	it("uses the active metadata default before considering single-active fallback", async () => {
		const db = createDb({
			workspaces: [{ id: "ws-1", metadata: { activeChannelId: "ch-default" } }],
			channels: [
				createChannel({
					id: "ch-default",
					workspace_id: "ws-1",
					created_at: "2026-01-01T00:00:00.000Z",
				}),
				createChannel({
					id: "ch-newer",
					workspace_id: "ws-1",
					created_at: "2026-01-02T00:00:00.000Z",
				}),
			],
		});

		await expect(
			resolveWorkspaceChannel(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
			}),
		).resolves.toMatchObject({ id: "ch-default", isDefault: true });
	});

	it("falls back to the only active WhatsApp channel when metadata default is inactive", async () => {
		const db = createDb({
			workspaces: [{ id: "ws-1", metadata: { activeChannelId: "ch-default" } }],
			channels: [
				createChannel({
					id: "ch-default",
					workspace_id: "ws-1",
					is_active: false,
				}),
				createChannel({
					id: "ch-widget",
					workspace_id: "ws-1",
					provider: "website_widget",
					phone_number_id: null,
					phone_number_e164: null,
					waba_id: null,
					is_active: true,
				}),
				createChannel({
					id: "ch-only-active",
					workspace_id: "ws-1",
					is_active: true,
				}),
			],
		});

		await expect(
			resolveWorkspaceChannel(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
			}),
		).resolves.toMatchObject({ id: "ch-only-active", isDefault: false });
	});

	it("returns null when a workspace has no active channel", async () => {
		const db = createDb({
			channels: [createChannel({ id: "ch-inactive", is_active: false })],
		});

		await expect(
			resolveWorkspaceChannel(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
			}),
		).resolves.toBeNull();
	});

	it("fails instead of silently picking latest when active channels are ambiguous", async () => {
		const db = createDb({
			channels: [
				createChannel({ id: "ch-a", workspace_id: "ws-1" }),
				createChannel({ id: "ch-b", workspace_id: "ws-1" }),
			],
		});

		await expect(
			resolveWorkspaceChannel(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
			}),
		).rejects.toThrow(WORKSPACE_CHANNEL_AMBIGUOUS_ERROR);
	});

	it("lists WhatsApp workspace channels default-first, active before inactive, then newest", async () => {
		const db = createDb({
			workspaces: [{ id: "ws-1", metadata: { activeChannelId: "ch-default" } }],
			channels: [
				createChannel({
					id: "ch-inactive",
					workspace_id: "ws-1",
					is_active: false,
					created_at: "2026-01-04T00:00:00.000Z",
				}),
				createChannel({
					id: "ch-widget",
					workspace_id: "ws-1",
					provider: "website_widget",
					phone_number_id: null,
					phone_number_e164: null,
					waba_id: null,
					created_at: "2026-01-05T00:00:00.000Z",
				}),
				createChannel({
					id: "ch-active-new",
					workspace_id: "ws-1",
					created_at: "2026-01-03T00:00:00.000Z",
				}),
				createChannel({
					id: "ch-default",
					workspace_id: "ws-1",
					created_at: "2026-01-01T00:00:00.000Z",
				}),
				createChannel({
					id: "ch-foreign",
					workspace_id: "ws-2",
					created_at: "2026-01-05T00:00:00.000Z",
				}),
			],
		});

		await expect(
			listWorkspaceChannels(createFakeAdmin(db) as never, "ws-1"),
		).resolves.toMatchObject([
			{ id: "ch-default", isDefault: true },
			{ id: "ch-active-new", isDefault: false },
			{ id: "ch-inactive", isDefault: false },
		]);
	});

	it("round-trips auto-reply mode and agent id through channel settings reads", async () => {
		const db = createDb({
			workspaces: [{ id: "ws-1", metadata: { activeChannelId: "ch-default" } }],
			channels: [
				createChannel({
					id: "ch-default",
					workspace_id: "ws-1",
					auto_reply_mode: "draft",
					auto_reply_agent_id: "agent-1",
				}),
			],
		});

		await expect(
			listWorkspaceChannels(createFakeAdmin(db) as never, "ws-1"),
		).resolves.toMatchObject([
			{
				id: "ch-default",
				autoReplyMode: "draft",
				autoReplyAgentId: "agent-1",
			},
		]);
	});

	it("persists auto-reply settings on first channel creation", async () => {
		const db = createDb({
			workspaces: [
				{
					id: "ws-1",
					slug: "switchbord",
					name: "Switchbord",
					locale: "en",
					timezone: "UTC",
					metadata: {},
				},
			],
			channels: [],
		});

		await updateChannelSettingsInSupabase(createFakeAdmin(db) as never, {
			workspaceId: "ws-1",
			displayName: "Main channel",
			isActive: true,
			phoneNumberId: "111",
			wabaId: "waba-1",
			phoneNumberE164: "+111",
			autoReplyMode: "draft",
			autoReplyAgentId: "agent-1",
		});

		expect(db.channels[0]).toMatchObject({
			auto_reply_mode: "draft",
			auto_reply_agent_id: "agent-1",
		});
	});
});

describe("website widget channel foundation", () => {
	it("creates a website widget channel without WhatsApp identifiers or routing", async () => {
		const db = createDb();
		const admin = createFakeAdmin(db) as never;

		await expect(
			createWebsiteWidgetChannel(admin, {
				workspaceId: "ws-1",
				displayName: "Website chat",
				slug: "switchbord-support",
				allowedOrigins: ["https://switchbord.ai"],
				theme: { accent: "#111827" },
				settings: { welcomeMessage: "How can we help?" },
				forms: { prechat: { enabled: false } },
			}),
		).resolves.toMatchObject({
			provider: "website_widget",
			displayName: "Website chat",
			phoneNumberId: "",
			wabaId: "",
			phoneNumberE164: "",
			websiteWidget: {
				slug: "switchbord-support",
				allowedOrigins: ["https://switchbord.ai"],
				isEnabled: true,
				forms: { prechat: { enabled: false } },
			},
		});

		expect(db.channels).toHaveLength(1);
		expect(db.channels[0]).toMatchObject({
			provider: "website_widget",
			display_name: "Website chat",
			phone_number_id: null,
			phone_number_e164: null,
			waba_id: null,
			provider_account_id: null,
		});
		expect(db.website_widget_channels).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				channel_id: db.channels[0]?.id,
				provider: "website_widget",
				slug: "switchbord-support",
				is_enabled: true,
				allowed_origins: ["https://switchbord.ai"],
				theme: { accent: "#111827" },
				settings: { welcomeMessage: "How can we help?" },
				forms: { prechat: { enabled: false } },
			}),
		]);
		expect(db.whatsapp_provider_accounts).toHaveLength(0);
		expect(db.phone_number_routing).toHaveLength(0);
	});

	it("lists, reads, updates, and disables widget channels with workspace scope", async () => {
		const db = createDb();
		const admin = asAdmin(db);

		const created = await createWebsiteWidgetChannel(admin, {
			workspaceId: "ws-1",
			displayName: "Website chat",
			slug: "switchbord-support",
			allowedOrigins: ["https://switchbord.ai"],
		});
		const channelId = created.id;

		await expect(
			listWebsiteWidgetChannels(admin, "ws-1"),
		).resolves.toMatchObject([
			{
				id: channelId,
				provider: "website_widget",
				displayName: "Website chat",
				websiteWidget: { slug: "switchbord-support" },
			},
		]);
		await expect(
			getWebsiteWidgetChannelBySlug(admin, "switchbord-support"),
		).resolves.toMatchObject({
			id: channelId,
			provider: "website_widget",
			websiteWidget: { slug: "switchbord-support" },
		});

		await expect(
			updateWebsiteWidgetChannel(admin, {
				workspaceId: "ws-1",
				channelId,
				displayName: "Support widget",
				slug: "support-widget",
				allowedOrigins: ["https://switchbord.ai", "https://app.switchbord.ai"],
				theme: { accent: "#ec4899" },
				settings: { welcomeMessage: "Need help?" },
				forms: { prechat: { enabled: true } },
			}),
		).resolves.toMatchObject({
			displayName: "Support widget",
			websiteWidget: {
				slug: "support-widget",
				allowedOrigins: ["https://switchbord.ai", "https://app.switchbord.ai"],
				theme: { accent: "#ec4899" },
				settings: { welcomeMessage: "Need help?" },
				forms: { prechat: { enabled: true } },
			},
		});

		await expect(
			setWebsiteWidgetChannelEnabled(admin, {
				workspaceId: "ws-1",
				channelId,
				isEnabled: false,
			}),
		).resolves.toMatchObject({
			websiteWidget: { isEnabled: false },
		});
		expect(db.channels[0]).toMatchObject({ display_name: "Support widget" });
		expect(db.website_widget_channels[0]).toMatchObject({
			slug: "support-widget",
			is_enabled: false,
		});
	});

	it("does not resolve widget slugs from another workspace", async () => {
		const db = createDb({
			channels: [
				createChannel({
					id: "foreign-widget",
					workspace_id: "ws-2",
					provider: "website_widget",
					phone_number_id: null,
					phone_number_e164: null,
					waba_id: null,
				}),
			],
			website_widget_channels: [
				{
					id: "widget-foreign",
					workspace_id: "ws-1",
					channel_id: "foreign-widget",
					provider: "website_widget",
					slug: "bad-cross-tenant",
					is_enabled: true,
					allowed_origins: [],
					theme: {},
					settings: {},
					forms: {},
				},
			],
		});

		await expect(
			getWebsiteWidgetChannelBySlug(asAdmin(db), "bad-cross-tenant"),
		).rejects.toThrow(WORKSPACE_CHANNEL_NOT_FOUND_ERROR);
	});
});

describe("workspace channel provider account foundation", () => {
	it("links channels from the same WABA to one provider account", async () => {
		const db = createDb();
		const admin = createFakeAdmin(db) as never;

		await expect(
			createWorkspaceChannel(admin, {
				workspaceId: "ws-1",
				displayName: "Sales phone",
				phoneNumberId: "111",
				phoneNumberE164: "+111",
				wabaId: "waba-shared",
			}),
		).resolves.toMatchObject({
			providerAccountId: "whatsapp_provider_accounts-1",
		});
		await expect(
			createWorkspaceChannel(admin, {
				workspaceId: "ws-1",
				displayName: "Support phone",
				phoneNumberId: "222",
				phoneNumberE164: "+222",
				wabaId: "waba-shared",
			}),
		).resolves.toMatchObject({
			providerAccountId: "whatsapp_provider_accounts-1",
		});

		expect(db.whatsapp_provider_accounts).toHaveLength(1);
		expect(db.whatsapp_provider_accounts[0]).toMatchObject({
			workspace_id: "ws-1",
			provider: "meta_whatsapp_cloud",
			waba_id: "waba-shared",
			credential_secret_kind: "meta-access-token",
			is_default: true,
			is_active: true,
		});
		expect(db.channels).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					phone_number_id: "111",
					provider_account_id: "whatsapp_provider_accounts-1",
				}),
				expect.objectContaining({
					phone_number_id: "222",
					provider_account_id: "whatsapp_provider_accounts-1",
				}),
			]),
		);
	});

	it("links a changed WABA to a distinct provider account", async () => {
		const db = createDb({
			channels: [
				createChannel({
					id: "ch-1",
					phone_number_id: "111",
					waba_id: "waba-a",
					provider_account_id: "provider-account-a",
				}),
			],
			whatsapp_provider_accounts: [
				{
					id: "provider-account-a",
					workspace_id: "ws-1",
					provider: "meta_whatsapp_cloud",
					waba_id: "waba-a",
					display_name: "Existing WABA",
					credential_secret_kind: "meta-access-token",
					is_default: true,
					is_active: true,
					metadata: {},
					created_at: "2026-01-01T00:00:00.000Z",
					updated_at: "2026-01-01T00:00:00.000Z",
				},
			],
		});

		await expect(
			updateWorkspaceChannel(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
				channelId: "ch-1",
				wabaId: "waba-b",
			}),
		).resolves.toMatchObject({
			id: "ch-1",
			providerAccountId: "whatsapp_provider_accounts-2",
			wabaId: "waba-b",
		});

		expect(db.whatsapp_provider_accounts).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					id: "provider-account-a",
					waba_id: "waba-a",
					is_default: true,
				}),
				expect.objectContaining({
					id: "whatsapp_provider_accounts-2",
					waba_id: "waba-b",
					is_default: false,
				}),
			]),
		);
		expect(db.channels[0]).toMatchObject({
			provider_account_id: "whatsapp_provider_accounts-2",
		});
	});
});

describe("workspace channel routing sync", () => {
	it("deactivates old numeric routing on phone number update and deactivation", async () => {
		const db = createDb({
			channels: [createChannel({ id: "ch-1", phone_number_id: "111" })],
			phone_number_routing: [
				{
					id: "route-1",
					phone_number_id: "111",
					workspace_id: "ws-1",
					channel_id: "ch-1",
					is_active: true,
					waba_id: "waba-1",
					display_phone_number: "+111",
				},
				{
					id: "route-2",
					phone_number_id: "222",
					workspace_id: "ws-1",
					channel_id: "ch-1",
					is_active: false,
					waba_id: "waba-1",
					display_phone_number: "+222-old",
				},
			],
		});
		const admin = createFakeAdmin(db) as never;

		await expect(
			updateWorkspaceChannel(admin, {
				workspaceId: "ws-1",
				channelId: "ch-1",
				displayName: "Updated channel",
				phoneNumberId: "222",
				phoneNumberE164: "+222",
				wabaId: "waba-2",
				isActive: true,
			}),
		).resolves.toMatchObject({ id: "ch-1", phoneNumberId: "222" });

		expect(db.phone_number_routing).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					phone_number_id: "111",
					channel_id: "ch-1",
					workspace_id: "ws-1",
					is_active: false,
				}),
				expect.objectContaining({
					phone_number_id: "222",
					channel_id: "ch-1",
					workspace_id: "ws-1",
					is_active: true,
				}),
			]),
		);

		await expect(
			deactivateWorkspaceChannel(admin, {
				workspaceId: "ws-1",
				channelId: "ch-1",
			}),
		).resolves.toMatchObject({ id: "ch-1", isActive: false });

		expect(db.phone_number_routing).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					phone_number_id: "222",
					channel_id: "ch-1",
					workspace_id: "ws-1",
					is_active: false,
				}),
			]),
		);
	});

	it("syncs routing when inbound webhook discovery ensures a numeric signal channel", async () => {
		const db = createDb();

		await expect(
			ensureChannelForSignal(createFakeAdmin(db) as never, "ws-1", {
				phoneNumberId: "444",
				displayPhoneNumber: "+444",
				wabaId: "waba-4",
			}),
		).resolves.toBe("channels-1");

		expect(db.phone_number_routing).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					phone_number_id: "444",
					workspace_id: "ws-1",
					channel_id: "channels-1",
					waba_id: "waba-4",
					is_active: true,
				}),
			]),
		);
	});

	it("rejects an active routing claim owned by another workspace", async () => {
		const db = createDb({
			channels: [createChannel({ id: "ch-1", phone_number_id: "111" })],
			phone_number_routing: [
				{
					id: "route-foreign",
					phone_number_id: "333",
					workspace_id: "ws-2",
					channel_id: "foreign-channel",
					is_active: true,
				},
			],
		});

		await expect(
			updateWorkspaceChannel(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
				channelId: "ch-1",
				phoneNumberId: "333",
			}),
		).rejects.toThrow(WORKSPACE_CHANNEL_ROUTING_CONFLICT_ERROR);
	});
});
