// BORD-341 / BORD-275: invite-email wiring integration tests.
//
// Validates that createWorkspaceInviteInSupabase and
// resendWorkspaceInviteInSupabase:
//   - call sendInviteEmail with the correct payload (to / workspaceName /
//     inviterName / inviteUrl)
//   - branch on `{ id } | { error }` and persist the Resend message id
//     plus delivery status on the workspace_invites row
//   - do NOT throw on email errors — they only warn and continue, so the
//     invite row still lands and the API responds with the access
//     settings the UI uses to render delivery status
//   - resolve inviterName from auth user metadata, falling back through
//     full_name -> name -> email -> userId
//
// Mocking strategy:
//   - `@repo/email`'s sendInviteEmail is mocked so we can return either
//     branch of the SendResult discriminated union without touching Resend.
//   - `./messages`'s insertAuditLog is no-op'd so we don't need to fake
//     the audit_logs RPC chain.
//   - A small FakeDb covers workspaces / workspace_invites / workspace_members
//     selects + inserts + updates + the auth.admin.getUserById touchpoint.
//
// See members.ts for the production flow.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendInviteEmailMock = vi.hoisted(() => vi.fn());
const insertAuditLogMock = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("@repo/email", () => ({
	sendInviteEmail: sendInviteEmailMock,
}));

vi.mock("./messages", () => ({
	insertAuditLog: insertAuditLogMock,
}));

// Import AFTER mocks so the module under test resolves the mocked
// @repo/email and ./messages.
import { clearAllTtlReadCaches } from "../read-cache";
import {
	createWorkspaceInviteInSupabase,
	listWorkspaceMembersInSupabase,
	resendWorkspaceInviteInSupabase,
} from "./members";

type FakeRow = Record<string, unknown>;

type FakeDb = {
	workspaces: FakeRow[];
	workspace_invites: FakeRow[];
	workspace_members: FakeRow[];
};

type FakeAuthUser = {
	readonly id: string;
	readonly email?: string;
	readonly user_metadata?: {
		readonly full_name?: string;
		readonly name?: string;
	};
};

const baseTimestamp = "2026-05-30T12:00:00.000Z";

const createFakeAdmin = (
	seed: Partial<FakeDb>,
	authUsers: readonly FakeAuthUser[] = [],
) => {
	const db: FakeDb = {
		workspaces: [],
		workspace_invites: [],
		workspace_members: [],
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
		constructor(
			private readonly rows: FakeRow[],
			private readonly error: { message: string } | null = null,
		) {}

		select() {
			return this;
		}

		single() {
			return Promise.resolve({ data: this.rows[0] ?? null, error: this.error });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase mutation builders are awaitable in adapter tests.
		then(
			resolve: (value: {
				data: FakeRow[];
				error: { message: string } | null;
			}) => unknown,
		) {
			return Promise.resolve({ data: this.rows, error: this.error }).then(
				resolve,
			);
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
				Object.assign(row, this.patch, { updated_at: baseTimestamp });
			}
			return updated;
		}
	}

	const admin = {
		from(table: keyof FakeDb) {
			return new Query(table);
		},
		auth: {
			admin: {
				getUserById: async (userId: string) => {
					const user = authUsers.find((u) => u.id === userId);
					if (!user) {
						return {
							data: { user: null },
							error: { message: "user not found" },
						};
					}
					return {
						data: { user },
						error: null,
					};
				},
			},
		},
	};

	return { admin, db };
};

const WORKSPACE_ID = "ws-1";
const WORKSPACE_NAME = "Acme Workspace";
const ACTOR_USER_ID = "user-actor";
const ACTOR_FULL_NAME = "Alice Actor";
const ACTOR_EMAIL = "actor@example.com";
const INVITEE_EMAIL = "newhire@example.com";

const seedWorkspace = () => ({
	workspaces: [
		{
			id: WORKSPACE_ID,
			slug: "acme",
			name: WORKSPACE_NAME,
			locale: "en",
			timezone: "UTC",
			metadata: {},
		},
	],
});

const seedActor = (): readonly FakeAuthUser[] => [
	{
		id: ACTOR_USER_ID,
		email: ACTOR_EMAIL,
		user_metadata: { full_name: ACTOR_FULL_NAME },
	},
];

beforeEach(() => {
	sendInviteEmailMock.mockReset();
	insertAuditLogMock.mockReset().mockResolvedValue(undefined);
	process.env.NEXT_PUBLIC_APP_URL = "https://app.switchbord.ai";
});

