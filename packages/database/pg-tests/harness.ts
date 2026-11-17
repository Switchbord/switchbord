/**
 * BORD-1087 (T1): real-Postgres harness helpers for the `test:pg` vitest project.
 *
 * The database is the throwaway Supabase Postgres container started by
 * supabase/verification/pg-harness/up.sh (every migration replayed, PostgREST
 * in front). These helpers refuse any non-local URL. Fixtures use generated
 * ids and reserved fictional numbers (+1 555 01xx) only, never real data.
 */
import { createHmac, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import pg from "pg";
import type { Database } from "../types";

const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

const requiredEnv = (name: string): string => {
	const value = process.env[name]?.trim();
	if (!value) {
		throw new Error(
			`${name} is not set: start supabase/verification/pg-harness/up.sh and load its env file`,
		);
	}
	return value;
};

const assertLocal = (url: string): string => {
	const host = new URL(url).hostname;
	if (!LOCAL_HOSTS.has(host)) {
		throw new Error(`refusing a non-local harness URL (host ${host})`);
	}
	return url;
};

export const createPool = (max = 10) =>
	new pg.Pool({
		connectionString: assertLocal(requiredEnv("PG_TEST_DATABASE_URL")),
		max,
	});

const base64Url = (value: string) => Buffer.from(value).toString("base64url");

/** HS256 JWT for the harness PostgREST (secret is random per harness run). */
export const signHarnessJwt = (claims: Record<string, unknown>): string => {
	const now = Math.floor(Date.now() / 1000);
	const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
	const payload = base64Url(
		JSON.stringify({ iat: now, exp: now + 3600, ...claims }),
	);
	const signature = createHmac("sha256", requiredEnv("PG_TEST_JWT_SECRET"))
		.update(`${header}.${payload}`)
		.digest("base64url");
	return `${header}.${payload}.${signature}`;
};

// supabase-js calls <url>/rest/v1/...; PostgREST without the Kong gateway
// serves the same API at its root.
const restFetch: typeof fetch = (input, init) => {
	const url =
		typeof input === "string"
			? input
			: input instanceof URL
				? input.toString()
				: input.url;
	return fetch(url.replace("/rest/v1/", "/"), init);
};

export type HarnessRole = "service_role" | "anon" | "authenticated";

/** A real supabase-js client talking to the harness PostgREST as `role`. */
export const createRestClient = (
	role: HarnessRole = "service_role",
	claims: Record<string, unknown> = {},
): SupabaseClient<Database> =>
	createClient<Database>(
		assertLocal(requiredEnv("PG_TEST_REST_URL")),
		signHarnessJwt({ role, ...claims }),
		{
			auth: {
				persistSession: false,
				autoRefreshToken: false,
				detectSessionInUrl: false,
			},
			global: { fetch: restFetch },
		},
	);

type Queryable = Pick<pg.Pool, "query">;

export type SeededWorkspace = {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly contactId: string;
	readonly conversationId: string;
};

/** One isolated workspace (random ids) with a channel, contact and conversation. */
export const seedWorkspace = async (
	db: Queryable,
): Promise<SeededWorkspace> => {
	const workspaceId = randomUUID();
	const slug = `pg-harness-${workspaceId.slice(0, 8)}`;
	await db.query(
		"insert into public.workspaces (id, slug, name) values ($1, $2, 'pg harness')",
		[workspaceId, slug],
	);
	const channel = await db.query<{ id: string }>(
		`insert into public.channels (workspace_id, waba_id, phone_number_id, phone_number_e164)
		 values ($1, $2, $3, '+15550100001') returning id`,
		[workspaceId, `waba-${slug}`, `pn-${slug}`],
	);
	const contact = await db.query<{ id: string }>(
		"insert into public.contacts (workspace_id, phone_e164) values ($1, '+15550100002') returning id",
		[workspaceId],
	);
	const conversation = await db.query<{ id: string }>(
		`insert into public.conversations (workspace_id, channel_id, contact_id)
		 values ($1, $2, $3) returning id`,
		[workspaceId, channel.rows[0].id, contact.rows[0].id],
	);
	return {
		workspaceId,
		channelId: channel.rows[0].id,
		contactId: contact.rows[0].id,
		conversationId: conversation.rows[0].id,
	};
};

export const seedOutboundMessage = async (
	db: Queryable,
	ws: SeededWorkspace,
	status = "sent",
): Promise<{ readonly id: string; readonly providerMessageId: string }> =>
	seedMessage(db, ws, { direction: "outbound", status });

export const seedMessage = async (
	db: Queryable,
	ws: SeededWorkspace,
	input: {
		readonly direction: "inbound" | "outbound";
		readonly status: string;
		readonly payload?: Record<string, unknown>;
		/** Explicit updated_at (INSERT does not fire trg_messages_updated_at). */
		readonly updatedAt?: string;
	},
): Promise<{ readonly id: string; readonly providerMessageId: string }> => {
	const providerMessageId = `wamid.pg-harness-${randomUUID()}`;
	const message = await db.query<{ id: string }>(
		`insert into public.messages
		   (workspace_id, conversation_id, channel_id, contact_id, direction, status, provider_message_id, body, payload, updated_at)
		 values ($1, $2, $3, $4, $5, $6, $7, 'synthetic body', $8::jsonb,
		         coalesce($9::timestamptz, timezone('utc', now())))
		 returning id`,
		[
			ws.workspaceId,
			ws.conversationId,
			ws.channelId,
			ws.contactId,
			input.direction,
			input.status,
			providerMessageId,
			JSON.stringify(input.payload ?? { operatorNote: "keep-me" }),
			input.updatedAt ?? null,
		],
	);
	return { id: message.rows[0].id, providerMessageId };
};

export const dropWorkspace = async (db: Queryable, workspaceId: string) => {
	await db.query("delete from public.workspaces where id = $1", [workspaceId]);
};

/** Waits until another backend is blocked on a lock (row lock waits included). */
export const waitForLockWaiter = async (
	db: Queryable,
	queryFragment: string,
	timeoutMs = 5000,
): Promise<void> => {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const result = await db.query<{ n: number }>(
			`select count(*)::int as n from pg_stat_activity
			 where wait_event_type = 'Lock' and pid <> pg_backend_pid() and query ilike $1`,
			[`%${queryFragment}%`],
		);
		if (result.rows[0].n > 0) return;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	throw new Error(`no backend waited on a lock for "${queryFragment}"`);
};
