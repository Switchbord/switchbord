// BORD-1102 (F2) / ADR RT §4.1 and §9 (PR RT-1): realtime change capture
// against real Postgres. The capture triggers write one public.realtime_changes
// row per committed change with a dense per-workspace seq (counter row, taken
// at commit); the relay RPCs lease, read, complete, sweep, catch up and prune.
// Fixtures: random workspaces and users, synthetic text, the harness's
// reserved fictional numbers only.
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	type SeededWorkspace,
	seedWorkspace,
	waitForLockWaiter,
} from "./harness";

type Db = Pick<pg.Pool, "query">;

type ChangeRow = {
	seq: number;
	type: string;
	conversation_id: string | null;
	entity_id: string | null;
	fields: Record<string, unknown>;
};

type Change = {
	v: number;
	seq: number;
	type: string;
	ids: Record<string, string>;
	fields: Record<string, unknown>;
	at: string;
};

type Claim = {
	acquired: boolean;
	published_seq: number;
	last_seq: number;
	channel_key: string | null;
	previous_channel_key: string | null;
	changes: Change[];
};

type Since = {
	changes: Change[];
	head_seq: number;
	min_retained_seq: number | null;
	has_more: boolean;
};

type Pending = {
	workspace_id: string;
	published_seq: number;
	last_seq: number;
};

/** Mirrors REALTIME_CHANGE_TYPES in packages/realtime/src/v2/contract.ts (RT-0). */
const CHANGE_TYPES = [
	"message.created",
	"message.status",
	"message.updated",
	"conversation.created",
	"conversation.updated",
	"conversation.deleted",
	"draft.changed",
	"channel.rotated",
];

const TABLES = [
	"realtime_capture_settings",
	"realtime_changes",
	"realtime_publish_cursors",
	"realtime_workspace_state",
];

const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CHANNEL_KEY = /^[0-9a-f]{16}$/;
const DENIED = /permission denied/i;
const ISO_SQL = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

const pool = createPool(20);
const service = createRestClient("service_role");
const seeded: SeededWorkspace[] = [];
const users: string[] = [];

const range = (from: number, to: number) =>
	Array.from({ length: to - from + 1 }, (_, index) => from + index);

/** Small deterministic PRNG (mulberry32) so the crash schedule is reproducible. */
const prng = (seed: number) => {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
};

const setCapture = async (enabled: boolean) => {
	await pool.query(
		"update public.realtime_capture_settings set enabled = $1, updated_at = now() where id",
		[enabled],
	);
};

/** Seeds with capture off (no conversation.created row), then sets the switch. */
const freshWorkspace = async (capture: boolean) => {
	await setCapture(false);
	const ws = await seedWorkspace(pool);
	seeded.push(ws);
	await setCapture(capture);
	return ws;
};

const changeRows = async (workspaceId: string) =>
	(
		await pool.query<ChangeRow>(
			`select seq::int as seq, type, conversation_id, entity_id, fields
			 from public.realtime_changes where workspace_id = $1 order by seq`,
			[workspaceId],
		)
	).rows;

const stateRow = async (workspaceId: string) =>
	(
		await pool.query<{
			last_seq: number;
			channel_key: string;
			previous_channel_key: string | null;
		}>(
			`select last_seq::int as last_seq, channel_key, previous_channel_key
			 from public.realtime_workspace_state where workspace_id = $1`,
			[workspaceId],
		)
	).rows[0];

const cursorRow = async (workspaceId: string) =>
	(
		await pool.query<{
			published_seq: number;
			lease_owner: string | null;
			lease_until: Date | null;
		}>(
			`select published_seq::int as published_seq, lease_owner, lease_until
			 from public.realtime_publish_cursors where workspace_id = $1`,
			[workspaceId],
		)
	).rows[0];

const rpc = async <T>(fn: string, args: Record<string, unknown>) => {
	const result = await service.rpc(fn as never, args as never);
	if (result.error) throw new Error(`${fn}: ${result.error.message}`);
	return result.data as T;
};

const claim = (workspaceId: string, owner: string, extra = {}) =>
	rpc<Claim>("realtime_claim_publish_batch", {
		p_workspace_id: workspaceId,
		p_owner: owner,
		...extra,
	});

const complete = (workspaceId: string, owner: string, seq: number) =>
	rpc<number>("realtime_complete_publish", {
		p_workspace_id: workspaceId,
		p_owner: owner,
		p_published_seq: seq,
	});

const release = (workspaceId: string, owner: string) =>
	rpc<boolean>("realtime_release_publish", {
		p_workspace_id: workspaceId,
		p_owner: owner,
	});

const ensureState = (workspaceId: string) =>
	rpc<{ channel_key: string; last_seq: number }>(
		"realtime_ensure_workspace_state",
		{ p_workspace_id: workspaceId },
	);

const since = (workspaceId: string, after: number, limit?: number) =>
	rpc<Since>("realtime_changes_since", {
		p_workspace_id: workspaceId,
		p_after: after,
		...(limit === undefined ? {} : { p_limit: limit }),
	});

/** `tag` lands in pg_stat_activity.query (a SQL comment) for waitForLockWaiter. */
const insertMessage = async (db: Db, ws: SeededWorkspace, tag = "rt1") =>
	(
		await db.query<{ id: string }>(
			`insert into public.messages /* ${tag} */
			   (workspace_id, conversation_id, channel_id, contact_id, direction, status, body, payload)
			 values ($1, $2, $3, $4, 'outbound', 'queued', 'synthetic body', '{"operatorNote":"keep-me"}'::jsonb)
			 returning id`,
			[ws.workspaceId, ws.conversationId, ws.channelId, ws.contactId],
		)
	).rows[0].id;

const insertDraft = async (db: Db, ws: SeededWorkspace, status = "pending") =>
	(
		await db.query<{ id: string }>(
			`insert into public.message_drafts (workspace_id, conversation_id, source, content, status)
			 values ($1, $2, 'human', 'synthetic draft body', $3) returning id`,
			[ws.workspaceId, ws.conversationId, status],
		)
	).rows[0].id;

const insertConversation = async (db: Db, ws: SeededWorkspace) =>
	(
		await db.query<{ id: string }>(
			`insert into public.conversations (workspace_id, channel_id, contact_id, subject)
			 values ($1, $2, $3, 'synthetic subject') returning id`,
			[ws.workspaceId, ws.channelId, ws.contactId],
		)
	).rows[0].id;

const createUser = async () => {
	const userId = randomUUID();
	await pool.query(
		"insert into auth.users (id, aud, role, email) values ($1, 'authenticated', 'authenticated', $2)",
		[userId, `rt1-${userId.slice(0, 8)}@example.invalid`],
	);
	users.push(userId);
	return userId;
};