afterEach(() => {
	delete process.env.NEXT_PUBLIC_APP_URL;
});

describe("createWorkspaceInviteInSupabase — sendInviteEmail wiring (BORD-341)", () => {
	it("calls sendInviteEmail with normalized email + workspace name + resolved inviter name + signed invite URL", async () => {
		const { admin } = createFakeAdmin(seedWorkspace(), seedActor());
		sendInviteEmailMock.mockResolvedValue({ id: "resend_msg_1" });

		await createWorkspaceInviteInSupabase(
			admin as never,
			{
				actorUserId: ACTOR_USER_ID,
				email: `  ${INVITEE_EMAIL.toUpperCase()}  `, // tests email normalization
				role: "agent",
			},
			WORKSPACE_ID,
		);

		expect(sendInviteEmailMock).toHaveBeenCalledTimes(1);
		const call = sendInviteEmailMock.mock.calls[0][0];
		expect(call.to).toBe(INVITEE_EMAIL);
		expect(call.workspaceName).toBe(WORKSPACE_NAME);
		expect(call.inviterName).toBe(ACTOR_FULL_NAME);
		// inviteUrl must point at the freshly-inserted invite row.
		expect(call.inviteUrl).toMatch(
			/^https:\/\/app\.switchbord\.ai\/invite\/workspace_invites-\d+$/,
		);
	});

	it("persists email_provider_id + queued status on the invite row when sendInviteEmail returns { id }", async () => {
		const { admin, db } = createFakeAdmin(seedWorkspace(), seedActor());
		sendInviteEmailMock.mockResolvedValue({ id: "resend_msg_42" });

		await createWorkspaceInviteInSupabase(
			admin as never,
			{
				actorUserId: ACTOR_USER_ID,
				email: INVITEE_EMAIL,
				role: "agent",
			},
			WORKSPACE_ID,
		);

		expect(db.workspace_invites).toHaveLength(1);
		const invite = db.workspace_invites[0];
		expect(invite.email).toBe(INVITEE_EMAIL);
		expect(invite.status).toBe("pending");
		expect(invite.email_provider_id).toBe("resend_msg_42");
		expect(invite.email_status).toBe("queued");
		// email_sent_at is the production nowIso() — verify it's a recent ISO.
		expect(typeof invite.email_sent_at).toBe("string");
		expect(invite.email_sent_at as string).toMatch(
			/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
		);
		expect(invite.email_last_error).toBeNull();
	});

	it("persists send_failed status + email_last_error when sendInviteEmail returns { error } and does NOT throw", async () => {
		const { admin, db } = createFakeAdmin(seedWorkspace(), seedActor());
		sendInviteEmailMock.mockResolvedValue({ error: "resend_rate_limited" });
		// Swallow the warn so test output stays clean.
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

		await expect(
			createWorkspaceInviteInSupabase(
				admin as never,
				{
					actorUserId: ACTOR_USER_ID,
					email: INVITEE_EMAIL,
					role: "agent",
				},
				WORKSPACE_ID,
			),
		).resolves.toBeTruthy();

		expect(db.workspace_invites).toHaveLength(1);
		const invite = db.workspace_invites[0];
		expect(invite.email_provider_id).toBeNull();
		expect(invite.email_status).toBe("send_failed");
		expect(invite.email_sent_at).toBeNull();
		expect(invite.email_last_error).toBe("resend_rate_limited");

		// The warn path fires twice: once for "Failed to send invite email"
		// in the catch-branch. The persist-failed-warn doesn't fire because
		// we successfully persisted the failed status.
		expect(warnSpy).toHaveBeenCalledWith(
			"[sendInviteEmail] Failed to send invite email:",
			"resend_rate_limited",
		);
		warnSpy.mockRestore();
	});

	it("falls back to user_metadata.name then email then actorUserId when full_name is missing", async () => {
		// Case 1: full_name absent, name present
		{
			const { admin } = createFakeAdmin(seedWorkspace(), [
				{
					id: ACTOR_USER_ID,
					email: ACTOR_EMAIL,
					user_metadata: { name: "Name Only" },
				},
			]);
			sendInviteEmailMock.mockResolvedValue({ id: "resend_msg_a" });

			await createWorkspaceInviteInSupabase(
				admin as never,
				{
					actorUserId: ACTOR_USER_ID,
					email: INVITEE_EMAIL,
					role: "agent",
				},
				WORKSPACE_ID,
			);

			expect(sendInviteEmailMock.mock.calls[0][0].inviterName).toBe(
				"Name Only",
			);
		}
		sendInviteEmailMock.mockReset();

		// Case 2: no metadata, only email
		{
			const { admin } = createFakeAdmin(seedWorkspace(), [
				{ id: ACTOR_USER_ID, email: ACTOR_EMAIL, user_metadata: {} },
			]);
			sendInviteEmailMock.mockResolvedValue({ id: "resend_msg_b" });

			await createWorkspaceInviteInSupabase(
				admin as never,
				{
					actorUserId: ACTOR_USER_ID,
					email: "another@example.com",
					role: "agent",
				},
				WORKSPACE_ID,
			);

			expect(sendInviteEmailMock.mock.calls[0][0].inviterName).toBe(
				ACTOR_EMAIL,
			);
		}
		sendInviteEmailMock.mockReset();

		// Case 3: auth error → falls back to actorUserId
		{
			const { admin } = createFakeAdmin(seedWorkspace(), []);
			sendInviteEmailMock.mockResolvedValue({ id: "resend_msg_c" });

			await createWorkspaceInviteInSupabase(
				admin as never,
				{
					actorUserId: ACTOR_USER_ID,
					email: "third@example.com",
					role: "agent",
				},
				WORKSPACE_ID,
			);

			expect(sendInviteEmailMock.mock.calls[0][0].inviterName).toBe(
				ACTOR_USER_ID,
			);
		}
	});

	it("uses http://localhost:3000 as the inviteUrl base when NEXT_PUBLIC_APP_URL is unset", async () => {
		delete process.env.NEXT_PUBLIC_APP_URL;
		const { admin } = createFakeAdmin(seedWorkspace(), seedActor());
		sendInviteEmailMock.mockResolvedValue({ id: "resend_msg_local" });

		await createWorkspaceInviteInSupabase(
			admin as never,
			{
				actorUserId: ACTOR_USER_ID,
				email: INVITEE_EMAIL,
				role: "agent",
			},
			WORKSPACE_ID,
		);

		expect(sendInviteEmailMock.mock.calls[0][0].inviteUrl).toMatch(
			/^http:\/\/localhost:3000\/invite\/workspace_invites-\d+$/,
		);
	});

	it("updates the existing pending invite in place when called twice for the same email and persists the new send outcome", async () => {
		const { admin, db } = createFakeAdmin(
			{
				...seedWorkspace(),
				workspace_invites: [
					{
						id: "invite-existing-pending",
						workspace_id: WORKSPACE_ID,
						email: INVITEE_EMAIL,
						role: "agent",
						status: "pending",
						invited_by_user_id: ACTOR_USER_ID,
						expires_at: "2026-06-01T00:00:00.000Z",
						created_at: "2026-05-15T00:00:00.000Z",
						updated_at: "2026-05-15T00:00:00.000Z",
						accepted_by_user_id: null,
						accepted_at: null,
						revoked_at: null,
						// Prior send was failed; this run should overwrite to queued.
						email_provider_id: null,
						email_status: "send_failed",
						email_sent_at: null,
						email_last_error: "previous_attempt_failed",
					},
				],
			},
			seedActor(),
		);
		sendInviteEmailMock.mockResolvedValue({ id: "resend_msg_update_branch" });

		await createWorkspaceInviteInSupabase(
			admin as never,
			{
				actorUserId: ACTOR_USER_ID,
				email: INVITEE_EMAIL,
				role: "admin", // role change exercises the UPDATE patch
			},
			WORKSPACE_ID,
		);

		// Still exactly ONE invite row — the existing pending invite was
		// UPDATEd in place, not duplicated.
		expect(db.workspace_invites).toHaveLength(1);
		const invite = db.workspace_invites[0];
		expect(invite.id).toBe("invite-existing-pending");
		expect(invite.role).toBe("admin");
		// New send outcome overwrites the prior failed attempt.
		expect(invite.email_provider_id).toBe("resend_msg_update_branch");
		expect(invite.email_status).toBe("queued");
		expect(invite.email_last_error).toBeNull();
		// inviteUrl uses the EXISTING invite id, not a freshly-generated one.
		expect(sendInviteEmailMock.mock.calls[0][0].inviteUrl).toBe(
			"https://app.switchbord.ai/invite/invite-existing-pending",
		);
	});

	it("throws workspace_member_already_exists when the email matches an existing workspace_member and does NOT send", async () => {
		const { admin } = createFakeAdmin(
			{
				...seedWorkspace(),
				workspace_members: [
					{
						user_id: "user-existing",
						workspace_id: WORKSPACE_ID,
						role: "agent",
						first_name: "Existing",
						last_name: "Member",
						created_at: "2026-05-01T00:00:00.000Z",
					},
				],
			},
			[
				...seedActor(),
				{ id: "user-existing", email: INVITEE_EMAIL, user_metadata: {} },
			],
		);
		sendInviteEmailMock.mockResolvedValue({ id: "should-not-be-called" });

		await expect(
			createWorkspaceInviteInSupabase(
				admin as never,
				{
					actorUserId: ACTOR_USER_ID,
					email: INVITEE_EMAIL,
					role: "agent",
				},
				WORKSPACE_ID,
			),
		).rejects.toThrow("workspace_member_already_exists");

		// sendInviteEmail must NOT fire before the collision check passes.
		expect(sendInviteEmailMock).not.toHaveBeenCalled();
	});
});

