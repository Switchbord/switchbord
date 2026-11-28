// P1 (phone routing takeover): the REAL channel writers through the harness
// PostgREST, with every migration (and so the channels → routing triggers of
// 20260529000000 / 20260711000100) applied. A workspace cannot take another
// workspace's phone_number_routing row; the explicit release path (owner
// deactivates its channel + verified new owner) still moves it, with the
// triggers in place. Generated workspaces, synthetic numeric ids only.
import { randomInt, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
	createWorkspaceChannel,
	deactivateWorkspaceChannel,
	updateChannelSettingsInSupabase,
	updateWorkspaceChannel,
} from "../src/adapters/channels";
import { createPool, createRestClient, dropWorkspace } from "./harness";

vi.mock("../src/broadcast", () => ({ broadcastEvent: vi.fn() }));

const pool = createPool(4);
const admin = createRestClient("service_role");
const workspaces: string[] = [];

const metaId = (lead: string) =>
	`${lead}000${randomInt(10 ** 11, 10 ** 12 - 1)}`;
let e164 = 0;

type Tenant = {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly phoneNumberId: string;
	readonly wabaId: string;
};

/** A workspace with one active Meta channel (the trigger creates its route). */
const tenant = async (): Promise<Tenant> => {
	const workspaceId = randomUUID();
	workspaces.push(workspaceId);
	await pool.query(
		"insert into public.workspaces (id, slug, name) values ($1, $2, 'pg harness')",
		[workspaceId, `pg-harness-${workspaceId.slice(0, 8)}`],
	);
	const phoneNumberId = metaId("1");
	const wabaId = metaId("2");
	e164 += 1;
	const channel = await pool.query<{ id: string }>(
		`insert into public.channels (workspace_id, waba_id, phone_number_id, phone_number_e164, is_active)
		 values ($1, $2, $3, $4, true) returning id`,
		[
			workspaceId,
			wabaId,
			phoneNumberId,
			`+155501${String(e164 % 100).padStart(2, "0")}`,
		],
	);
	await pool.query(
		"update public.workspaces set metadata = jsonb_build_object('activeChannelId', $2::text) where id = $1",
		[workspaceId, channel.rows[0].id],
	);
	return {
		workspaceId,
		channelId: channel.rows[0].id,
		phoneNumberId,
		wabaId,
	};
};

const route = async (phoneNumberId: string) =>
	(
		await pool.query<{
			workspace_id: string;
			channel_id: string;
			is_active: boolean;
		}>(
			"select workspace_id, channel_id, is_active from public.phone_number_routing where phone_number_id = $1",
			[phoneNumberId],
		)
	).rows[0];

const channelPhone = async (channelId: string) =>
	(
		await pool.query<{ phone_number_id: string; is_active: boolean }>(
			"select phone_number_id, is_active from public.channels where id = $1",
			[channelId],
		)
	).rows[0];

afterAll(async () => {
	for (const workspaceId of workspaces) {
		await dropWorkspace(pool, workspaceId);
	}
	await pool.end();
});