const addMember = async (workspaceId: string) => {
	const userId = await createUser();
	await pool.query(
		"insert into public.workspace_members (workspace_id, user_id, first_name) values ($1, $2, 'Synthetic')",
		[workspaceId, userId],
	);
	return userId;
};

const removeMember = (workspaceId: string, userId: string) =>
	pool.query(
		"delete from public.workspace_members where workspace_id = $1 and user_id = $2",
		[workspaceId, userId],
	);

/** Never leaves an open transaction on a pooled connection. */
const destroy = (...clients: pg.PoolClient[]) => {
	for (const client of clients) client.release(true);
};

const settle = (promise: Promise<unknown>) =>
	promise.then(
		() => "ok",
		(error: Error) => error.message,
	);

beforeAll(async () => {
	const ready = await pool.query<{ fn: string | null }>(
		"select to_regprocedure('public.realtime_claim_publish_batch(uuid,text,integer,integer)')::text as fn",
	);
	expect(
		ready.rows[0].fn,
		"realtime change capture migration replayed",
	).not.toBeNull();
});

afterAll(async () => {
	await setCapture(false).catch(() => undefined);
	for (const ws of seeded) await dropWorkspace(pool, ws.workspaceId);
	if (users.length > 0) {
		await pool.query("delete from auth.users where id = any($1::uuid[])", [
			users,
		]);
	}
	await pool.end();
});

describe("capture switch", () => {
	it("off (the default): no change row and no counter row for any captured write", async () => {
		const settings = await pool.query(
			"select count(*)::int as n from public.realtime_capture_settings",
		);
		expect(settings.rows[0].n).toBe(1);
		const ws = await freshWorkspace(false);
		const messageId = await insertMessage(pool, ws);
		await pool.query(
			"update public.messages set status = 'sent', body = 'synthetic edit', payload = '{}'::jsonb where id = $1",
			[messageId],
		);
		const conversationId = await insertConversation(pool, ws);
		await pool.query(
			"update public.conversations set unread_count = 3, status = 'waiting' where id = $1",
			[conversationId],
		);
		const draftId = await insertDraft(pool, ws);
		await pool.query(
			"update public.message_drafts set status = 'rejected' where id = $1",
			[draftId],
		);
		await pool.query("delete from public.message_drafts where id = $1", [
			draftId,
		]);
		await pool.query("delete from public.conversations where id = $1", [
			conversationId,
		]);
		await removeMember(ws.workspaceId, await addMember(ws.workspaceId));

		expect(await changeRows(ws.workspaceId)).toEqual([]);
		expect(await stateRow(ws.workspaceId)).toBeUndefined();
	});

	it("realtime_ensure_workspace_state is not gated, is idempotent, and capture continues from it", async () => {
		const ws = await freshWorkspace(false);
		const first = await ensureState(ws.workspaceId);
		expect(first.channel_key).toMatch(CHANNEL_KEY);
		expect(first.last_seq).toBe(0);
		expect(await ensureState(ws.workspaceId)).toEqual(first);
		// Capture off: removing a member still rotates the key (revocation does not
		// depend on the switch), but allocates no seq and records no change.
		await removeMember(ws.workspaceId, await addMember(ws.workspaceId));
		const rotated = await stateRow(ws.workspaceId);
		expect(rotated.channel_key).toMatch(CHANNEL_KEY);
		expect(rotated.channel_key).not.toBe(first.channel_key);
		expect(rotated).toMatchObject({
			last_seq: 0,
			previous_channel_key: first.channel_key,
		});
		expect(await changeRows(ws.workspaceId)).toEqual([]);
		expect(await ensureState(ws.workspaceId)).toEqual({
			channel_key: rotated.channel_key,
			last_seq: 0,
		});

		await setCapture(true);
		const messageId = await insertMessage(pool, ws);
		expect(
			(await changeRows(ws.workspaceId)).map((row) => [row.seq, row.entity_id]),
		).toEqual([[1, messageId]]);
		expect(await stateRow(ws.workspaceId)).toMatchObject({
			last_seq: 1,
			channel_key: rotated.channel_key,
		});
	});

	it("capture off: deleting or re-pointing a member (user_id, workspace_id) still rotates an existing channel key, with no seq and no change row; no state row ⇒ none is created", async () => {
		const ws = await freshWorkspace(false);
		const other = await freshWorkspace(false);
		const before = await ensureState(ws.workspaceId);
		const stays = await addMember(ws.workspaceId);
		const leaves = await addMember(ws.workspaceId);
		const moves = await addMember(ws.workspaceId);
		const member = (sql: string, params: unknown[]) =>
			pool.query(`update public.workspace_members set ${sql}`, params);
		const expectRotatedFrom = async (previousKey: string) => {
			const state = await stateRow(ws.workspaceId);
			expect(state.channel_key).toMatch(CHANNEL_KEY);
			expect(state.channel_key).not.toBe(previousKey);
			expect(state).toMatchObject({
				last_seq: 0,
				previous_channel_key: previousKey,
			});
			return state.channel_key;
		};

		await member(
			"first_name = 'Renamed' where workspace_id = $1 and user_id = $2",
			[ws.workspaceId, stays],
		);
		expect(await stateRow(ws.workspaceId)).toEqual({
			last_seq: 0,
			channel_key: before.channel_key,
			previous_channel_key: null,
		});

		await removeMember(ws.workspaceId, leaves);
		const afterDelete = await expectRotatedFrom(before.channel_key);
		await member("user_id = $3 where workspace_id = $1 and user_id = $2", [
			ws.workspaceId,
			stays,
			await createUser(),
		]);
		const afterUser = await expectRotatedFrom(afterDelete);
		await member("workspace_id = $3 where workspace_id = $1 and user_id = $2", [
			ws.workspaceId,
			moves,
			other.workspaceId,
		]);
		await expectRotatedFrom(afterUser);

		expect(await changeRows(ws.workspaceId)).toEqual([]);
		expect(await stateRow(other.workspaceId)).toBeUndefined();
		expect(await changeRows(other.workspaceId)).toEqual([]);
	});

	it("documented caveat (migration header): DDL after DML on a captured table in one transaction needs `set constraints all immediate` first, even with capture off", async () => {
		const ws = await freshWorkspace(false);
		const client = await pool.connect();
		const ddl =
			"alter table public.message_drafts add column rt1_caveat_probe integer";
		try {
			await client.query("begin");
			await client.query("set local lock_timeout = '5s'");
			await insertDraft(client, ws);
			expect(await settle(client.query(ddl))).toMatch(/pending trigger events/);
			await client.query("rollback");

			await client.query("begin");
			await client.query("set local lock_timeout = '5s'");
			await insertDraft(client, ws);
			await client.query("set constraints all immediate");
			expect(await settle(client.query(ddl))).toBe("ok");
			await client.query("rollback");
		} finally {
			destroy(client);
		}
	});
});