describe("resendWorkspaceInviteInSupabase — sendInviteEmail wiring (BORD-341)", () => {
	const existingInvite = () => ({
		id: "invite-existing-1",
		workspace_id: WORKSPACE_ID,
		email: INVITEE_EMAIL,
		role: "agent",
		status: "pending",
		invited_by_user_id: ACTOR_USER_ID,
		expires_at: "2026-06-10T00:00:00.000Z",
		created_at: "2026-05-20T00:00:00.000Z",
		updated_at: "2026-05-20T00:00:00.000Z",
		accepted_by_user_id: null,
		accepted_at: null,
		revoked_at: null,
		email_provider_id: null,
		email_status: null,
		email_sent_at: null,
		email_last_error: null,
	});

	it("calls sendInviteEmail and persists email_provider_id + queued status on resend success", async () => {
		const { admin, db } = createFakeAdmin(
			{ ...seedWorkspace(), workspace_invites: [existingInvite()] },
			seedActor(),
		);
		sendInviteEmailMock.mockResolvedValue({ id: "resend_msg_resent_1" });

		await resendWorkspaceInviteInSupabase(
			admin as never,
			{
				actorUserId: ACTOR_USER_ID,
				inviteId: "invite-existing-1",
			},
			WORKSPACE_ID,
		);

		expect(sendInviteEmailMock).toHaveBeenCalledTimes(1);
		const call = sendInviteEmailMock.mock.calls[0][0];
		expect(call.to).toBe(INVITEE_EMAIL);
		expect(call.workspaceName).toBe(WORKSPACE_NAME);
		expect(call.inviterName).toBe(ACTOR_FULL_NAME);
		expect(call.inviteUrl).toBe(
			"https://app.switchbord.ai/invite/invite-existing-1",
		);

		const invite = db.workspace_invites[0];
		expect(invite.email_provider_id).toBe("resend_msg_resent_1");
		expect(invite.email_status).toBe("queued");
		expect(typeof invite.email_sent_at).toBe("string");
		expect(invite.email_sent_at as string).toMatch(
			/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
		);
		expect(invite.email_last_error).toBeNull();
	});

	it("persists send_failed status and does NOT throw when sendInviteEmail returns { error } on resend", async () => {
		const { admin, db } = createFakeAdmin(
			{ ...seedWorkspace(), workspace_invites: [existingInvite()] },
			seedActor(),
		);
		sendInviteEmailMock.mockResolvedValue({ error: "smtp_unavailable" });
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

		await expect(
			resendWorkspaceInviteInSupabase(
				admin as never,
				{
					actorUserId: ACTOR_USER_ID,
					inviteId: "invite-existing-1",
				},
				WORKSPACE_ID,
			),
		).resolves.toBeTruthy();

		const invite = db.workspace_invites[0];
		expect(invite.email_provider_id).toBeNull();
		expect(invite.email_status).toBe("send_failed");
		expect(invite.email_sent_at).toBeNull();
		expect(invite.email_last_error).toBe("smtp_unavailable");

		expect(warnSpy).toHaveBeenCalledWith(
			"[sendInviteEmail] Failed to resend invite email:",
			"smtp_unavailable",
		);
		warnSpy.mockRestore();
	});

	it("throws invite_not_pending when the invite does not exist or is not pending", async () => {
		const { admin } = createFakeAdmin(
			{
				...seedWorkspace(),
				workspace_invites: [{ ...existingInvite(), status: "accepted" }],
			},
			seedActor(),
		);
		sendInviteEmailMock.mockResolvedValue({ id: "should-not-be-called" });

		await expect(
			resendWorkspaceInviteInSupabase(
				admin as never,
				{
					actorUserId: ACTOR_USER_ID,
					inviteId: "invite-existing-1",
				},
				WORKSPACE_ID,
			),
		).rejects.toThrow("invite_not_pending");

		// Confirm we short-circuited BEFORE calling sendInviteEmail.
		expect(sendInviteEmailMock).not.toHaveBeenCalled();
	});

	it("calls insertAuditLog with workspace.invite.resent action including the invite id and email", async () => {
		const { admin } = createFakeAdmin(
			{ ...seedWorkspace(), workspace_invites: [existingInvite()] },
			seedActor(),
		);
		sendInviteEmailMock.mockResolvedValue({ id: "resend_msg_audit" });

		await resendWorkspaceInviteInSupabase(
			admin as never,
			{
				actorUserId: ACTOR_USER_ID,
				inviteId: "invite-existing-1",
			},
			WORKSPACE_ID,
		);

		expect(insertAuditLogMock).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				workspaceId: WORKSPACE_ID,
				action: "workspace.invite.resent",
				entityType: "workspace_invite",
				entityId: "invite-existing-1",
				summary: expect.stringContaining(INVITEE_EMAIL),
			}),
		);
	});
});

