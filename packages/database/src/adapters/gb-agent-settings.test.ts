import { describe, expect, it } from "vitest";
import {
	getDefaultGbAgentWorkspaceSettings,
	getGbAgentAccessDecisionFromSupabase,
	getGbAgentWorkspaceSettingsFromSupabase,
	normalizeGbAgentMode,
	updateGbAgentWorkspaceSettingsInSupabase,
} from "./gb-agent-settings";

type Row = Record<string, unknown>;

type FakeDb = {
	gb_agent_user_access: Row[];
	gb_agent_workspace_settings: Row[];
	workspace_members: Row[];
};

const createDb = (overrides: Partial<FakeDb> = {}): FakeDb => ({
	gb_agent_user_access: [],
	gb_agent_workspace_settings: [],
	workspace_members: [],
	...overrides,
});

const parseColumns = (clause: string) =>
	clause
		.split(",")
		.map((column) => column.trim())
		.filter(Boolean);

const createFakeAdmin = (db: FakeDb) => {
	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private selectedColumns: readonly string[] | null = null;
		private pendingDelete = false;
		private pendingInsert: Row | Row[] | null = null;
		private pendingUpsert: Row | null = null;
		private ordering: { column: string; ascending: boolean } | null = null;

		constructor(private readonly table: keyof FakeDb) {}

		select(clause = "*") {
			if (clause !== "*") this.selectedColumns = parseColumns(clause);
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		in(column: string, values: readonly unknown[]) {
			const set = new Set(values);
			this.filters.push((row) => set.has(row[column]));
			return this;
		}

		order(column: string, options?: { ascending?: boolean }) {
			this.ordering = { column, ascending: options?.ascending !== false };
			return this;
		}

		delete() {
			this.pendingDelete = true;
			return this;
		}

		insert(rows: Row | Row[]) {
			this.pendingInsert = rows;
			return this;
		}

		upsert(row: Row) {
			this.pendingUpsert = row;
			return this;
		}

		maybeSingle() {
			const rows = this.execute();
			return Promise.resolve({ data: rows[0] ?? null, error: null });
		}

		single() {
			const rows = this.execute();
			return Promise.resolve({ data: rows[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builder intentionally supports awaitable chains.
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
		): Promise<TResult1 | TResult2> {
			return Promise.resolve({ data: this.execute(), error: null }).then(
				onfulfilled,
				onrejected,
			);
		}

		private execute(): Row[] {
			if (this.pendingUpsert) {
				const existing = db[this.table].find(
					(row) => row.workspace_id === this.pendingUpsert?.workspace_id,
				);
				const row = existing ?? {};
				Object.assign(row, this.pendingUpsert);
				if (!existing) db[this.table].push(row);
				this.pendingUpsert = null;
				return this.project([row]);
			}

			if (this.pendingInsert) {
				const rows = Array.isArray(this.pendingInsert)
					? this.pendingInsert
					: [this.pendingInsert];
				const inserted = rows.map((row) => ({
					created_at: "2026-05-19T00:00:00.000Z",
					...row,
				}));
				db[this.table].push(...inserted);
				this.pendingInsert = null;
				return this.project(inserted);
			}

			const matching = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);

			if (this.pendingDelete) {
				db[this.table] = db[this.table].filter(
					(row) => !matching.includes(row),
				);
				this.pendingDelete = false;
				return this.project(matching);
			}

			const rows = [...matching];
			if (this.ordering) {
				rows.sort((left, right) => {
					const a = String(left[this.ordering?.column ?? ""] ?? "");
					const b = String(right[this.ordering?.column ?? ""] ?? "");
					return this.ordering?.ascending
						? a.localeCompare(b)
						: b.localeCompare(a);
				});
			}
			return this.project(rows);
		}

		private project(rows: readonly Row[]) {
			if (!this.selectedColumns) return rows.map((row) => ({ ...row }));
			return rows.map((row) =>
				Object.fromEntries(
					this.selectedColumns?.map((column) => [column, row[column]]) ?? [],
				),
			);
		}
	}

	return {
		from(table: keyof FakeDb) {
			return new Query(table);
		},
	};
};

describe("gb-agent settings adapter", () => {
	it("returns defaults when no settings row exists", async () => {
		const db = createDb();

		await expect(
			getGbAgentWorkspaceSettingsFromSupabase(
				createFakeAdmin(db) as never,
				"ws-1",
			),
		).resolves.toEqual(getDefaultGbAgentWorkspaceSettings("ws-1"));
	});

	it("reads settings and sorted allowed user ids from scoped rows", async () => {
		const db = createDb({
			gb_agent_workspace_settings: [
				{
					workspace_id: "ws-1",
					enabled: true,
					mode_draft_reply_enabled: false,
					mode_draft_with_me_enabled: true,
					mode_human_review_preview_enabled: true,
					access_mode: "allowlist",
				},
			],
			gb_agent_user_access: [
				{ workspace_id: "ws-1", user_id: "user-b" },
				{ workspace_id: "ws-2", user_id: "user-c" },
				{ workspace_id: "ws-1", user_id: "user-a" },
			],
		});

		await expect(
			getGbAgentWorkspaceSettingsFromSupabase(
				createFakeAdmin(db) as never,
				"ws-1",
			),
		).resolves.toMatchObject({
			workspaceId: "ws-1",
			enabled: true,
			draftReplyEnabled: false,
			draftWithMeEnabled: true,
			humanReviewPreviewEnabled: true,
			accessMode: "allowlist",
			allowedUserIds: ["user-a", "user-b"],
		});
	});

	it("clamps proactive auto-send max depth to the 1..25 range", async () => {
		// The dropdown offers 1,2,3,4,5,10,25; the adapter must accept the top of
		// that range and clamp any stored value above it (fail-closed).
		const dbAt25 = createDb({
			gb_agent_workspace_settings: [
				{
					workspace_id: "ws-1",
					enabled: true,
					proactive_draft_auto_send_first: true,
					proactive_draft_auto_send_max_depth: 25,
				},
			],
		});
		await expect(
			getGbAgentWorkspaceSettingsFromSupabase(
				createFakeAdmin(dbAt25) as never,
				"ws-1",
			),
		).resolves.toMatchObject({ proactiveDraftAutoSendMaxDepth: 25 });

		const dbOverMax = createDb({
			gb_agent_workspace_settings: [
				{
					workspace_id: "ws-1",
					enabled: true,
					proactive_draft_auto_send_first: true,
					proactive_draft_auto_send_max_depth: 999,
				},
			],
		});
		await expect(
			getGbAgentWorkspaceSettingsFromSupabase(
				createFakeAdmin(dbOverMax) as never,
				"ws-1",
			),
		).resolves.toMatchObject({ proactiveDraftAutoSendMaxDepth: 25 });
	});

	it("upserts settings and replaces allowlist rows for allowlist mode", async () => {
		const db = createDb({
			gb_agent_workspace_settings: [
				{
					workspace_id: "ws-1",
					enabled: false,
					mode_draft_reply_enabled: true,
					mode_draft_with_me_enabled: false,
					mode_human_review_preview_enabled: false,
					access_mode: "all_members",
				},
			],
			gb_agent_user_access: [
				{ workspace_id: "ws-1", user_id: "user-old" },
				{ workspace_id: "ws-2", user_id: "user-other" },
			],
			workspace_members: [
				{ workspace_id: "ws-1", user_id: "user-a" },
				{ workspace_id: "ws-1", user_id: "user-b" },
				{ workspace_id: "ws-1", user_id: "updater-1" },
			],
		});

		const result = await updateGbAgentWorkspaceSettingsInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				enabled: true,
				draftWithMeEnabled: true,
				accessMode: "allowlist",
				allowedUserIds: ["user-b", "user-a", "user-a"],
				updatedBy: "updater-1",
			},
		);

		expect(result).toMatchObject({
			workspaceId: "ws-1",
			enabled: true,
			draftReplyEnabled: true,
			draftWithMeEnabled: true,
			humanReviewPreviewEnabled: false,
			accessMode: "allowlist",
			allowedUserIds: ["user-a", "user-b"],
		});
		expect(db.gb_agent_workspace_settings[0]).toMatchObject({
			workspace_id: "ws-1",
			enabled: true,
			mode_draft_with_me_enabled: true,
			access_mode: "allowlist",
			updated_by: "updater-1",
		});
		expect(db.gb_agent_user_access).toEqual([
			{ workspace_id: "ws-2", user_id: "user-other" },
			expect.objectContaining({
				workspace_id: "ws-1",
				user_id: "user-a",
				created_by: "updater-1",
			}),
			expect.objectContaining({
				workspace_id: "ws-1",
				user_id: "user-b",
				created_by: "updater-1",
			}),
		]);
	});

	it("clears allowlist rows for all_members mode", async () => {
		const db = createDb({
			gb_agent_user_access: [
				{ workspace_id: "ws-1", user_id: "user-a" },
				{ workspace_id: "ws-1", user_id: "user-b" },
				{ workspace_id: "ws-2", user_id: "user-c" },
			],
			workspace_members: [{ workspace_id: "ws-1", user_id: "user-a" }],
		});

		const result = await updateGbAgentWorkspaceSettingsInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				enabled: true,
				accessMode: "all_members",
				allowedUserIds: ["user-a"],
			},
		);

		expect(result.accessMode).toBe("all_members");
		expect(result.allowedUserIds).toEqual([]);
		expect(db.gb_agent_user_access).toEqual([
			{ workspace_id: "ws-2", user_id: "user-c" },
		]);
	});

	it("rejects allowed user ids that are not current workspace members", async () => {
		const db = createDb({
			workspace_members: [
				{ workspace_id: "ws-1", user_id: "user-a" },
				{ workspace_id: "ws-2", user_id: "user-b" },
			],
		});

		await expect(
			updateGbAgentWorkspaceSettingsInSupabase(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
				accessMode: "allowlist",
				allowedUserIds: ["user-a", "user-b", "user-c"],
			}),
		).rejects.toThrow(/not workspace members: user-b, user-c/);
		expect(db.gb_agent_workspace_settings).toEqual([]);
		expect(db.gb_agent_user_access).toEqual([]);
	});

	it("denies access when the workspace integration is disabled", async () => {
		const db = createDb({
			gb_agent_workspace_settings: [
				{
					workspace_id: "ws-1",
					enabled: false,
					mode_draft_reply_enabled: true,
					mode_draft_with_me_enabled: true,
					mode_human_review_preview_enabled: true,
					access_mode: "all_members",
				},
			],
			workspace_members: [{ workspace_id: "ws-1", user_id: "user-a" }],
		});

		await expect(
			getGbAgentAccessDecisionFromSupabase(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
				userId: "user-a",
				mode: "draft_reply",
			}),
		).resolves.toMatchObject({ allowed: false, reason: "workspace_disabled" });
	});

	it("denies access when each mode is disabled", async () => {
		const db = createDb({
			gb_agent_workspace_settings: [
				{
					workspace_id: "ws-1",
					enabled: true,
					mode_draft_reply_enabled: false,
					mode_draft_with_me_enabled: false,
					mode_human_review_preview_enabled: false,
					access_mode: "all_members",
				},
			],
			workspace_members: [{ workspace_id: "ws-1", user_id: "user-a" }],
		});

		for (const mode of [
			"draft_reply",
			"draft_with_me",
			"human_review_preview",
		] as const) {
			await expect(
				getGbAgentAccessDecisionFromSupabase(createFakeAdmin(db) as never, {
					workspaceId: "ws-1",
					userId: "user-a",
					mode,
				}),
			).resolves.toMatchObject({
				allowed: false,
				reason: "mode_disabled",
				mode,
			});
		}
	});

	it("allows all_members access for an active member when enabled and mode enabled", async () => {
		const db = createDb({
			gb_agent_workspace_settings: [
				{
					workspace_id: "ws-1",
					enabled: true,
					mode_draft_reply_enabled: true,
					mode_draft_with_me_enabled: false,
					mode_human_review_preview_enabled: false,
					access_mode: "all_members",
				},
			],
			workspace_members: [{ workspace_id: "ws-1", user_id: "user-a" }],
		});

		await expect(
			getGbAgentAccessDecisionFromSupabase(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
				userId: "user-a",
				mode: "draft_reply",
			}),
		).resolves.toMatchObject({ allowed: true, reason: null });
	});

	it("allows an allowlisted user and denies a non-allowlisted member", async () => {
		const db = createDb({
			gb_agent_workspace_settings: [
				{
					workspace_id: "ws-1",
					enabled: true,
					mode_draft_reply_enabled: true,
					mode_draft_with_me_enabled: false,
					mode_human_review_preview_enabled: false,
					access_mode: "allowlist",
				},
			],
			gb_agent_user_access: [{ workspace_id: "ws-1", user_id: "user-a" }],
			workspace_members: [
				{ workspace_id: "ws-1", user_id: "user-a" },
				{ workspace_id: "ws-1", user_id: "user-b" },
			],
		});

		await expect(
			getGbAgentAccessDecisionFromSupabase(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
				userId: "user-a",
				mode: "draft_reply",
			}),
		).resolves.toMatchObject({ allowed: true, reason: null });
		await expect(
			getGbAgentAccessDecisionFromSupabase(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
				userId: "user-b",
				mode: "draft_reply",
			}),
		).resolves.toMatchObject({ allowed: false, reason: "not_allowlisted" });
	});

	it("normalizes invalid modes to null and denies invalid mode decisions", async () => {
		const db = createDb();

		expect(normalizeGbAgentMode("not-a-mode")).toBeNull();
		expect(normalizeGbAgentMode("draft_reply")).toBe("draft_reply");
		await expect(
			getGbAgentAccessDecisionFromSupabase(createFakeAdmin(db) as never, {
				workspaceId: "ws-1",
				userId: "user-a",
				mode: "not-a-mode",
			}),
		).resolves.toMatchObject({
			allowed: false,
			mode: null,
			reason: "invalid_mode",
		});
	});

	it("never lets rows from another workspace satisfy membership or allowlist checks", async () => {
		const settings = {
			workspace_id: "ws-1",
			enabled: true,
			mode_draft_reply_enabled: true,
			mode_draft_with_me_enabled: false,
			mode_human_review_preview_enabled: false,
			access_mode: "allowlist",
		};

		await expect(
			getGbAgentAccessDecisionFromSupabase(
				createFakeAdmin(
					createDb({
						gb_agent_workspace_settings: [settings],
						gb_agent_user_access: [{ workspace_id: "ws-1", user_id: "user-a" }],
						workspace_members: [{ workspace_id: "ws-2", user_id: "user-a" }],
					}),
				) as never,
				{
					workspaceId: "ws-1",
					userId: "user-a",
					mode: "draft_reply",
				},
			),
		).resolves.toMatchObject({
			allowed: false,
			reason: "not_workspace_member",
		});

		await expect(
			getGbAgentAccessDecisionFromSupabase(
				createFakeAdmin(
					createDb({
						gb_agent_workspace_settings: [settings],
						gb_agent_user_access: [{ workspace_id: "ws-2", user_id: "user-a" }],
						workspace_members: [{ workspace_id: "ws-1", user_id: "user-a" }],
					}),
				) as never,
				{
					workspaceId: "ws-1",
					userId: "user-a",
					mode: "draft_reply",
				},
			),
		).resolves.toMatchObject({ allowed: false, reason: "not_allowlisted" });
	});
});