describe("phone_number_routing ownership (real Postgres + triggers)", () => {
	it("the Settings identity save refuses another workspace's number", async () => {
		const victim = await tenant();
		const attacker = await tenant();

		await expect(
			updateChannelSettingsInSupabase(admin, {
				workspaceId: attacker.workspaceId,
				displayName: "Attacker",
				isActive: true,
				phoneNumberId: victim.phoneNumberId,
				wabaId: attacker.wabaId,
			}),
		).rejects.toThrow("phone_number_claimed");

		expect(await route(victim.phoneNumberId)).toEqual({
			workspace_id: victim.workspaceId,
			channel_id: victim.channelId,
			is_active: true,
		});
		expect((await channelPhone(attacker.channelId)).phone_number_id).toBe(
			attacker.phoneNumberId,
		);
	});

	it("refuses it with a Graph proof while the owner's channel is active", async () => {
		const victim = await tenant();
		const attacker = await tenant();

		await expect(
			createWorkspaceChannel(admin, {
				workspaceId: attacker.workspaceId,
				displayName: "Second",
				phoneNumberId: victim.phoneNumberId,
				wabaId: attacker.wabaId,
				phoneNumberE164: "+15550199001",
				verifiedPhoneOwnership: {
					phoneNumberId: victim.phoneNumberId,
					wabaId: attacker.wabaId,
				},
			}),
		).rejects.toThrow("phone_number_claimed");
		expect((await route(victim.phoneNumberId)).workspace_id).toBe(
			victim.workspaceId,
		);
	});

	it("re-saving the workspace's own channel keeps its route", async () => {
		const owner = await tenant();

		await updateWorkspaceChannel(admin, {
			workspaceId: owner.workspaceId,
			channelId: owner.channelId,
			displayName: "Renamed",
			phoneNumberId: owner.phoneNumberId,
		});

		expect(await route(owner.phoneNumberId)).toEqual({
			workspace_id: owner.workspaceId,
			channel_id: owner.channelId,
			is_active: true,
		});
	});

	it("moves a released number to a verified new owner; the old owner cannot take it back", async () => {
		const previous = await tenant();
		const next = await tenant();

		await deactivateWorkspaceChannel(admin, {
			workspaceId: previous.workspaceId,
			channelId: previous.channelId,
		});
		expect((await route(previous.phoneNumberId)).is_active).toBe(false);

		const moved = await createWorkspaceChannel(admin, {
			workspaceId: next.workspaceId,
			displayName: "Moved",
			phoneNumberId: previous.phoneNumberId,
			wabaId: next.wabaId,
			phoneNumberE164: "+15550199002",
			verifiedPhoneOwnership: {
				phoneNumberId: previous.phoneNumberId,
				wabaId: next.wabaId,
			},
		});

		expect(await route(previous.phoneNumberId)).toEqual({
			workspace_id: next.workspaceId,
			channel_id: moved.id,
			is_active: true,
		});
		const audits = await pool.query<{ workspace_id: string; action: string }>(
			`select workspace_id, action from public.audit_logs
			 where workspace_id = any($1::uuid[]) and action like 'settings.channel.phone_routing_%'`,
			[[previous.workspaceId, next.workspaceId]],
		);
		expect(audits.rows).toEqual(
			expect.arrayContaining([
				{
					workspace_id: next.workspaceId,
					action: "settings.channel.phone_routing_claimed",
				},
				{
					workspace_id: previous.workspaceId,
					action: "settings.channel.phone_routing_released",
				},
			]),
		);

		await expect(
			updateWorkspaceChannel(admin, {
				workspaceId: previous.workspaceId,
				channelId: previous.channelId,
				isActive: true,
			}),
		).rejects.toThrow("phone_number_ownership_unverified");
		await expect(
			updateWorkspaceChannel(admin, {
				workspaceId: previous.workspaceId,
				channelId: previous.channelId,
				isActive: true,
				verifiedPhoneOwnership: {
					phoneNumberId: previous.phoneNumberId,
					wabaId: previous.wabaId,
				},
			}),
		).rejects.toThrow("phone_number_claimed");
		expect((await route(previous.phoneNumberId)).workspace_id).toBe(
			next.workspaceId,
		);
		expect((await channelPhone(previous.channelId)).is_active).toBe(false);
	});

	// Re-review: deactivating a channel makes the channels → routing trigger
	// insert an INACTIVE route for it when the number had none. Without the
	// reactivation proof, deactivate → reactivate would hand a legacy number
	// that two workspaces' active channels carry (no route) to one of them,
	// and the other's inbound would become foreign.
	it("deactivate → reactivate of a shared unrouted legacy number needs the Meta proof", async () => {
		const own = await tenant();
		const other = await tenant();
		const shared = metaId("1");
		// The legacy state: both channels active on the number, no route for it
		// (the trigger creates one on each update; remove it each time).
		for (const channelId of [own.channelId, other.channelId]) {
			await pool.query(
				"update public.channels set phone_number_id = $1 where id = $2",
				[shared, channelId],
			);
			await pool.query(
				"delete from public.phone_number_routing where phone_number_id = $1",
				[shared],
			);
		}
		expect(await route(shared)).toBeUndefined();

		await deactivateWorkspaceChannel(admin, {
			workspaceId: own.workspaceId,
			channelId: own.channelId,
		});
		// The trigger's leftover: an inactive route owned by this channel.
		expect(await route(shared)).toEqual({
			workspace_id: own.workspaceId,
			channel_id: own.channelId,
			is_active: false,
		});

		await expect(
			updateWorkspaceChannel(admin, {
				workspaceId: own.workspaceId,
				channelId: own.channelId,
				isActive: true,
			}),
		).rejects.toThrow("phone_number_ownership_unverified");
		expect((await channelPhone(own.channelId)).is_active).toBe(false);
		expect((await route(shared)).is_active).toBe(false);

		await updateWorkspaceChannel(admin, {
			workspaceId: own.workspaceId,
			channelId: own.channelId,
			isActive: true,
			verifiedPhoneOwnership: { phoneNumberId: shared, wabaId: own.wabaId },
		});
		expect(await route(shared)).toEqual({
			workspace_id: own.workspaceId,
			channel_id: own.channelId,
			is_active: true,
		});
	});

	it("deactivating, and saves that change no identity column, never need Meta", async () => {
		const owner = await tenant();
		await pool.query(
			"delete from public.phone_number_routing where phone_number_id = $1",
			[owner.phoneNumberId],
		);

		await updateWorkspaceChannel(admin, {
			workspaceId: owner.workspaceId,
			channelId: owner.channelId,
			displayName: "Renamed",
		});
		await deactivateWorkspaceChannel(admin, {
			workspaceId: owner.workspaceId,
			channelId: owner.channelId,
		});
		expect((await channelPhone(owner.channelId)).is_active).toBe(false);
	});

	it("does not move a released number without a proof", async () => {
		const previous = await tenant();
		const next = await tenant();
		await deactivateWorkspaceChannel(admin, {
			workspaceId: previous.workspaceId,
			channelId: previous.channelId,
		});

		await expect(
			createWorkspaceChannel(admin, {
				workspaceId: next.workspaceId,
				displayName: "Unverified",
				phoneNumberId: previous.phoneNumberId,
				wabaId: next.wabaId,
				phoneNumberE164: "+15550199003",
			}),
		).rejects.toThrow("phone_number_claimed");
		expect((await route(previous.phoneNumberId)).workspace_id).toBe(
			previous.workspaceId,
		);
	});
});