describe("createWorkspaceInviteInSupabase — duplicate check uses live Auth emails", () => {
	const OLD_EMAIL = "old-address@example.com";
	const NEW_EMAIL = "new-address@example.com";

	beforeEach(() => {
		clearAllTtlReadCaches();
	});

	const setup = () => {
		// Mutable: the member changes their Auth email mid-test.
		const member: { id: string; email: string; user_metadata: object } = {
			id: "user-existing",
			email: OLD_EMAIL,
			user_metadata: {},
		};
		const { admin, db } = createFakeAdmin(
			{
				...seedWorkspace(),
				workspace_members: [
					{
						user_id: "user-existing",
						workspace_id: WORKSPACE_ID,
						role: "agent",
						created_at: "2026-05-01T00:00:00.000Z",
					},
				],
			},
			[...seedActor(), member],
		);
		return { admin, db, member };
	};

	const invite = (admin: unknown, email: string) =>
		createWorkspaceInviteInSupabase(
			admin as never,
			{ actorUserId: ACTOR_USER_ID, email, role: "agent" },
			WORKSPACE_ID,
		);

	it("after a member's email change, the old address can be invited and the new one is refused", async () => {
		const { admin, db, member } = setup();
		sendInviteEmailMock.mockResolvedValue({ id: "resend-id" });

		// A display read caches the member's current email (old address).
		const before = await listWorkspaceMembersInSupabase(
			admin as never,
			WORKSPACE_ID,
		);
		expect(before[0]?.email).toBe(OLD_EMAIL);

		member.email = NEW_EMAIL;

		// The member now holds NEW_EMAIL, so OLD_EMAIL is free to invite.
		await expect(invite(admin, OLD_EMAIL)).resolves.toBeDefined();
		expect(
			db.workspace_invites.filter((row) => row.email === OLD_EMAIL),
		).toHaveLength(1);

		// NEW_EMAIL belongs to the member: no duplicate pending invite.
		await expect(invite(admin, NEW_EMAIL)).rejects.toThrow(
			"workspace_member_already_exists",
		);
		expect(
			db.workspace_invites.filter((row) => row.email === NEW_EMAIL),
		).toHaveLength(0);
	});

	it("display reads still use the cache", async () => {
		const { admin, member } = setup();

		await listWorkspaceMembersInSupabase(admin as never, WORKSPACE_ID);
		member.email = NEW_EMAIL;
		const cached = await listWorkspaceMembersInSupabase(
			admin as never,
			WORKSPACE_ID,
		);
		const live = await listWorkspaceMembersInSupabase(
			admin as never,
			WORKSPACE_ID,
			{ emails: "live" },
		);

		expect(cached[0]?.email).toBe(OLD_EMAIL);
		expect(live[0]?.email).toBe(NEW_EMAIL);
	});
});