describe("gb-agent settings deploy-before-migrate resilience", () => {
	// Simulates prod where a recent additive column
	// (proactive_draft_suppress_after_human_reply_minutes) has NOT been migrated
	// yet: PostgREST errors on the full SELECT but succeeds on the core columns.
	// Regression guard for the autosend outage: a missing additive column must
	// NOT throw out of getGbAgentWorkspaceSettingsFromSupabase (which every
	// proactive-draft worker job calls first), or draft generation + autosend
	// stop for every workspace.
	const RECENT_COLUMN = "proactive_draft_suppress_after_human_reply_minutes";

	const createMissingColumnAdmin = (coreRow: Row | null) => {
		const makeQuery = (table: string) => {
			let selectedRecentColumn = false;
			const query = {
				select(clause = "*") {
					selectedRecentColumn = clause.includes(RECENT_COLUMN);
					return query;
				},
				eq() {
					return query;
				},
				order() {
					return query;
				},
				maybeSingle() {
					if (table === "gb_agent_workspace_settings" && selectedRecentColumn) {
						return Promise.resolve({
							data: null,
							error: {
								code: "42703",
								message: `column gb_agent_workspace_settings.${RECENT_COLUMN} does not exist`,
							},
						});
					}
					return Promise.resolve({ data: coreRow, error: null });
				},
				// awaitable for selectAllowedUserIds (.order() then await)
				// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builder intentionally supports awaitable chains.
				then(onfulfilled?: (value: { data: Row[]; error: null }) => unknown) {
					return Promise.resolve({ data: [], error: null }).then(onfulfilled);
				},
			};
			return query;
		};
		return { from: (table: string) => makeQuery(table) };
	};

	it("falls back to core columns when a recent additive column is missing", async () => {
		const coreRow: Row = {
			workspace_id: "ws-1",
			enabled: true,
			mode_draft_reply_enabled: true,
			mode_draft_with_me_enabled: false,
			mode_human_review_preview_enabled: false,
			access_mode: "all_members",
			proactive_draft_enabled: true,
			proactive_draft_auto_send_first: true,
			proactive_draft_auto_send_max_depth: 2,
			// NOTE: the recent columns are intentionally absent, mirroring a row
			// returned by the core-column SELECT on an un-migrated prod DB.
		};

		const settings = await getGbAgentWorkspaceSettingsFromSupabase(
			createMissingColumnAdmin(coreRow) as never,
			"ws-1",
		);

		// The whole point: it did NOT throw, and autosend-relevant settings are
		// preserved from the core columns...
		expect(settings.enabled).toBe(true);
		expect(settings.proactiveDraftEnabled).toBe(true);
		expect(settings.proactiveDraftAutoSendFirst).toBe(true);
		expect(settings.proactiveDraftAutoSendMaxDepth).toBe(2);
		expect(settings.proactiveDraftAutoSendAllInbound).toBe(false);
		// ...while the missing recent column degrades to its normalizer default,
		// not a crash.
		expect(settings.proactiveDraftSuppressAfterHumanReplyMinutes).toBe(
			getDefaultGbAgentWorkspaceSettings("ws-1")
				.proactiveDraftSuppressAfterHumanReplyMinutes,
		);
	});
});
