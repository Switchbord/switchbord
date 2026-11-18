// BORD-1112 (AUTH wave 3, PR D): the identity RPCs behind the Cognito identity endpoint,
// through the real PostgREST. Client roles must be denied (the by-email function returns
// the bcrypt hash); service_role goes through the production adapter.
//
// The harness image's auth.users predates several GoTrue columns that production (and the
// Aurora restore) have. beforeAll adds them as superuser so the functions run against
// production's shape, including the generated confirmed_at column.
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuthIdentityStore } from "../src/adapters/auth-identity";
import { createPool, createRestClient, waitForLockWaiter } from "./harness";

const pool = createPool(5);

const adminUrl = (): string => {
	const url = process.env.PG_TEST_ADMIN_DATABASE_URL?.trim();
	if (!url) throw new Error("PG_TEST_ADMIN_DATABASE_URL is not set");
	const host = new URL(url).hostname;
	if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) {
		throw new Error(`refusing a non-local harness URL (host ${host})`);
	}
	return url;
};
const admin = new pg.Pool({ connectionString: adminUrl(), max: 2 });

const created: string[] = [];
const run = randomUUID().slice(0, 8);
const address = (label: string) => `${label}-${run}@example.test`;
// a bcrypt-shaped fixture (never verified here: the compare runs in @repo/auth)
const FIXTURE_HASH = `$2a$10$${"a".repeat(53)}`;

const GOTRUE_COLUMNS = `
alter table auth.users
  add column if not exists email_confirmed_at timestamptz,
  add column if not exists phone_confirmed_at timestamptz,
  add column if not exists email_change_token_new varchar(255),
  add column if not exists banned_until timestamptz,
  add column if not exists is_sso_user boolean not null default false,
  add column if not exists deleted_at timestamptz,
  add column if not exists is_anonymous boolean not null default false;
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'auth' and table_name = 'users'
      and column_name = 'confirmed_at' and is_generated = 'NEVER'
  ) then
    alter table auth.users drop column confirmed_at;
    alter table auth.users add column confirmed_at timestamptz
      generated always as (least(email_confirmed_at, phone_confirmed_at)) stored;
  end if;
end $$;`;

const seedUser = async (
	input: {
		email: string | null;
		id?: string;
		ssoUser?: boolean;
		confirmed?: boolean;
	},
	exec: (sql: string, params: unknown[]) => Promise<unknown> = (sql, params) =>
		admin.query(sql, params),
): Promise<string> => {
	const id = input.id ?? randomUUID();
	created.push(id);
	await exec(
		`insert into auth.users (instance_id, id, aud, role, email, encrypted_password,
		   email_confirmed_at, raw_app_meta_data, raw_user_meta_data, is_sso_user, created_at, updated_at)
		 values ('00000000-0000-0000-0000-000000000000', $1, 'authenticated', 'authenticated', $2, $3,
		   case when $4 then now() end, '{"provider":"email","providers":["email"]}',
		   '{"first_name":"Ada","last_name":"Example","full_name":"Ada Example"}', $5, now(), now())`,
		[
			id,
			input.email,
			FIXTURE_HASH,
			input.confirmed ?? true,
			input.ssoUser ?? false,
		],
	);
	return id;
};

const FUNCTIONS = [
	"sb12_auth_user_by_email(text)",
	"sb12_auth_provision_user(uuid, text, jsonb)",
	"sb12_auth_user_profile(uuid)",
] as const;

beforeAll(async () => {
	await admin.query(GOTRUE_COLUMNS);
});

afterAll(async () => {
	if (created.length > 0) {
		await admin.query("delete from auth.users where id = any($1::uuid[])", [
			created,
		]);
	}
	await admin.end();
	await pool.end();
});