// F1 (review of #1669): a workspace member's own session (role
// `authenticated`) must not be able to write the routing tables. Before
// 20261128000000 the channels `FOR ALL TO authenticated` policy let an `agent`
// point its channel at a number nobody routes, and the channels → routing
// trigger then created the route for that number in the member's workspace.
//
// Two ways in, both as `authenticated`:
//  - the real PostgREST with the member's JWT. The harness image's auth.uid()
//    reads only the legacy request.jwt.claim.sub setting, which PostgREST v14
//    does not set, so RLS alone would also stop these writes here: the test
//    asserts the grant-level refusal ("permission denied for table"), which
//    only the revoke produces, not a row-level-security refusal;
//  - a SQL session with SET ROLE authenticated and the claim set, where
//    auth.uid() is the member (as on production Supabase): the member reads
//    its own workspace's channels and still cannot write them.
describe("member session cannot write the routing tables (20261128000000)", () => {
	const adminUrl = (): string => {
		const url = process.env.PG_TEST_ADMIN_DATABASE_URL?.trim();
		if (!url) throw new Error("PG_TEST_ADMIN_DATABASE_URL is not set");
		const host = new URL(url).hostname;
		if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) {
			throw new Error(`refusing a non-local harness URL (host ${host})`);
		}
		return url;
	};
	const superPool = new pg.Pool({ connectionString: adminUrl(), max: 1 });
	const users: string[] = [];
	const GRANT_REFUSAL = /permission denied for table/;

	afterAll(async () => {
		if (users.length > 0) {
			await superPool.query(
				"delete from auth.users where id = any($1::uuid[])",
				[users],
			);
		}
		await superPool.end();
	});

	/** A new `agent` member of the tenant. */
	const member = async (owner: Tenant): Promise<string> => {
		const userId = randomUUID();
		users.push(userId);
		await superPool.query(
			`insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at)
			 values ('00000000-0000-0000-0000-000000000000', $1, 'authenticated', 'authenticated', $2, now(), now())`,
			[userId, `pg-harness-${userId.slice(0, 8)}@example.test`],
		);
		await pool.query(
			"insert into public.workspace_members (workspace_id, user_id, role) values ($1, $2, 'agent')",
			[owner.workspaceId, userId],
		);
		return userId;
	};

	/** Run statements as `authenticated` with auth.uid() = userId; rolled back. */
	const asMember = async <T>(
		userId: string,
		run: (client: pg.PoolClient) => Promise<T>,
	): Promise<T> => {
		const client = await superPool.connect();
		try {
			await client.query("begin");
			await client.query("set local role authenticated");
			await client.query(
				"select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true)",
				[userId, JSON.stringify({ sub: userId, role: "authenticated" })],
			);
			return await run(client);
		} finally {
			await client.query("rollback").catch(() => undefined);
			client.release();
		}
	};

	const sqlError = async (promise: Promise<unknown>) =>
		promise.then(
			() => undefined,
			(error: unknown) => (error instanceof Error ? error.message : ""),
		);

	it("PostgREST: the member's JWT gets a grant-level refusal on every routing table write", async () => {
		const attacker = await tenant();
		const client = createRestClient("authenticated", {
			sub: await member(attacker),
		});
		const unrouted = metaId("1");

		const update = await client
			.from("channels")
			.update({ phone_number_id: unrouted })
			.eq("id", attacker.channelId)
			.select("id");
		expect(update.error?.message).toMatch(GRANT_REFUSAL);
		const insert = await client.from("channels").insert({
			workspace_id: attacker.workspaceId,
			waba_id: metaId("2"),
			phone_number_id: unrouted,
			phone_number_e164: "+15550199004",
		});
		expect(insert.error?.message).toMatch(GRANT_REFUSAL);
		const remove = await client
			.from("channels")
			.delete()
			.eq("id", attacker.channelId);
		expect(remove.error?.message).toMatch(GRANT_REFUSAL);
		const routing = await client.from("phone_number_routing" as never).insert({
			phone_number_id: unrouted,
			workspace_id: attacker.workspaceId,
			channel_id: attacker.channelId,
		} as never);
		expect(routing.error?.message).toMatch(GRANT_REFUSAL);
		const accounts = await client
			.from("whatsapp_provider_accounts" as never)
			.insert({
				workspace_id: attacker.workspaceId,
				provider: "meta_whatsapp_cloud",
				waba_id: metaId("2"),
			} as never);
		expect(accounts.error?.message).toMatch(GRANT_REFUSAL);

		expect((await channelPhone(attacker.channelId)).phone_number_id).toBe(
			attacker.phoneNumberId,
		);
		expect(await route(unrouted)).toBeUndefined();
	});

	it("SQL session as the member: reads its own channels, cannot take an unrouted number", async () => {
		const owner = await tenant();
		const other = await tenant();
		const userId = await member(owner);
		const unrouted = metaId("1");

		const visible = await asMember(userId, async (client) =>
			(
				await client.query<{ id: string }>("select id from public.channels")
			).rows.map((row) => row.id),
		);
		expect(visible).toContain(owner.channelId);
		expect(visible).not.toContain(other.channelId);

		const update = await asMember(userId, (client) =>
			sqlError(
				client.query(
					"update public.channels set phone_number_id = $1 where id = $2",
					[unrouted, owner.channelId],
				),
			),
		);
		expect(update).toMatch(GRANT_REFUSAL);
		const waba = await asMember(userId, (client) =>
			sqlError(
				client.query("update public.channels set waba_id = $1 where id = $2", [
					other.wabaId,
					owner.channelId,
				]),
			),
		);
		expect(waba).toMatch(GRANT_REFUSAL);
		expect(await route(unrouted)).toBeUndefined();
	});
});
