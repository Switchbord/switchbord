import { describe, expect, it } from "vitest";
import {
	getUserSettingsProfileFromSupabase,
	normalizeUserSettingsPreferences,
	updateUserSettingsProfileInSupabase,
} from "./user-settings";

type Row = Record<string, unknown>;

type FakeError = {
	readonly code: string;
	readonly message: string;
};

type FakeDb = {
	workspace_members: Row[];
};

const createMissingColumnError = (column: string): FakeError => ({
	code: "PGRST204",
	message: `Could not find the '${column}' column of 'workspace_members' in the schema cache`,
});

const parseSelectColumns = (clause: string) =>
	clause
		.split(",")
		.map((column) => column.trim())
		.filter(Boolean);

const createFakeAdmin = (
	db: FakeDb,
	schema: { readonly workspace_members: readonly string[] },
) => {
	const tableSchemas = {
		workspace_members: new Set(schema.workspace_members),
	};

	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private pendingUpdate: Row | null = null;
		private selectedColumns: readonly string[] | null = null;
		private schemaError: FakeError | null = null;

		constructor(private readonly table: keyof FakeDb) {}

		select(clause = "*") {
			if (clause !== "*") {
				const columns = parseSelectColumns(clause);
				this.selectedColumns = columns;
				this.recordMissingColumns(columns);
			}
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		update(patch: Row) {
			this.pendingUpdate = patch;
			this.recordMissingColumns(Object.keys(patch));
			return this;
		}

		single() {
			if (this.schemaError) {
				return Promise.resolve({ data: null, error: this.schemaError });
			}
			const rows = this.applyUpdateIfNeeded();
			return Promise.resolve({ data: rows[0] ?? null, error: null });
		}

		private recordMissingColumns(columns: readonly string[]) {
			if (this.schemaError) return;
			const schemaColumns = tableSchemas[this.table];
			const missingColumn = columns.find(
				(column) => column !== "*" && !schemaColumns.has(column),
			);
			if (missingColumn) {
				this.schemaError = createMissingColumnError(missingColumn);
			}
		}

		private applyUpdateIfNeeded() {
			const rows = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			if (this.pendingUpdate) {
				for (const row of rows) {
					Object.assign(row, this.pendingUpdate);
				}
				this.pendingUpdate = null;
			}
			if (!this.selectedColumns) return rows;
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

const baseSchema = ["workspace_id", "user_id", "role", "created_at"] as const;

const fullSchema = [
	...baseSchema,
	"first_name",
	"last_name",
	"avatar_url",
	"locale",
	"preferences",
] as const;

describe("user settings adapter", () => {
	it("normalizes persisted inbox label filters", () => {
		expect(
			normalizeUserSettingsPreferences({
				inbox: {
					assignedToMe: true,
					assigneeIds: [" operator-1 ", null, ""],
					campaignIds: ["campaign-1"],
					labelIds: [" label-urgent ", 42, "label-follow-up"],
					showArchived: true,
				},
			}).inbox,
		).toEqual({
			assignedToMe: true,
			assigneeIds: ["operator-1"],
			campaignIds: ["campaign-1"],
			labelIds: ["label-urgent", "label-follow-up"],
			groupsOnly: false,
			showArchived: true,
		});
	});

	it("falls back to a scoped membership row and profile defaults when optional columns are missing", async () => {
		const db: FakeDb = {
			workspace_members: [
				{
					workspace_id: "ws-1",
					user_id: "user-1",
					role: "owner",
					created_at: "2026-04-29T10:00:00.000Z",
				},
				{
					workspace_id: "ws-2",
					user_id: "user-1",
					role: "admin",
					created_at: "2026-04-29T10:00:00.000Z",
				},
			],
		};

		await expect(
			getUserSettingsProfileFromSupabase(
				createFakeAdmin(db, { workspace_members: baseSchema }) as never,
				{
					workspaceId: "ws-1",
					userId: "user-1",
					email: "owner@example.com",
				},
			),
		).resolves.toEqual({
			userId: "user-1",
			email: "owner@example.com",
			firstName: "",
			lastName: "",
			displayName: "owner@example.com",
			avatarUrl: null,
			locale: "en",
			preferences: {
				inbox: {
					assignedToMe: false,
					assigneeIds: [],
					campaignIds: [],
					labelIds: [],
					groupsOnly: false,
					showArchived: false,
				},
				notifications: {
					popupEnabled: true,
					soundEnabled: true,
					soundVariant: "ding",
					visualEnabled: true,
				},
			},
		});
	});

	it("does not throw or write profile fields when optional columns are missing", async () => {
		const member = {
			workspace_id: "ws-1",
			user_id: "user-1",
			role: "owner",
			created_at: "2026-04-29T10:00:00.000Z",
		};
		const db: FakeDb = { workspace_members: [member] };

		await expect(
			updateUserSettingsProfileInSupabase(
				createFakeAdmin(db, { workspace_members: baseSchema }) as never,
				{
					workspaceId: "ws-1",
					userId: "user-1",
					email: "owner@example.com",
					firstName: "Ada",
					lastName: "Lovelace",
					avatarUrl: "https://example.com/avatar.png",
					locale: "it",
					preferences: normalizeUserSettingsPreferences({
						inbox: { assignedToMe: true, showArchived: true },
					}),
				},
			),
		).resolves.toMatchObject({
			userId: "user-1",
			email: "owner@example.com",
			firstName: "",
			lastName: "",
			displayName: "owner@example.com",
			avatarUrl: null,
			locale: "en",
			preferences: {
				inbox: {
					assignedToMe: false,
					campaignIds: [],
					labelIds: [],
					groupsOnly: false,
					showArchived: false,
				},
			},
		});
		expect(member).not.toHaveProperty("first_name");
		expect(member).not.toHaveProperty("preferences");
	});

	it("preserves inbox preferences when preference storage exists but profile columns are missing", async () => {
		const db: FakeDb = {
			workspace_members: [
				{
					workspace_id: "ws-1",
					user_id: "user-1",
					role: "owner",
					created_at: "2026-04-29T10:00:00.000Z",
					preferences: {
						inbox: {
							assignedToMe: true,
							campaignIds: ["campaign-1"],
							labelIds: ["label-urgent"],
							showArchived: true,
						},
					},
				},
			],
		};
		const preferencesOnlySchema = [...baseSchema, "preferences"] as const;

		await expect(
			getUserSettingsProfileFromSupabase(
				createFakeAdmin(db, {
					workspace_members: preferencesOnlySchema,
				}) as never,
				{
					workspaceId: "ws-1",
					userId: "user-1",
					email: "owner@example.com",
				},
			),
		).resolves.toMatchObject({
			firstName: "",
			lastName: "",
			locale: "en",
			preferences: {
				inbox: {
					assignedToMe: true,
					campaignIds: ["campaign-1"],
					labelIds: ["label-urgent"],
					groupsOnly: false,
					showArchived: true,
				},
			},
		});

		await expect(
			updateUserSettingsProfileInSupabase(
				createFakeAdmin(db, {
					workspace_members: preferencesOnlySchema,
				}) as never,
				{
					workspaceId: "ws-1",
					userId: "user-1",
					email: "owner@example.com",
					firstName: "Ada",
					lastName: "Lovelace",
					avatarUrl: null,
					locale: "it",
					preferences: normalizeUserSettingsPreferences({
						inbox: {
							assignedToMe: false,
							campaignIds: ["campaign-2"],
							labelIds: ["label-follow-up"],
						},
					}),
				},
			),
		).resolves.toMatchObject({
			firstName: "",
			lastName: "",
			locale: "en",
			preferences: {
				inbox: {
					assignedToMe: false,
					campaignIds: ["campaign-2"],
					labelIds: ["label-follow-up"],
					groupsOnly: false,
					showArchived: false,
				},
			},
		});
		expect(db.workspace_members[0]?.preferences).toEqual({
			inbox: {
				assignedToMe: false,
				assigneeIds: [],
				campaignIds: ["campaign-2"],
				labelIds: ["label-follow-up"],
				groupsOnly: false,
				showArchived: false,
			},
			notifications: {
				popupEnabled: true,
				soundEnabled: true,
				soundVariant: "ding",
				visualEnabled: true,
			},
		});
	});

	it("keeps using stored profile values when the optional schema is present", async () => {
		const db: FakeDb = {
			workspace_members: [
				{
					workspace_id: "ws-1",
					user_id: "user-1",
					role: "owner",
					created_at: "2026-04-29T10:00:00.000Z",
					first_name: "Ada",
					last_name: "Lovelace",
					avatar_url: "https://example.com/avatar.png",
					locale: "it",
					preferences: {
						inbox: { assignedToMe: true, showArchived: true },
					},
				},
			],
		};

		await expect(
			getUserSettingsProfileFromSupabase(
				createFakeAdmin(db, { workspace_members: fullSchema }) as never,
				{
					workspaceId: "ws-1",
					userId: "user-1",
					email: "owner@example.com",
				},
			),
		).resolves.toMatchObject({
			firstName: "Ada",
			lastName: "Lovelace",
			displayName: "Ada Lovelace",
			avatarUrl: "https://example.com/avatar.png",
			locale: "it",
			preferences: {
				inbox: {
					assignedToMe: true,
					campaignIds: [],
					labelIds: [],
					groupsOnly: false,
					showArchived: true,
				},
			},
		});
	});
});
