import { describe, expect, it } from "vitest";
import { updateCampaignSettingsInSupabase } from "./campaigns";

type Row = Record<string, unknown>;

type FakeDb = {
	campaigns: Row[];
};

const createFakeAdmin = (db: FakeDb) => {
	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private pendingUpdate: Row | null = null;
		private updatedRows: Row[] | null = null;

		constructor(private readonly table: keyof FakeDb) {}

		select(_clause = "*") {
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		update(patch: Row) {
			this.pendingUpdate = patch;
			return this;
		}

		maybeSingle() {
			this.applyUpdate();
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		single() {
			this.applyUpdate();
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		private rows() {
			return (
				this.updatedRows ??
				db[this.table].filter((row) =>
					this.filters.every((filter) => filter(row)),
				)
			);
		}

		private applyUpdate() {
			if (!this.pendingUpdate) return;
			const rowsToUpdate = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			for (const row of rowsToUpdate) {
				Object.assign(row, this.pendingUpdate);
			}
			this.updatedRows = rowsToUpdate;
			this.pendingUpdate = null;
		}
	}

	return {
		from(table: keyof FakeDb) {
			if (!(table in db))
				throw new Error(`missing fake table: ${String(table)}`);
			return new Query(table);
		},
	};
};

describe("updateCampaignSettingsInSupabase", () => {
	it("merges responder automation into campaign metadata without clobbering existing metadata", async () => {
		const db: FakeDb = {
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: "ws-1",
					name: "Summer",
					audience: "all",
					status: "draft",
					updated_at: "2026-01-03T11:23:00Z",
					send_start_at: null,
					auto_archive_after_hours: 48,
					metadata: {
						launchSafety: { requireDryRun: true },
						materialization: { materializedCount: 5 },
					},
				},
			],
		};

		await updateCampaignSettingsInSupabase(createFakeAdmin(db) as never, {
			workspaceId: "ws-1",
			campaignId: "campaign-1",
			responderAutomation: {
				enabled: true,
				agentId: "agent-1",
				agentVersion: "futura-pilot:v1",
				modelProvider: "anthropic",
				modelId: "claude-3-5-haiku-20241022",
				runtimeKind: "external_switchbot",
				endpointUrl: "https://switchbot.example.com",
				mode: "campaign_replies",
				draftOnly: true,
			},
		});

		expect(db.campaigns[0]?.metadata).toMatchObject({
			launchSafety: { requireDryRun: true },
			materialization: { materializedCount: 5 },
			responderAutomation: {
				enabled: true,
				agentId: "agent-1",
				runtimeKind: "external_switchbot",
				draftOnly: true,
			},
		});
		expect(db.campaigns[0]?.auto_archive_after_hours).toBe(48);
	});
	it("merges button reply automation into campaign metadata without clobbering existing metadata", async () => {
		const db: FakeDb = {
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: "ws-1",
					name: "Summer",
					audience: "all",
					status: "draft",
					updated_at: "2026-01-03T11:23:00Z",
					send_start_at: null,
					auto_archive_after_hours: null,
					metadata: {
						launchSafety: { requireDryRun: true },
						responseRoutes: {
							marketing_opt_out: {
								label: "Non contattatemi",
								actions: [
									{ type: "record_opt_out", reason: "marketing_button" },
								],
							},
						},
					},
				},
			],
		};

		await updateCampaignSettingsInSupabase(createFakeAdmin(db) as never, {
			workspaceId: "ws-1",
			campaignId: "campaign-1",
			buttonReplyAutomation: { enabled: true },
		});

		expect(db.campaigns[0]?.metadata).toMatchObject({
			launchSafety: { requireDryRun: true },
			responseRoutes: {
				marketing_opt_out: { label: "Non contattatemi" },
			},
			buttonReplyAutomation: { enabled: true },
		});
	});
});