describe("sb12 auth identity RPCs: grants (real PostgREST)", () => {
	it("anon and authenticated get permission denied on all three functions", async () => {
		const legacyEmail = address("grants-legacy");
		const legacyId = await seedUser({ email: legacyEmail });
		const probeId = randomUUID();
		created.push(probeId);
		const calls = [
			["sb12_auth_user_by_email", { p_email: legacyEmail }],
			[
				"sb12_auth_provision_user",
				{ p_id: probeId, p_email: address("grants-probe"), p_meta: {} },
			],
			["sb12_auth_user_profile", { p_id: legacyId }],
		] as const;
		for (const role of ["anon", "authenticated"] as const) {
			const client = createRestClient(role, { sub: legacyId });
			for (const [fn, args] of calls) {
				const result = await client.rpc(fn as never, args as never);
				expect(result.error?.message, `${role} → ${fn}`).toMatch(
					/permission denied/i,
				);
				expect(JSON.stringify(result.data ?? null)).not.toContain(FIXTURE_HASH);
			}
		}
		const probe = await admin.query(
			"select count(*)::int as n from auth.users where id = $1",
			[probeId],
		);
		expect(probe.rows[0].n).toBe(0);
	});

	it("catalog: security definer, empty search_path, EXECUTE for service_role only", async () => {
		for (const fn of FUNCTIONS) {
			const result = await admin.query<{
				secdef: boolean;
				config: string[] | null;
				anon: boolean;
				authenticated: boolean;
				service: boolean;
				public_grant: boolean;
			}>(
				`select p.prosecdef as secdef, p.proconfig as config,
				   has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
				   has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated,
				   has_function_privilege('service_role', p.oid, 'EXECUTE') as service,
				   exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
				           where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_grant
				 from pg_proc p where p.oid = $1::regprocedure`,
				[`public.${fn}`],
			);
			expect(result.rows[0], fn).toEqual({
				secdef: true,
				config: ['search_path=""'],
				anon: false,
				authenticated: false,
				service: true,
				public_grant: false,
			});
		}
	});
});

