// Read budget for the settings overview (AppShell on every app page, 19 API
// routes, gb-agent checks on every draft):
// - the workspaces row is read once per overview (it was read 4-5 times:
//   readPrimaryChannel -> resolveWorkspaceChannel, listWorkspaceChannels and
//   getWorkspaceAccessSettingsFromSupabase each read it again);
// - member emails come from Supabase Auth through a per-process TTL cache,
//   with a bounded number of lookups in flight;
// - the membership/access read selects metadata->logoUrl, not metadata.
// Synthetic ids and emails only.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAllTtlReadCaches } from "../read-cache";
import { createRequestScope, runInRequestScope } from "../request-scope";
import { listWorkspaceChannels, readPrimaryChannel } from "./channels";
import {
	listWorkspaceMembersInSupabase,
	USER_EMAIL_LOOKUP_CONCURRENCY,
} from "./members";
import {
	getSettingsOverviewFromSupabase,
	getUserWorkspacesFromSupabase,
} from "./workspaces";

type FakeRow = Record<string, unknown>;

const WORKSPACE_ID = "0b6f3c1e-8a2d-4e5f-9a1b-2c3d4e5f6a7b";
const CHANNEL_ID = "1c7a4d2f-9b3e-4f60-8b2c-3d4e5f6a7b8c";
const MEMBER_COUNT = 25;
const memberId = (index: number) =>
	`2d8b5e3a-0c4f-4a71-9c3d-${String(index).padStart(12, "0")}`;
const memberEmail = (index: number) => `member-${index}@example.test`;

const workspaceRow = (metadata: FakeRow | null): FakeRow => ({
	id: WORKSPACE_ID,
	slug: "overview-reads",
	name: "Overview Reads",
	locale: "en",
	timezone: "UTC",
	metadata,
});

const buildTables = (metadata: FakeRow | null): Record<string, FakeRow[]> => ({
	workspaces: [workspaceRow(metadata)],
	channels: [
		{
			id: CHANNEL_ID,
			workspace_id: WORKSPACE_ID,
			provider: "meta_whatsapp_cloud",
			channel_type: "production",
			display_name: "Main line",
			phone_number_id: "100000000000001",
			waba_id: "200000000000001",
			phone_number_e164: "+15550000001",
			is_active: true,
			created_at: "2026-01-01T00:00:00.000Z",
		},
	],
	whatsapp_provider_accounts: [],
	workspace_members: Array.from({ length: MEMBER_COUNT }, (_, index) => ({
		workspace_id: WORKSPACE_ID,
		user_id: memberId(index),
		role: index === 0 ? "owner" : "user",
		created_at: `2026-01-01T00:00:${String(index).padStart(2, "0")}.000Z`,
		first_name: null,
		last_name: null,
	})),
	workspace_invites: [],
	audit_logs: [],
});

/**
 * Chainable fake of the supabase-js query builder plus auth.admin.getUserById.
 * It records every `.from(table)` (with its select clause) and every Auth
 * lookup, and how many lookups were in flight at once.
 */
