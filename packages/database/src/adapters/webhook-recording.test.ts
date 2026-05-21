import { describe, expect, it, vi } from "vitest";
import { recordWebhookEventRowInSupabase } from "./webhook";

type FakeRow = Record<string, unknown>;

const withEq = (rows: FakeRow[], column: string, value: unknown) =>
	rows.filter((row) => row[column] === value);

const maybeSingle = (rows: FakeRow[]) => ({
	data: rows[0] ?? null,
	error: null,
});
const single = (rows: FakeRow[]) =>
	rows.length === 0
		? { data: null, error: { message: "no rows" } }
		: { data: rows[0], error: null };

const createFakeAdmin = (seed: {
	readonly workspaces?: FakeRow[];
	readonly channels?: FakeRow[];
	readonly phone_number_routing?: FakeRow[];
	readonly webhook_events?: FakeRow[];
}) => {
	const db = {
		workspaces: seed.workspaces ?? [],
		channels: seed.channels ?? [],
		phone_number_routing: seed.phone_number_routing ?? [],
		webhook_events: seed.webhook_events ?? [],
	};

	const getStore = (table: string): FakeRow[] => {
		switch (table) {
			case "workspaces":
				return db.workspaces;
			case "channels":
				return db.channels;
			case "phone_number_routing":
				return db.phone_number_routing;
			case "webhook_events":
				return db.webhook_events;
			default:
				throw new Error(`Unsupported fake table: ${table}`);
		}
	};

	const tableApi = (table: string) => {
		const store = getStore(table);
		let filtered = [...store];
		let pendingInsert: FakeRow | null = null;

		const applyInsert = () => {
			if (!pendingInsert) return;
			const inserted = {
				id: `${table}-${store.length + 1}`,
				received_at: "2026-05-20T00:00:00.000Z",
				created_at: "2026-05-20T00:00:00.000Z",
				updated_at: "2026-05-20T00:00:00.000Z",
				...pendingInsert,
			};
			store.push(inserted);
			filtered = [inserted];
			pendingInsert = null;
		};

		const api = {
			select: vi.fn().mockImplementation(() => api),
			eq: vi.fn().mockImplementation((column: string, value: unknown) => {
				filtered = withEq(filtered, column, value);
				return api;
			}),
			order: vi.fn().mockImplementation(() => api),
			limit: vi.fn().mockImplementation(() => api),
			insert: vi.fn().mockImplementation((value: unknown) => {
				pendingInsert = value as FakeRow;
				return api;
			}),
			maybeSingle: vi.fn().mockImplementation(async () => {
				applyInsert();
				return maybeSingle(filtered);
			}),
			single: vi.fn().mockImplementation(async () => {
				applyInsert();
				return single(filtered);
			}),
		};
		return api;
	};

	return {
		admin: {
			from: vi.fn().mockImplementation((table: string) => tableApi(table)),
		},
		db,
	};
};

describe("recordWebhookEventRowInSupabase routing", () => {
	it("uses the callback workspace hint to pick a channel when canonical phone routing is inactive", async () => {
		const { admin, db } = createFakeAdmin({
			workspaces: [{ id: "gb-ws" }, { id: "legacy-ws" }],
			channels: [
				{
					id: "legacy-channel",
					workspace_id: "legacy-ws",
					phone_number_id: "phone-1",
					is_active: true,
					created_at: "2026-05-01T00:00:00.000Z",
				},
				{
					id: "gb-channel",
					workspace_id: "gb-ws",
					phone_number_id: "phone-1",
					is_active: true,
					created_at: "2026-05-02T00:00:00.000Z",
				},
			],
			phone_number_routing: [
				{
					workspace_id: "gb-ws",
					channel_id: "gb-channel",
					phone_number_id: "phone-1",
					is_active: false,
				},
			],
		});

		const row = await recordWebhookEventRowInSupabase(admin as never, {
			workspaceId: "gb-ws",
			source: "meta",
			topic: "messages",
			dedupeKey: "meta:body-hash",
			signatureValid: true,
			phoneNumberId: "phone-1",
			payload: { object: "whatsapp_business_account" },
		});

		expect(row.workspace_id).toBe("gb-ws");
		expect(row.channel_id).toBe("gb-channel");
		expect(db.webhook_events.at(-1)).toMatchObject({
			workspace_id: "gb-ws",
			channel_id: "gb-channel",
			topic: "messages",
		});
	});
});