describe("sb12 auth identity RPCs: service_role through the adapter", () => {
	const store = () => createAuthIdentityStore(createRestClient("service_role"));

	it("looks users up case-insensitively, skips SSO users, returns the hash to the server", async () => {
		const legacyId = await seedUser({ email: address("legacy") });
		const mixedId = await seedUser({ email: address("Mixed.Case") });
		await seedUser({ email: address("sso"), ssoUser: true });
		const unconfirmedId = await seedUser({
			email: address("unconfirmed"),
			confirmed: false,
		});

		const legacy = await store().findUserByEmail(
			` ${address("LEGACY").toUpperCase()} `,
		);
		expect(legacy).toMatchObject({
			id: legacyId,
			encryptedPassword: FIXTURE_HASH,
			bannedUntil: null,
			deletedAt: null,
			userMetadata: {
				first_name: "Ada",
				last_name: "Example",
				full_name: "Ada Example",
			},
		});
		expect(Number.isFinite(Date.parse(legacy?.emailConfirmedAt ?? ""))).toBe(
			true,
		);
		expect((await store().findUserByEmail(address("mixed.case")))?.id).toBe(
			mixedId,
		);
		expect(await store().findUserByEmail(address("sso"))).toBeNull();
		expect(await store().findUserByEmail(address("nobody"))).toBeNull();
		const unconfirmed = await store().findUserByEmail(address("unconfirmed"));
		expect(unconfirmed?.id).toBe(unconfirmedId);
		expect(unconfirmed?.emailConfirmedAt).toBeNull();
	});

	it("two case-variant rows for one email raise instead of picking one (fail closed)", async () => {
		await seedUser({ email: address("dup") });
		await seedUser({ email: address("DUP") });
		await expect(store().findUserByEmail(address("dup"))).rejects.toThrow(
			"auth_identity_lookup_failed",
		);
	});

	it("provision: created, then exists (idempotent); GoTrue-shaped row; conflict for another id", async () => {
		const uid = randomUUID();
		created.push(uid);
		const email = address("New.User");
		const first = await store().provisionUser({
			uid,
			email: ` ${email.toUpperCase()} `,
			metadata: { first_name: "Grace", last_name: "Example" },
		});
		expect(first).toBe("created");
		expect(await store().provisionUser({ uid, email, metadata: {} })).toBe(
			"exists",
		);

		const row = await admin.query(
			`select instance_id, aud, role, email, encrypted_password, email_confirmed_at is not null as confirmed,
			   confirmed_at is not null as generated_confirmed, raw_app_meta_data, raw_user_meta_data,
			   is_sso_user, confirmation_token, recovery_token, email_change_token_new, email_change
			 from auth.users where id = $1`,
			[uid],
		);
		expect(row.rows).toEqual([
			{
				instance_id: "00000000-0000-0000-0000-000000000000",
				aud: "authenticated",
				role: "authenticated",
				email: email.toLowerCase(),
				encrypted_password: "",
				confirmed: true,
				generated_confirmed: true,
				raw_app_meta_data: { provider: "email", providers: ["email"] },
				raw_user_meta_data: { first_name: "Grace", last_name: "Example" },
				is_sso_user: false,
				confirmation_token: "",
				recovery_token: "",
				email_change_token_new: "",
				email_change: "",
			},
		]);

		const otherId = randomUUID();
		created.push(otherId);
		expect(
			await store().provisionUser({ uid: otherId, email, metadata: {} }),
		).toBe("conflict");
		const legacyEmail = address("provision-legacy");
		await seedUser({ email: legacyEmail });
		expect(
			await store().provisionUser({
				uid: otherId,
				email: legacyEmail.toUpperCase(),
				metadata: {},
			}),
		).toBe("conflict");
		const other = await admin.query(
			"select count(*)::int as n from auth.users where id = $1",
			[otherId],
		);
		expect(other.rows[0].n).toBe(0);
	});

	// Security fix (custom:uid claim): the id is the identity. An existing id is only 'exists'
	// for the same email; otherwise provisioning would hand a new Cognito user the victim's uid.
	it("provision: an existing id with another email → conflict, row untouched; same email in any case → exists", async () => {
		const victimEmail = address("Victim.Mixed");
		const victimId = await seedUser({ email: victimEmail });
		const snapshot = async () =>
			(
				await admin.query(
					`select email, encrypted_password, raw_user_meta_data, email_confirmed_at, updated_at
					 from auth.users where id = $1`,
					[victimId],
				)
			).rows;
		const before = await snapshot();
		expect(before).toHaveLength(1);
		expect(
			await store().provisionUser({
				uid: victimId,
				email: address("attacker"),
				metadata: { first_name: "Mallory" },
			}),
		).toBe("conflict");
		expect(await snapshot()).toEqual(before);
		const attacker = await admin.query(
			"select count(*)::int as n from auth.users where lower(email) = $1",
			[address("attacker")],
		);
		expect(attacker.rows[0].n).toBe(0);

		for (const email of [
			victimEmail,
			` ${victimEmail.toLowerCase()} `,
			victimEmail.toUpperCase(),
		]) {
			expect(
				await store().provisionUser({ uid: victimId, email, metadata: {} }),
				email,
			).toBe("exists");
		}
		expect(await snapshot()).toEqual(before);
	});

	it("provision: an id held by an SSO row or by a row without an email → conflict (fail closed)", async () => {
		const ssoEmail = address("provision-sso");
		const ssoId = await seedUser({ email: ssoEmail, ssoUser: true });
		expect(
			await store().provisionUser({
				uid: ssoId,
				email: ssoEmail,
				metadata: {},
			}),
		).toBe("conflict");
		const noEmailId = await seedUser({ email: null });
		expect(
			await store().provisionUser({
				uid: noEmailId,
				email: address("provision-no-email"),
				metadata: {},
			}),
		).toBe("conflict");
	});

	/**
	 * Runs provision while another transaction holds an uncommitted auth.users row, so the
	 * provision's insert waits on a unique index and, once that row commits, takes the
	 * unique_violation branch (two concurrent provisions or sign-ups).
	 */
	const provisionRacing = async (
		held: { id: string; email: string },
		input: { uid: string; email: string },
	): Promise<string> => {
		created.push(input.uid);
		const holder = await admin.connect();
		let pending: Promise<string> | null = null;
		try {
			await holder.query("begin");
			await seedUser(held, (sql, params) => holder.query(sql, params));
			pending = store().provisionUser({ ...input, metadata: {} });
			await waitForLockWaiter(admin, "sb12_auth_provision_user");
			await holder.query("commit");
			return await pending;
		} catch (error) {
			await holder.query("rollback").catch(() => undefined);
			await pending?.catch(() => undefined);
			throw error;
		} finally {
			holder.release();
		}
	};

	it("provision race (unique_violation branch): same id + other email → conflict; same id + same email → exists; other id + same email → conflict", async () => {
		const sameIdOtherEmail = { id: randomUUID(), email: address("race-held") };
		expect(
			await provisionRacing(sameIdOtherEmail, {
				uid: sameIdOtherEmail.id,
				email: address("race-other"),
			}),
		).toBe("conflict");

		const sameIdSameEmail = { id: randomUUID(), email: address("race-same") };
		expect(
			await provisionRacing(sameIdSameEmail, {
				uid: sameIdSameEmail.id,
				email: sameIdSameEmail.email.toUpperCase(),
			}),
		).toBe("exists");

		const otherIdSameEmail = { id: randomUUID(), email: address("race-email") };
		const otherId = randomUUID();
		expect(
			await provisionRacing(otherIdSameEmail, {
				uid: otherId,
				email: otherIdSameEmail.email,
			}),
		).toBe("conflict");

		const rows = await admin.query(
			"select id, email from auth.users where id = any($1::uuid[]) order by email",
			[[sameIdOtherEmail.id, otherId]],
		);
		expect(rows.rows).toEqual([
			{ id: sameIdOtherEmail.id, email: sameIdOtherEmail.email },
		]);
	});

	it("signup-check's uid lookup (sb12_auth_user_profile) finds every kind of row with that id", async () => {
		const ids = [
			await seedUser({ email: address("signup-sso"), ssoUser: true }),
			await seedUser({
				email: address("signup-unconfirmed"),
				confirmed: false,
			}),
			await seedUser({ email: null }),
			await seedUser({ email: address("signup-deleted") }),
		];
		await admin.query(
			"update auth.users set deleted_at = now() where id = $1",
			[ids[3]],
		);
		for (const id of ids) {
			expect((await store().getUserProfile(id))?.id, id).toBe(id);
		}
		expect(await store().getUserProfile(randomUUID())).toBeNull();
		expect(await store().findUserByEmail(address("signup-fresh"))).toBeNull();
	});

	it("provision keeps only the three string name keys of p_meta", async () => {
		const uid = randomUUID();
		created.push(uid);
		const result = await createRestClient("service_role").rpc(
			"sb12_auth_provision_user" as never,
			{
				p_id: uid,
				p_email: address("meta-filter"),
				p_meta: { first_name: "Grace", last_name: 7, role: "service_role" },
			} as never,
		);
		expect(result.error).toBeNull();
		expect(result.data).toBe("created");
		const row = await admin.query(
			"select raw_user_meta_data from auth.users where id = $1",
			[uid],
		);
		expect(row.rows[0].raw_user_meta_data).toEqual({ first_name: "Grace" });
	});

	it("profile returns id, email, metadata and timestamps, never the hash", async () => {
		const legacyId = await seedUser({ email: address("profile") });
		const raw = await createRestClient("service_role").rpc(
			"sb12_auth_user_profile" as never,
			{ p_id: legacyId } as never,
		);
		expect(raw.error).toBeNull();
		const rows = raw.data as unknown as Record<string, unknown>[];
		expect(rows).toHaveLength(1);
		expect(Object.keys(rows[0]).sort()).toEqual([
			"created_at",
			"email",
			"email_confirmed_at",
			"id",
			"raw_user_meta_data",
		]);
		expect(JSON.stringify(rows)).not.toContain(FIXTURE_HASH);
		expect(await store().getUserProfile(legacyId)).toMatchObject({
			id: legacyId,
			email: address("profile"),
			userMetadata: { first_name: "Ada" },
		});
		expect(await store().getUserProfile(randomUUID())).toBeNull();
	});
});