describe("captured writes (capture on)", () => {
	it("messages: one row per insert, status, error code, body or payload change; none for other columns", async () => {
		const ws = await freshWorkspace(true);
		const id = await insertMessage(pool, ws);
		const update = (set: string) =>
			pool.query(`update public.messages set ${set} where id = $1`, [id]);
		await update("status = 'sent'");
		await update("error_code = '131047'");
		await update("body = 'synthetic edit'");
		await update(`payload = payload || '{"edited":true}'::jsonb`);
		await update("status = 'sent'");
		await update("media_caption = 'synthetic caption'");
		await update("updated_at = now() + interval '1 second'");

		const createdAt = (
			await pool.query<{ at: string }>(
				`select to_char(created_at at time zone 'UTC', ${ISO_SQL}) as at from public.messages where id = $1`,
				[id],
			)
		).rows[0].at;
		const row = (
			seq: number,
			type: string,
			fields: Record<string, unknown>,
		) => ({
			seq,
			type,
			conversation_id: ws.conversationId,
			entity_id: id,
			fields,
		});
		expect(await changeRows(ws.workspaceId)).toEqual([
			row(1, "message.created", {
				direction: "outbound",
				status: "queued",
				createdAt,
			}),
			row(2, "message.status", { status: "sent", errorCode: null }),
			row(3, "message.status", { status: "sent", errorCode: "131047" }),
			row(4, "message.updated", { status: "sent", errorCode: "131047" }),
			row(5, "message.updated", { status: "sent", errorCode: "131047" }),
		]);
		expect(createdAt).toMatch(ISO_MS);
		expect(await stateRow(ws.workspaceId)).toMatchObject({ last_seq: 5 });
	});

	it("conversations: created, updated with the changed column names, deleted; updated_at-only and no-op updates give nothing", async () => {
		const ws = await freshWorkspace(true);
		const id = await insertConversation(pool, ws);
		const update = (set: string) =>
			pool.query(`update public.conversations set ${set} where id = $1`, [id]);
		await update("updated_at = now() + interval '1 minute'");
		await update("status = status");
		await update("unread_count = 2, needs_human = true");
		await update("subject = 'synthetic subject edit'");
		const lastMessageAt = (
			await pool.query<{ at: string }>(
				`select to_char(last_message_at at time zone 'UTC', ${ISO_SQL}) as at from public.conversations where id = $1`,
				[id],
			)
		).rows[0].at;
		await pool.query("delete from public.conversations where id = $1", [id]);

		const rows = await changeRows(ws.workspaceId);
		expect(
			rows.map((row) => [
				row.seq,
				row.type,
				row.conversation_id,
				row.entity_id,
			]),
		).toEqual([
			[1, "conversation.created", id, id],
			[2, "conversation.updated", id, id],
			[3, "conversation.updated", id, id],
			[4, "conversation.deleted", id, id],
		]);
		expect(rows[0].fields).toEqual({ status: "open" });
		expect(rows[1].fields).toEqual({
			status: "open",
			assigneeUserId: null,
			unreadCount: 2,
			lastMessageAt,
			needsHuman: true,
			changed: ["needs_human", "unread_count"],
		});
		expect(rows[2].fields).toMatchObject({ changed: ["subject"] });
		expect(rows[3].fields).toEqual({ status: "open" });
	});

	it("message_drafts: insert, update and delete each give draft.changed; a no-op update gives nothing", async () => {
		const ws = await freshWorkspace(true);
		const id = await insertDraft(pool, ws);
		await pool.query(
			"update public.message_drafts set status = 'rejected', rejected_reason = 'synthetic reason' where id = $1",
			[id],
		);
		await pool.query(
			"update public.message_drafts set status = status where id = $1",
			[id],
		);
		await pool.query("delete from public.message_drafts where id = $1", [id]);
		const row = (seq: number, status: string) => ({
			seq,
			type: "draft.changed",
			conversation_id: ws.conversationId,
			entity_id: id,
			fields: { status },
		});
		expect(await changeRows(ws.workspaceId)).toEqual([
			row(1, "pending"),
			row(2, "rejected"),
			row(3, "rejected"),
		]);
	});

	it("removing (or re-pointing) a member rotates the channel key and records channel.rotated; no realtime state ⇒ nothing", async () => {
		const ws = await freshWorkspace(true);
		const before = await ensureState(ws.workspaceId);
		const stays = await addMember(ws.workspaceId);
		const leaves = await addMember(ws.workspaceId);
		await pool.query(
			"update public.workspace_members set first_name = 'Renamed' where workspace_id = $1 and user_id = $2",
			[ws.workspaceId, stays],
		);
		expect(await changeRows(ws.workspaceId)).toEqual([]);

		await removeMember(ws.workspaceId, leaves);
		const rotated = await stateRow(ws.workspaceId);
		expect(rotated.channel_key).toMatch(CHANNEL_KEY);
		expect(rotated.channel_key).not.toBe(before.channel_key);
		expect(rotated.previous_channel_key).toBe(before.channel_key);
		expect(await changeRows(ws.workspaceId)).toEqual([
			{
				seq: 1,
				type: "channel.rotated",
				conversation_id: null,
				entity_id: null,
				fields: {},
			},
		]);

		const replacement = await createUser();
		await pool.query(
			"update public.workspace_members set user_id = $3 where workspace_id = $1 and user_id = $2",
			[ws.workspaceId, stays, replacement],
		);
		const again = await stateRow(ws.workspaceId);
		expect(again.previous_channel_key).toBe(rotated.channel_key);
		expect(again.channel_key).not.toBe(rotated.channel_key);
		expect(again.last_seq).toBe(2);

		const plain = await freshWorkspace(true);
		await removeMember(plain.workspaceId, await addMember(plain.workspaceId));
		expect(await stateRow(plain.workspaceId)).toBeUndefined();
		expect(await changeRows(plain.workspaceId)).toEqual([]);
	});

	it("errorCode keeps only code-shaped values (^[A-Za-z0-9_.:-]{1,64}$): free text, over-long, empty or multi-line error codes become null", async () => {
		const ws = await freshWorkspace(true);
		const id = await insertMessage(pool, ws);
		const kept = [
			"131047",
			"whatsapp:131047",
			"E.rate_limit-1",
			"x".repeat(64),
		];
		const nulled = [
			"x".repeat(65),
			"Provider said: synthetic failure for +15550100",
			"131047\n",
			"line\nbreak",
			"tab	here",
			"naïve",
			"",
			null,
		];
		for (const code of [...kept, ...nulled]) {
			await pool.query(
				"update public.messages set error_code = $2 where id = $1",
				[id, code],
			);
		}
		const rows = await changeRows(ws.workspaceId);
		expect(rows.slice(1).map((row) => [row.type, row.fields])).toEqual(
			[...kept, ...nulled.map(() => null)].map((errorCode) => [
				"message.status",
				{ status: "queued", errorCode },
			]),
		);
	});

	it("created_at (and the C2 `at`) is the capture time at COMMIT, not the writer's transaction start: created_at order = seq order, min-age counts from commit", async () => {
		const clock = async (db: Db) =>
			(await db.query<{ t: string }>("select clock_timestamp()::text as t"))
				.rows[0].t;
		const ws = await freshWorkspace(true);
		const early = await pool.connect();
		const late = await pool.connect();
		let beforeCommit = "";
		let afterCommit = "";
		try {
			await early.query("begin");
			const earlyId = await insertMessage(early, ws);
			await late.query("begin");
			const lateId = await insertMessage(late, ws);
			await late.query("commit");
			// The early writer commits last, 1.2 s after it began.
			await early.query("select pg_sleep(1.2)");
			beforeCommit = await clock(early);
			await early.query("commit");
			afterCommit = await clock(pool);
			expect(
				(await changeRows(ws.workspaceId)).map((row) => [
					row.seq,
					row.entity_id,
				]),
			).toEqual([
				[1, lateId],
				[2, earlyId],
			]);
		} finally {
			destroy(early, late);
		}
		const timing = (
			await pool.query<{
				seq: number;
				after_previous: boolean | null;
				in_commit_window: boolean;
				at: string;
				before_at: string;
			}>(
				`select seq::int as seq,
				        created_at > lag(created_at) over (order by seq) as after_previous,
				        created_at between $2::timestamptz and $3::timestamptz as in_commit_window,
				        to_char(created_at at time zone 'UTC', ${ISO_SQL}) as at,
				        to_char($2::timestamptz at time zone 'UTC', ${ISO_SQL}) as before_at
				 from public.realtime_changes where workspace_id = $1 order by seq`,
				[ws.workspaceId, beforeCommit, afterCommit],
			)
		).rows;
		expect(timing.map((row) => [row.seq, row.after_previous])).toEqual([
			[1, null],
			[2, true],
		]);
		expect(timing[1].in_commit_window).toBe(true);
		const changes = (await since(ws.workspaceId, 0)).changes;
		expect(changes.map((change) => change.at)).toEqual(
			timing.map((row) => row.at),
		);
		expect(changes[1].at >= timing[1].before_at).toBe(true);

		// A change committed just now is not min-age old, however long its
		// transaction ran.
		const slow = await freshWorkspace(true);
		const writer = await pool.connect();
		try {
			await writer.query("begin");
			await insertMessage(writer, slow);
			await writer.query("select pg_sleep(1.2)");
			await writer.query("commit");
		} finally {
			destroy(writer);
		}
		const pending = async (minAge: number) =>
			(
				await rpc<Pending[]>("realtime_pending_workspaces", {
					p_min_age_seconds: minAge,
					p_limit: 1000,
				})
			).filter((row) => row.workspace_id === slow.workspaceId);
		expect(await pending(1)).toEqual([]);
		expect(await pending(0)).toHaveLength(1);
	});

	it("fields carry ids, enums, counters, timestamps and column names only: never bodies, subjects, payloads, names or phone numbers", async () => {
		const ws = await freshWorkspace(true);
		const messageId = await insertMessage(pool, ws);
		await pool.query(
			`update public.messages set body = 'synthetic private body', payload = '{"text":"synthetic payload text"}'::jsonb where id = $1`,
			[messageId],
		);
		await pool.query(
			`update public.conversations
			 set subject = 'synthetic subject', metadata = '{"note":"synthetic metadata"}'::jsonb, tags = array['synthetic-tag']
			 where id = $1`,
			[ws.conversationId],
		);
		const draftId = await insertDraft(pool, ws);
		await pool.query(
			"update public.message_drafts set content = 'synthetic draft edit' where id = $1",
			[draftId],
		);
		await removeMember(ws.workspaceId, await addMember(ws.workspaceId));

		const rows = await changeRows(ws.workspaceId);
		expect(rows.map((row) => row.type)).toEqual([
			"message.created",
			"message.updated",
			"conversation.updated",
			"draft.changed",
			"draft.changed",
			"channel.rotated",
		]);
		const phones = (
			await pool.query<{ phone: string }>(
				`select phone_e164 as phone from public.contacts where id = $1
				 union all select phone_number_e164 from public.channels where id = $2`,
				[ws.contactId, ws.channelId],
			)
		).rows.map((row) => row.phone);
		expect(phones).toHaveLength(2);
		const allowed = new Set([
			"direction",
			"status",
			"createdAt",
			"errorCode",
			"assigneeUserId",
			"unreadCount",
			"lastMessageAt",
			"needsHuman",
			"changed",
		]);
		for (const row of rows) {
			for (const key of Object.keys(row.fields)) {
				expect(allowed.has(key), `${row.type} field ${key}`).toBe(true);
			}
			const text = JSON.stringify(row.fields);
			expect(text).not.toMatch(/synthetic|keep-me/i);
			for (const phone of phones) expect(text).not.toContain(phone);
		}
		expect(rows[2].fields.changed).toEqual(["metadata", "subject", "tags"]);
	});
});