const createRecordingAdmin = (
	tables: Record<string, FakeRow[]>,
	authEmails: ReadonlyMap<string, string>,
) => {
	const fromCalls: Array<{ table: string; select: string }> = [];
	const authCalls: string[] = [];
	const auth = { inFlight: 0, maxInFlight: 0 };

	class Query {
		private readonly filters: Array<(row: FakeRow) => boolean> = [];
		private readonly call: { table: string; select: string };

		constructor(private readonly table: string) {
			this.call = { table, select: "" };
			fromCalls.push(this.call);
		}

		select(clause = "*") {
			this.call.select = clause;
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		in(column: string, values: readonly unknown[]) {
			this.filters.push((row) => values.includes(row[column]));
			return this;
		}

		order() {
			return this;
		}

		limit() {
			return this;
		}

		maybeSingle() {
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		single() {
			const rows = this.rows();
			return Promise.resolve(
				rows.length === 1
					? { data: rows[0], error: null }
					: { data: null, error: { message: "expected one row" } },
			);
		}

		// biome-ignore lint/suspicious/noThenProperty: supabase query builders are thenable; the fake models that.
		then(
			resolve: (value: { data: FakeRow[]; error: null }) => unknown,
			reject?: (reason: unknown) => unknown,
		) {
			return Promise.resolve({ data: this.rows(), error: null }).then(
				resolve,
				reject,
			);
		}

		private rows() {
			return (tables[this.table] ?? []).filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
		}
	}

	const admin = {
		from: (table: string) => new Query(table),
		auth: {
			admin: {
				getUserById: async (userId: string) => {
					authCalls.push(userId);
					auth.inFlight += 1;
					auth.maxInFlight = Math.max(auth.maxInFlight, auth.inFlight);
					await new Promise((resolve) => setTimeout(resolve, 2));
					auth.inFlight -= 1;
					const email = authEmails.get(userId);
					return email
						? { data: { user: { id: userId, email } }, error: null }
						: { data: { user: null }, error: { message: "user not found" } };
				},
			},
		},
	};

	const tableReads = (table: string) =>
		fromCalls.filter((call) => call.table === table).length;

	return { admin: admin as never, fromCalls, authCalls, auth, tableReads };
};

const allMemberEmails = () =>
	new Map(
		Array.from({ length: MEMBER_COUNT }, (_, index) => [
			memberId(index),
			memberEmail(index),
		]),
	);

beforeEach(() => {
	clearAllTtlReadCaches();
});

afterEach(() => {
	clearAllTtlReadCaches();
	vi.useRealTimers();
});

describe("getSettingsOverviewFromSupabase workspaces reads", () => {
	it("reads the workspaces row exactly once (metadata names the default channel)", async () => {
		const fake = createRecordingAdmin(
			buildTables({ activeChannelId: CHANNEL_ID }),
			allMemberEmails(),
		);

		const overview = await getSettingsOverviewFromSupabase(
			fake.admin,
			WORKSPACE_ID,
		);

		// Before: 4 (overview + resolveWorkspaceChannel + listWorkspaceChannels
		// + getWorkspaceAccessSettingsFromSupabase).
		expect(fake.tableReads("workspaces")).toBe(1);
		expect(overview.channel.id).toBe(CHANNEL_ID);
		expect(overview.channel.isDefault).toBe(true);
		expect(overview.channels.map((channel) => channel.isDefault)).toEqual([
			true,
		]);
		expect(overview.access.members).toHaveLength(MEMBER_COUNT);
	});

	it("reads the workspaces row exactly once when metadata has no activeChannelId", async () => {
		const fake = createRecordingAdmin(buildTables({}), allMemberEmails());

		const overview = await getSettingsOverviewFromSupabase(
			fake.admin,
			WORKSPACE_ID,
		);

		// Before: 5 (the provided metadata was ignored without activeChannelId,
		// so readPrimaryChannel read the row twice).
		expect(fake.tableReads("workspaces")).toBe(1);
		expect(overview.channel.id).toBe(CHANNEL_ID);
		expect(overview.channel.isDefault).toBe(false);
	});

	it("treats null metadata as read (no re-read)", async () => {
		const fake = createRecordingAdmin(buildTables(null), allMemberEmails());

		await getSettingsOverviewFromSupabase(fake.admin, WORKSPACE_ID);

		expect(fake.tableReads("workspaces")).toBe(1);
	});
});

describe("channel helpers reuse the caller's workspace metadata", () => {
	it("readPrimaryChannel without metadata reads the row once, not twice", async () => {
		const fake = createRecordingAdmin(
			buildTables({ activeChannelId: CHANNEL_ID }),
			new Map(),
		);

		const channel = await readPrimaryChannel(fake.admin, WORKSPACE_ID);

		expect(fake.tableReads("workspaces")).toBe(1);
		expect(channel).toMatchObject({ id: CHANNEL_ID, isDefault: true });
	});

	it("listWorkspaceChannels reads the row only when no metadata is passed", async () => {
		const fake = createRecordingAdmin(
			buildTables({ activeChannelId: CHANNEL_ID }),
			new Map(),
		);

		const provided = await listWorkspaceChannels(fake.admin, WORKSPACE_ID, {
			activeChannelId: CHANNEL_ID,
		});
		expect(fake.tableReads("workspaces")).toBe(0);
		expect(provided[0]?.isDefault).toBe(true);

		const read = await listWorkspaceChannels(fake.admin, WORKSPACE_ID);
		expect(fake.tableReads("workspaces")).toBe(1);
		expect(read[0]?.isDefault).toBe(true);
	});
});

describe("member email lookups (Supabase Auth admin)", () => {
	it("a second overview makes no Auth calls for members already seen", async () => {
		const fake = createRecordingAdmin(
			buildTables({ activeChannelId: CHANNEL_ID }),
			allMemberEmails(),
		);

		const first = await getSettingsOverviewFromSupabase(
			fake.admin,
			WORKSPACE_ID,
		);
		expect(fake.authCalls).toHaveLength(MEMBER_COUNT);

		const second = await getSettingsOverviewFromSupabase(
			fake.admin,
			WORKSPACE_ID,
		);
		// Before: another MEMBER_COUNT calls (one per member, every overview).
		expect(fake.authCalls).toHaveLength(MEMBER_COUNT);
		expect(second.access.members.map((member) => member.email)).toEqual(
			first.access.members.map((member) => member.email),
		);
		expect(second.access.members[3]?.email).toBe(memberEmail(3));
	});

	it("asks Auth again once the 5-minute TTL has passed", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-11-01T10:00:00.000Z"));
		const fake = createRecordingAdmin(
			buildTables({ activeChannelId: CHANNEL_ID }),
			allMemberEmails(),
		);

		await listWorkspaceMembersInSupabase(fake.admin, WORKSPACE_ID);
		vi.setSystemTime(new Date("2026-11-01T10:04:59.000Z"));
		await listWorkspaceMembersInSupabase(fake.admin, WORKSPACE_ID);
		expect(fake.authCalls).toHaveLength(MEMBER_COUNT);

		vi.setSystemTime(new Date("2026-11-01T10:05:01.000Z"));
		await listWorkspaceMembersInSupabase(fake.admin, WORKSPACE_ID);
		expect(fake.authCalls).toHaveLength(MEMBER_COUNT * 2);
	});

	it("keeps at most USER_EMAIL_LOOKUP_CONCURRENCY lookups in flight, in member order", async () => {
		const fake = createRecordingAdmin(
			buildTables({ activeChannelId: CHANNEL_ID }),
			allMemberEmails(),
		);

		const members = await listWorkspaceMembersInSupabase(
			fake.admin,
			WORKSPACE_ID,
		);

		// Before: all MEMBER_COUNT at once.
		expect(fake.auth.maxInFlight).toBeGreaterThan(1);
		expect(fake.auth.maxInFlight).toBeLessThanOrEqual(
			USER_EMAIL_LOOKUP_CONCURRENCY,
		);
		expect(members.map((member) => member.email)).toEqual(
			Array.from({ length: MEMBER_COUNT }, (_, index) => memberEmail(index)),
		);
		expect(members[0]?.displayName).toBe(memberEmail(0));
	});

	it("does not cache a failed lookup across requests, but asks once per request", async () => {
		const emails = allMemberEmails();
		emails.delete(memberId(7));
		const fake = createRecordingAdmin(
			buildTables({ activeChannelId: CHANNEL_ID }),
			emails,
		);
		const failedLookups = () =>
			fake.authCalls.filter((userId) => userId === memberId(7)).length;

		await runInRequestScope(createRequestScope("test"), async () => {
			const members = await listWorkspaceMembersInSupabase(
				fake.admin,
				WORKSPACE_ID,
			);
			// Fallback unchanged: the user id stands in for the email.
			expect(members[7]?.email).toBe(memberId(7));
			await listWorkspaceMembersInSupabase(fake.admin, WORKSPACE_ID);
		});
		expect(failedLookups()).toBe(1);

		await listWorkspaceMembersInSupabase(fake.admin, WORKSPACE_ID);
		expect(failedLookups()).toBe(2);
		// The members that resolved are still served from the cache.
		expect(fake.authCalls).toHaveLength(MEMBER_COUNT + 1);
	});
});

describe("operator access membership read", () => {
	it("selects metadata->logoUrl instead of the whole metadata column", async () => {
		const fake = createRecordingAdmin(
			{
				workspace_members: [
					{
						user_id: memberId(0),
						role: "owner",
						created_at: "2026-01-01T00:00:00.000Z",
						workspaces: {
							...workspaceRow(null),
							logo_url: null,
							logo_thumb_url: null,
							metadata_logo_url: "https://cdn.example.test/logo.png",
						},
					},
				],
			},
			new Map(),
		);

		const [membership] = await getUserWorkspacesFromSupabase(
			fake.admin,
			memberId(0),
		);

		const select = fake.fromCalls.find(
			(call) => call.table === "workspace_members",
		)?.select;
		const columns = (select ?? "").split(/[\s,()]+/).filter(Boolean);
		expect(columns).toContain("metadata_logo_url:metadata->logoUrl");
		expect(columns).not.toContain("metadata");
		expect(membership?.workspace).toMatchObject({
			id: WORKSPACE_ID,
			metadata_logo_url: "https://cdn.example.test/logo.png",
		});
	});
});