describe("seq allocation", () => {
	it("is dense per workspace, independent across workspaces, and in statement order within a transaction", async () => {
		const a = await freshWorkspace(true);
		const b = await freshWorkspace(true);
		for (let i = 0; i < 4; i++) {
			await insertMessage(pool, a);
			await insertMessage(pool, b);
			await pool.query(
				"update public.conversations set unread_count = unread_count + 1 where id = $1",
				[a.conversationId],
			);
		}
		const client = await pool.connect();
		let messageId = "";
		try {
			await client.query("begin");
			messageId = await insertMessage(client, a);
			await client.query(
				"update public.messages set status = 'sent' where id = $1",
				[messageId],
			);
			await client.query("commit");
		} finally {
			destroy(client);
		}
		const rowsA = await changeRows(a.workspaceId);
		expect(rowsA.map((row) => row.seq)).toEqual(range(1, 10));
		expect(rowsA.slice(8).map((row) => [row.type, row.entity_id])).toEqual([
			["message.created", messageId],
			["message.status", messageId],
		]);
		expect((await changeRows(b.workspaceId)).map((row) => row.seq)).toEqual(
			range(1, 4),
		);
		expect(await stateRow(a.workspaceId)).toMatchObject({ last_seq: 10 });
		expect(await stateRow(b.workspaceId)).toMatchObject({ last_seq: 4 });
	});

	it("a rolled-back write leaves no gap, even after its seq was allocated", async () => {
		const ws = await freshWorkspace(true);
		const client = await pool.connect();
		try {
			await client.query("begin");
			await insertMessage(client, ws);
			// Fire the deferred capture now: seq 1 is allocated inside the transaction.
			await client.query("set constraints all immediate");
			const inside = await client.query<{ n: number }>(
				"select last_seq::int as n from public.realtime_workspace_state where workspace_id = $1",
				[ws.workspaceId],
			);
			expect(inside.rows[0].n).toBe(1);
			await client.query("rollback");
		} finally {
			destroy(client);
		}
		const kept = await insertMessage(pool, ws);
		expect(
			(await changeRows(ws.workspaceId)).map((row) => [row.seq, row.entity_id]),
		).toEqual([[1, kept]]);
		expect(await stateRow(ws.workspaceId)).toMatchObject({ last_seq: 1 });
	});

	it("a commit waits while another transaction holds the counter row: seq order = commit order, no reader sees a gap", async () => {
		const ws = await freshWorkspace(true);
		// The counter row already exists (committed), so only its row lock can order the writers.
		const seedId = await insertMessage(pool, ws);
		const first = await pool.connect();
		const second = await pool.connect();
		try {
			for (const client of [first, second]) {
				await client.query("begin");
				await client.query("set local lock_timeout = '5s'");
			}
			const firstId = await insertMessage(first, ws);
			// Fire the deferred capture now: seq 2 is allocated, the counter row stays locked.
			await first.query("set constraints all immediate");
			const secondId = await insertMessage(second, ws);
			const secondCommit = settle(
				second.query("commit /* rt1-second-commit */"),
			);
			await waitForLockWaiter(pool, "rt1-second-commit");
			expect(await since(ws.workspaceId, 1)).toMatchObject({
				changes: [],
				head_seq: 1,
			});
			await first.query("commit");
			expect(await secondCommit).toBe("ok");
			expect(
				(await changeRows(ws.workspaceId)).map((row) => [
					row.seq,
					row.entity_id,
				]),
			).toEqual([
				[1, seedId],
				[2, firstId],
				[3, secondId],
			]);
		} finally {
			destroy(first, second);
		}
	});

	it("follows commit order, not write order", async () => {
		const ws = await freshWorkspace(true);
		const early = await pool.connect();
		const late = await pool.connect();
		try {
			for (const client of [early, late]) {
				await client.query("begin");
				await client.query("set local lock_timeout = '5s'");
			}
			const earlyId = await insertMessage(early, ws);
			const lateId = await insertMessage(late, ws);
			await late.query("commit");
			await early.query("commit");
			expect(
				(await changeRows(ws.workspaceId)).map((row) => [
					row.seq,
					row.entity_id,
				]),
			).toEqual([
				[1, lateId],
				[2, earlyId],
			]);
		} finally {
			destroy(early, late);
		}
	});

	it("opposite-order writers in one workspace do not deadlock: the counter row is the last lock, taken at commit", async () => {
		const ws = await freshWorkspace(true);
		const sender = await pool.connect();
		const webhook = await pool.connect();
		try {
			for (const client of [sender, webhook]) {
				await client.query("begin");
				await client.query("set local lock_timeout = '5s'");
			}
			const messageId = await insertMessage(sender, ws);
			await webhook.query(
				"update public.conversations set unread_count = unread_count + 1 where id = $1",
				[ws.conversationId],
			);
			const senderUpdate = settle(
				sender.query(
					"update public.conversations /* rt1-sender-update */ set needs_human = true where id = $1",
					[ws.conversationId],
				),
			);
			await waitForLockWaiter(pool, "rt1-sender-update");
			await webhook.query("commit");
			expect(await senderUpdate).toBe("ok");
			await sender.query("commit");
			expect(
				(await changeRows(ws.workspaceId)).map((row) => [
					row.seq,
					row.type,
					row.entity_id,
				]),
			).toEqual([
				[1, "conversation.updated", ws.conversationId],
				[2, "message.created", messageId],
				[3, "conversation.updated", ws.conversationId],
			]);
		} finally {
			destroy(sender, webhook);
		}
	});

	it("crash injection: concurrent message/status/assignment/draft transactions with rollbacks, failed statements and killed backends ⇒ exactly one row per committed change", async () => {
		const workers = 4;
		const transactionsPerWorker = 15;
		const ws = await freshWorkspace(false);
		const fixtures: { messageId: string; draftId: string }[] = [];
		for (let w = 0; w < workers; w++) {
			fixtures.push({
				messageId: await insertMessage(pool, ws),
				draftId: await insertDraft(pool, ws, "rejected"),
			});
		}
		const assignee = await createUser();
		await setCapture(true);

		const random = prng(1102);
		const expected: string[] = [];
		const outcomes = { commit: 0, rollback: 0, error: 0, kill: 0 };
		const kinds = [
			"message",
			"status",
			"conversation",
			"assignment",
			"draft",
		] as const;

		const runWorker = async (w: number) => {
			const fixture = fixtures[w];
			for (let t = 0; t < transactionsPerWorker; t++) {
				// A fixed kind order keeps row locks ordered (no application deadlock).
				let chosen = kinds.filter(() => random() < 0.5);
				if (chosen.length === 0) chosen = [kinds[t % kinds.length]];
				const roll = random();
				const outcome =
					roll < 0.55
						? "commit"
						: roll < 0.7
							? "rollback"
							: roll < 0.85
								? "error"
								: "kill";
				const client = await pool.connect();
				const ignore = () => undefined;
				client.on("error", ignore);
				const produced: string[] = [];
				try {
					await client.query("begin");
					for (const kind of chosen) {
						if (kind === "message") {
							produced.push(
								`message.created:${await insertMessage(client, ws)}`,
							);
						} else if (kind === "status") {
							// Always a real status change (sent <-> delivered), whatever committed before.
							await client.query(
								`update public.messages
								 set status = (case when status = 'sent' then 'delivered' else 'sent' end)::public.message_status,
								     error_code = $2
								 where id = $1`,
								[fixture.messageId, `e-${w}-${t}`],
							);
							produced.push(`message.status:${fixture.messageId}`);
						} else if (kind === "conversation") {
							await client.query(
								"update public.conversations set unread_count = unread_count + 1 where id = $1",
								[ws.conversationId],
							);
							produced.push(`conversation.updated:${ws.conversationId}`);
						} else if (kind === "assignment") {
							await client.query(
								`update public.conversations
								 set assignee_user_id = case when assignee_user_id is null then $2::uuid end
								 where id = $1`,
								[ws.conversationId, assignee],
							);
							produced.push(`conversation.updated:${ws.conversationId}`);
						} else {
							await client.query(
								"update public.message_drafts set metadata = jsonb_build_object('n', $2::text) where id = $1",
								[fixture.draftId, `${w}-${t}`],
							);
							produced.push(`draft.changed:${fixture.draftId}`);
						}
					}
					if (outcome === "commit") {
						await client.query("commit");
						expected.push(...produced);
					} else if (outcome === "rollback") {
						await client.query("rollback");
					} else if (outcome === "error") {
						await client.query("select 1 / 0").catch(ignore);
						await client.query("commit");
					} else {
						const pid = (
							await client.query<{ pid: number }>(
								"select pg_backend_pid() as pid",
							)
						).rows[0].pid;
						await pool.query("select pg_terminate_backend($1)", [pid]);
						await client.query("commit").catch(ignore);
					}
					outcomes[outcome] += 1;
				} finally {
					client.removeListener("error", ignore);
					client.release(true);
				}
			}
		};
		await Promise.all(range(0, workers - 1).map(runWorker));

		expect(outcomes.commit).toBeGreaterThan(10);
		expect(outcomes.rollback + outcomes.error).toBeGreaterThan(3);
		expect(outcomes.kill).toBeGreaterThan(1);
		const rows = await changeRows(ws.workspaceId);
		expect(rows.map((row) => row.seq)).toEqual(range(1, expected.length));
		expect(rows.map((row) => `${row.type}:${row.entity_id}`).sort()).toEqual(
			[...expected].sort(),
		);
		expect(await stateRow(ws.workspaceId)).toMatchObject({
			last_seq: expected.length,
		});
	});

	it("deleting a workspace with capture on succeeds and removes its realtime rows", async () => {
		const ws = await freshWorkspace(true);
		await insertMessage(pool, ws);
		await insertDraft(pool, ws);
		await addMember(ws.workspaceId);
		await claim(ws.workspaceId, "rt1-relay");
		await dropWorkspace(pool, ws.workspaceId);
		const left = await pool.query(
			`select (select count(*) from public.realtime_changes where workspace_id = $1)::int as changes,
			        (select count(*) from public.realtime_workspace_state where workspace_id = $1)::int as states,
			        (select count(*) from public.realtime_publish_cursors where workspace_id = $1)::int as cursors`,
			[ws.workspaceId],
		);
		expect(left.rows[0]).toEqual({ changes: 0, states: 0, cursors: 0 });
	});
});

describe("relay RPCs (service_role through PostgREST)", () => {
	it("lease: one owner at a time, re-entrant; a wrong owner cannot complete or release; the cursor never passes last_seq or moves back", async () => {
		const ws = await freshWorkspace(true);
		for (let i = 0; i < 3; i++) await insertMessage(pool, ws);
		const key = (await stateRow(ws.workspaceId)).channel_key;

		const a = await claim(ws.workspaceId, "relay-a", { p_limit: 2 });
		expect(a).toMatchObject({
			acquired: true,
			published_seq: 0,
			last_seq: 3,
			channel_key: key,
			previous_channel_key: null,
		});
		expect(a.changes.map((change) => change.seq)).toEqual([1, 2]);
		expect(await claim(ws.workspaceId, "relay-b")).toEqual({
			acquired: false,
			published_seq: 0,
			last_seq: 3,
			channel_key: key,
			previous_channel_key: null,
			changes: [],
		});
		expect(await complete(ws.workspaceId, "relay-b", 3)).toBe(-1);
		expect(await release(ws.workspaceId, "relay-b")).toBe(false);
		expect(await cursorRow(ws.workspaceId)).toMatchObject({
			published_seq: 0,
			lease_owner: "relay-a",
		});

		expect((await claim(ws.workspaceId, "relay-a")).acquired).toBe(true);
		expect(await complete(ws.workspaceId, "relay-a", 2)).toBe(2);
		expect(await cursorRow(ws.workspaceId)).toEqual({
			published_seq: 2,
			lease_owner: null,
			lease_until: null,
		});

		const b = await claim(ws.workspaceId, "relay-b");
		expect(b).toMatchObject({ acquired: true, published_seq: 2 });
		expect(b.changes.map((change) => change.seq)).toEqual([3]);
		expect(await complete(ws.workspaceId, "relay-b", 99)).toBe(3);
		expect(await complete(ws.workspaceId, "relay-b", 3)).toBe(-1);

		expect(await claim(ws.workspaceId, "relay-a")).toMatchObject({
			acquired: true,
			published_seq: 3,
			changes: [],
		});
		expect(await complete(ws.workspaceId, "relay-a", 1)).toBe(3);
		expect((await claim(ws.workspaceId, "relay-a")).acquired).toBe(true);
		expect(await release(ws.workspaceId, "relay-a")).toBe(true);
		expect(await cursorRow(ws.workspaceId)).toEqual({
			published_seq: 3,
			lease_owner: null,
			lease_until: null,
		});

		await expect(claim(ws.workspaceId, " ")).rejects.toThrow(/p_owner/);
		await expect(
			rpc("realtime_complete_publish", {
				p_workspace_id: ws.workspaceId,
				p_owner: "relay-a",
				p_published_seq: null,
			}),
		).rejects.toThrow(/p_published_seq/);
	});

	it("an expired lease passes to the next claimer and the old owner can no longer complete", async () => {
		const ws = await freshWorkspace(true);
		await insertMessage(pool, ws);
		expect((await claim(ws.workspaceId, "relay-a")).acquired).toBe(true);
		await pool.query(
			"update public.realtime_publish_cursors set lease_until = now() - interval '1 second' where workspace_id = $1",
			[ws.workspaceId],
		);
		const b = await claim(ws.workspaceId, "relay-b");
		expect(b).toMatchObject({ acquired: true, published_seq: 0 });
		expect(b.changes.map((change) => change.seq)).toEqual([1]);
		expect(await complete(ws.workspaceId, "relay-a", 1)).toBe(-1);
		expect(await cursorRow(ws.workspaceId)).toMatchObject({
			published_seq: 0,
			lease_owner: "relay-b",
		});
		expect(await complete(ws.workspaceId, "relay-b", 1)).toBe(1);
	});

	it("claim clamps the batch to 1..500 rows and the lease to 1..60 seconds", async () => {
		const ws = await freshWorkspace(false);
		await ensureState(ws.workspaceId);
		await pool.query(
			`insert into public.realtime_changes (workspace_id, seq, type, conversation_id, entity_id)
			 select $1, g, 'conversation.updated', $2, $2 from generate_series(1, 502) as g`,
			[ws.workspaceId, ws.conversationId],
		);
		await pool.query(
			"update public.realtime_workspace_state set last_seq = 502 where workspace_id = $1",
			[ws.workspaceId],
		);
		const leaseSeconds = async () =>
			(
				await pool.query<{ s: number }>(
					`select extract(epoch from lease_until - updated_at)::float8 as s
					 from public.realtime_publish_cursors where workspace_id = $1`,
					[ws.workspaceId],
				)
			).rows[0].s;

		const big = await claim(ws.workspaceId, "relay-a", {
			p_limit: 10_000,
			p_lease_seconds: 3600,
		});
		expect(big.changes).toHaveLength(500);
		expect(big.changes.at(-1)?.seq).toBe(500);
		expect(await leaseSeconds()).toBe(60);
		const small = await claim(ws.workspaceId, "relay-a", {
			p_limit: 0,
			p_lease_seconds: 0,
		});
		expect(small.changes.map((change) => change.seq)).toEqual([1]);
		expect(await leaseSeconds()).toBe(1);
		const defaults = await claim(ws.workspaceId, "relay-a");
		expect(defaults.changes).toHaveLength(500);
		expect(await leaseSeconds()).toBe(15);
	});

	it("pending workspaces: unpublished changes at least min-age old and no live lease", async () => {
		const ws = await freshWorkspace(true);
		await insertMessage(pool, ws);
		const pending = async (minAge?: number) =>
			(
				await rpc<Pending[]>("realtime_pending_workspaces", {
					...(minAge === undefined ? {} : { p_min_age_seconds: minAge }),
					p_limit: 1000,
				})
			).filter((row) => row.workspace_id === ws.workspaceId);
		const listed = (published: number, last: number) => [
			{
				workspace_id: ws.workspaceId,
				published_seq: published,
				last_seq: last,
			},
		];

		expect(await pending()).toEqual([]);
		expect(await pending(0)).toEqual(listed(0, 1));
		await pool.query(
			"update public.realtime_changes set created_at = created_at - interval '10 seconds' where workspace_id = $1",
			[ws.workspaceId],
		);
		expect(await pending()).toEqual(listed(0, 1));
		await claim(ws.workspaceId, "relay-a");
		expect(await pending()).toEqual([]);
		await pool.query(
			"update public.realtime_publish_cursors set lease_until = now() - interval '1 second' where workspace_id = $1",
			[ws.workspaceId],
		);
		expect(await pending()).toEqual(listed(0, 1));
		expect(await complete(ws.workspaceId, "relay-a", 1)).toBe(1);
		expect(await pending(0)).toEqual([]);
		await insertMessage(pool, ws);
		expect(await pending()).toEqual([]);
		expect(await pending(0)).toEqual(listed(1, 2));
	});

	it("changes_since pages in seq order with head_seq, min_retained_seq and has_more, in the C2 shape", async () => {
		const ws = await freshWorkspace(true);
		const messageId = await insertMessage(pool, ws);
		await pool.query(
			"update public.messages set status = 'sent' where id = $1",
			[messageId],
		);
		const draftId = await insertDraft(pool, ws);
		await pool.query(
			"update public.conversations set unread_count = 1 where id = $1",
			[ws.conversationId],
		);
		await removeMember(ws.workspaceId, await addMember(ws.workspaceId));

		const seqs = (page: Since) => page.changes.map((change) => change.seq);
		const first = await since(ws.workspaceId, 0, 2);
		expect(seqs(first)).toEqual([1, 2]);
		expect(first).toMatchObject({
			head_seq: 5,
			min_retained_seq: 1,
			has_more: true,
		});
		const second = await since(ws.workspaceId, 2, 2);
		expect(seqs(second)).toEqual([3, 4]);
		expect(second.has_more).toBe(true);
		const last = await since(ws.workspaceId, 4, 2);
		expect(seqs(last)).toEqual([5]);
		expect(last.has_more).toBe(false);
		expect(await since(ws.workspaceId, 5)).toEqual({
			changes: [],
			head_seq: 5,
			min_retained_seq: 1,
			has_more: false,
		});
		expect(seqs(await since(ws.workspaceId, 0, 0))).toEqual([1]);

		const all = (await since(ws.workspaceId, 0)).changes;
		for (const change of all) {
			expect(Object.keys(change).sort()).toEqual([
				"at",
				"fields",
				"ids",
				"seq",
				"type",
				"v",
			]);
			expect(change.v).toBe(2);
			expect(CHANGE_TYPES).toContain(change.type);
			expect(change.at).toMatch(ISO_MS);
		}
		const conversationId = ws.conversationId;
		expect(all.map((change) => [change.type, change.ids])).toEqual([
			["message.created", { conversationId, messageId }],
			["message.status", { conversationId, messageId }],
			["draft.changed", { conversationId, draftId }],
			["conversation.updated", { conversationId }],
			["channel.rotated", {}],
		]);
		expect(all[1].fields).toEqual({ status: "sent", errorCode: null });
		expect(all[4].fields).toEqual({});

		await pool.query(
			"update public.realtime_changes set created_at = now() - interval '30 days' where workspace_id = $1 and seq <= 2",
			[ws.workspaceId],
		);
		expect(
			await rpc<number>("realtime_prune_changes", { p_older_than: "29 days" }),
		).toBe(2);
		expect(await since(ws.workspaceId, 0)).toMatchObject({
			head_seq: 5,
			min_retained_seq: 3,
		});

		const empty = await freshWorkspace(false);
		expect(await since(empty.workspaceId, 0)).toEqual({
			changes: [],
			head_seq: 0,
			min_retained_seq: null,
			has_more: false,
		});
	});

	it("prune deletes changes older than the cutoff, oldest first, at most p_limit rows", async () => {
		const ws = await freshWorkspace(true);
		for (let i = 0; i < 4; i++) await insertMessage(pool, ws);
		await pool.query(
			`update public.realtime_changes set created_at = now() - make_interval(days => 400 - seq::int)
			 where workspace_id = $1 and seq <= 3`,
			[ws.workspaceId],
		);
		expect(
			await rpc<number>("realtime_prune_changes", {
				p_older_than: "7 days",
				p_limit: 2,
			}),
		).toBe(2);
		expect((await changeRows(ws.workspaceId)).map((row) => row.seq)).toEqual([
			3, 4,
		]);
		expect(await rpc<number>("realtime_prune_changes", {})).toBe(1);
		expect(await rpc<number>("realtime_prune_changes", {})).toBe(0);
		expect((await changeRows(ws.workspaceId)).map((row) => row.seq)).toEqual([
			4,
		]);
		expect(await stateRow(ws.workspaceId)).toMatchObject({ last_seq: 4 });
	});
});

describe("privileges", () => {
	const rpcCalls = (
		workspaceId: string,
	): [string, Record<string, unknown>][] => [
		[
			"realtime_claim_publish_batch",
			{ p_workspace_id: workspaceId, p_owner: "rt1-probe" },
		],
		[
			"realtime_complete_publish",
			{ p_workspace_id: workspaceId, p_owner: "rt1-probe", p_published_seq: 1 },
		],
		[
			"realtime_release_publish",
			{ p_workspace_id: workspaceId, p_owner: "rt1-probe" },
		],
		["realtime_pending_workspaces", {}],
		["realtime_changes_since", { p_workspace_id: workspaceId, p_after: 0 }],
		["realtime_ensure_workspace_state", { p_workspace_id: workspaceId }],
		["realtime_prune_changes", {}],
	];

	it("anon and authenticated are denied on every new table and RPC through PostgREST; service_role is allowed", async () => {
		const ws = await freshWorkspace(true);
		await insertMessage(pool, ws);
		const probes = [
			{
				table: "realtime_capture_settings",
				row: { id: true, enabled: true },
				filter: ["id", true],
			},
			{
				table: "realtime_workspace_state",
				row: { workspace_id: ws.workspaceId },
				filter: ["workspace_id", ws.workspaceId],
			},
			{
				table: "realtime_changes",
				row: { workspace_id: ws.workspaceId, seq: 99, type: "message.created" },
				filter: ["workspace_id", ws.workspaceId],
			},
			{
				table: "realtime_publish_cursors",
				row: { workspace_id: ws.workspaceId },
				filter: ["workspace_id", ws.workspaceId],
			},
		] as const;
		for (const role of ["anon", "authenticated"] as const) {
			const client = createRestClient(role, { sub: randomUUID() });
			for (const { table, row, filter } of probes) {
				const from = () => client.from(table as never);
				const results = {
					select: await from().select("*").limit(1),
					insert: await from().insert(row as never),
					update: await from()
						.update(row as never)
						.eq(filter[0], filter[1]),
					delete: await from().delete().eq(filter[0], filter[1]),
				};
				for (const [operation, result] of Object.entries(results)) {
					expect(
						result.error?.message,
						`${role} ${operation} ${table}`,
					).toMatch(DENIED);
				}
			}
			for (const [fn, args] of rpcCalls(ws.workspaceId)) {
				const result = await client.rpc(fn as never, args as never);
				expect(result.error?.message, `${role} → ${fn}`).toMatch(DENIED);
			}
		}
		expect(await changeRows(ws.workspaceId)).toHaveLength(1);
		expect(await cursorRow(ws.workspaceId)).toBeUndefined();
		const settings = await pool.query(
			"select enabled from public.realtime_capture_settings",
		);
		expect(settings.rows).toEqual([{ enabled: true }]);

		for (const table of TABLES) {
			const read = await service
				.from(table as never)
				.select("*")
				.limit(1);
			expect(read.error, `service_role select ${table}`).toBeNull();
		}
		for (const [fn, args] of rpcCalls(ws.workspaceId)) {
			const result = await service.rpc(fn as never, args as never);
			expect(result.error, `service_role → ${fn}`).toBeNull();
		}
	});

	it("catalog: RLS on with no policy and no client privilege; definer trigger functions and invoker RPCs, all with an empty search_path; deferred constraint triggers", async () => {
		const tables = await pool.query(
			`select c.relname as name, c.relrowsecurity as rls,
			        (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policies,
			        (select count(*)::int
			           from aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
			          where a.grantee = 0
			             or a.grantee in (select oid from pg_roles where rolname in ('anon', 'authenticated'))) as client_grants
			 from pg_class c
			 where c.relnamespace = 'public'::regnamespace and c.relname = any($1)
			 order by 1`,
			[TABLES],
		);
		expect(tables.rows).toEqual(
			TABLES.map((name) => ({
				name,
				rls: true,
				policies: 0,
				client_grants: 0,
			})),
		);

		const functions = await pool.query<{
			name: string;
			definer: boolean;
			config: string[] | null;
			anon: boolean;
			authenticated: boolean;
			service: boolean;
		}>(
			`select n.nspname || '.' || p.proname as name, p.prosecdef as definer, p.proconfig as config,
			        has_function_privilege('anon', p.oid, 'execute') as anon,
			        has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
			        has_function_privilege('service_role', p.oid, 'execute') as service
			 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
			 where n.nspname in ('app', 'public') and p.proname like 'realtime\\_%'
			 order by 1`,
		);
		expect(functions.rows.map((fn) => fn.name)).toEqual([
			"app.realtime_capture_conversation",
			"app.realtime_capture_draft",
			"app.realtime_capture_message",
			"app.realtime_record_change",
			"app.realtime_rotate_channel_key",
			"public.realtime_changes_since",
			"public.realtime_claim_publish_batch",
			"public.realtime_complete_publish",
			"public.realtime_ensure_workspace_state",
			"public.realtime_pending_workspaces",
			"public.realtime_prune_changes",
			"public.realtime_release_publish",
		]);
		for (const fn of functions.rows) {
			const internal = fn.name.startsWith("app.");
			expect(fn.config, fn.name).toEqual(['search_path=""']);
			expect(fn.definer, fn.name).toBe(
				internal && fn.name !== "app.realtime_record_change",
			);
			expect([fn.anon, fn.authenticated], fn.name).toEqual([false, false]);
			expect(fn.service, fn.name).toBe(!internal);
		}

		const triggers = await pool.query(
			`select c.relname as table, t.tgname as name, t.tgconstraint <> 0 as constraint_trigger,
			        t.tgdeferrable as deferrable, t.tginitdeferred as deferred, p.proname as fn
			 from pg_trigger t
			 join pg_class c on c.oid = t.tgrelid
			 join pg_proc p on p.oid = t.tgfoid
			 where t.tgname like 'trg\\_realtime\\_%'
			 order by 2`,
		);
		const trigger = (table: string, name: string, fn: string) => ({
			table,
			name,
			constraint_trigger: true,
			deferrable: true,
			deferred: true,
			fn,
		});
		expect(triggers.rows).toEqual([
			trigger(
				"conversations",
				"trg_realtime_capture_conversations",
				"realtime_capture_conversation",
			),
			trigger(
				"message_drafts",
				"trg_realtime_capture_message_drafts",
				"realtime_capture_draft",
			),
			trigger(
				"messages",
				"trg_realtime_capture_messages_insert",
				"realtime_capture_message",
			),
			trigger(
				"messages",
				"trg_realtime_capture_messages_update",
				"realtime_capture_message",
			),
			trigger(
				"workspace_members",
				"trg_realtime_rotate_channel_key",
				"realtime_rotate_channel_key",
			),
		]);
	});
});
