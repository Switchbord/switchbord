import { createHmac, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	DUMMY_BCRYPT_HASH,
	handleIdentityRequest,
	IDENTITY_MAX_BODY_BYTES,
	type IdentityLogEntry,
	type IdentityProvisionInput,
	type IdentityStore,
	type IdentityUserRow,
	isIdentityEndpointEnabled,
	readIdentityBody,
} from "./index";

// Fixtures only: example.test addresses, generated ids, throwaway passwords.
const SECRET = "fake-identity-hmac-secret-0123456789abcdef";
const NOW_MS = 1_700_000_000_000;
const NOW_S = "1700000000";
const ENV = { AUTH_BACKEND: "cognito", COGNITO_IDENTITY_HMAC_SECRET: SECRET };
const RIGHT = "fixture-pw-right";
const WRONG = "fixture-pw-wrong";
const EMAIL = "operator@example.test";
// cost 4 keeps the suite fast; the dummy hash on failure paths is cost 10
const RIGHT_HASH = bcrypt.hashSync(RIGHT, 4);

const legacyRow = (
	overrides: Partial<IdentityUserRow> = {},
): IdentityUserRow => ({
	id: randomUUID(),
	encryptedPassword: RIGHT_HASH,
	emailConfirmedAt: "2026-01-02T03:04:05.000Z",
	bannedUntil: null,
	deletedAt: null,
	userMetadata: {
		first_name: "Ada",
		last_name: "Example",
		full_name: "Ada Example",
	},
	...overrides,
});

type FakeStore = IdentityStore & {
	readonly lookups: string[];
	readonly profileLookups: string[];
	readonly provisions: IdentityProvisionInput[];
};

const fakeStore = (
	row: IdentityUserRow | null | Error,
	provision: Array<"created" | "exists" | "conflict" | Error> = ["created"],
	profile: { readonly id: string } | null | Error = null,
): FakeStore => {
	const lookups: string[] = [];
	const profileLookups: string[] = [];
	const provisions: IdentityProvisionInput[] = [];
	return {
		lookups,
		profileLookups,
		provisions,
		findUserByEmail: async (email) => {
			lookups.push(email);
			if (row instanceof Error) throw row;
			return row;
		},
		getUserProfile: async (id) => {
			profileLookups.push(id);
			if (profile instanceof Error) throw profile;
			return profile;
		},
		provisionUser: async (input) => {
			provisions.push(input);
			const next =
				provision[Math.min(provisions.length - 1, provision.length - 1)];
			if (next instanceof Error) throw next;
			return next;
		},
	};
};

const sign = (timestamp: string, rawBody: string, secret = SECRET) =>
	`v1=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`;

const signedHeaders = (rawBody: string, timestamp = NOW_S) =>
	new Headers({
		"x-sb-identity-timestamp": timestamp,
		"x-sb-identity-signature": sign(timestamp, rawBody),
	});

const call = async (
	payload: unknown,
	store: IdentityStore,
	options: {
		env?: Record<string, string | undefined>;
		headers?: Headers;
		now?: number;
		rawBody?: string;
	} = {},
) => {
	const rawBody = options.rawBody ?? JSON.stringify(payload);
	const log = vi.fn<(entry: IdentityLogEntry) => void>();
	const response = await handleIdentityRequest({
		rawBody,
		headers: options.headers ?? signedHeaders(rawBody),
		now: options.now ?? NOW_MS,
		env: options.env ?? ENV,
		store,
		log,
	});
	return { ...response, log };
};

afterEach(() => {
	vi.restoreAllMocks();
});

describe("identity endpoint is dark unless AUTH_BACKEND=cognito and a ≥32-byte secret", () => {
	it.each([
		[{}],
		[{ COGNITO_IDENTITY_HMAC_SECRET: SECRET }],
		[{ AUTH_BACKEND: "supabase", COGNITO_IDENTITY_HMAC_SECRET: SECRET }],
		[{ AUTH_BACKEND: "cognitox", COGNITO_IDENTITY_HMAC_SECRET: SECRET }],
		[{ AUTH_BACKEND: "cognito" }],
		[{ AUTH_BACKEND: "cognito", COGNITO_IDENTITY_HMAC_SECRET: "x".repeat(31) }],
		[
			{
				AUTH_BACKEND: "cognito",
				COGNITO_IDENTITY_HMAC_SECRET: `  ${"x".repeat(31)}  `,
			},
		],
	])("%j → 404 and the store is never touched", async (env) => {
		expect(isIdentityEndpointEnabled(env)).toBe(false);
		const store = fakeStore(legacyRow());
		const response = await call({ op: "lookup", email: EMAIL }, store, { env });
		expect(response.status).toBe(404);
		expect(response.body).toBeNull();
		expect(store.lookups).toEqual([]);
	});

	it("is enabled for ' Cognito ' with exactly 32 bytes of secret", () => {
		expect(
			isIdentityEndpointEnabled({
				AUTH_BACKEND: " Cognito ",
				COGNITO_IDENTITY_HMAC_SECRET: "x".repeat(32),
			}),
		).toBe(true);
	});
});

describe("request authentication", () => {
	it("accepts the golden vector request (shared with the trigger client)", async () => {
		const rawBody = '{"op":"lookup","email":"operator@example.test"}';
		const headers = new Headers({
			"x-sb-identity-timestamp": "1700000000",
			"x-sb-identity-signature":
				"v1=5bf8317c4ba4d94d7323af3a76c9d0dae889f0a14c713888d763d3ad20c4afcb",
		});
		const row = legacyRow();
		const response = await call(null, fakeStore(row), { rawBody, headers });
		expect(response.status).toBe(200);
		expect(response.body).toEqual({
			ok: true,
			uid: row.id,
			firstName: "Ada",
			lastName: "Example",
			fullName: "Ada Example",
		});
	});

	it("401 for a bad signature, missing headers or skew beyond ±300 s; store untouched", async () => {
		const rawBody = JSON.stringify({ op: "lookup", email: EMAIL });
		const cases: Array<[string, Headers, number]> = [
			[
				"bad signature",
				new Headers({
					"x-sb-identity-timestamp": NOW_S,
					"x-sb-identity-signature": sign(NOW_S, rawBody, `${SECRET}-other`),
				}),
				NOW_MS,
			],
			["no headers", new Headers(), NOW_MS],
			[
				"no signature",
				new Headers({ "x-sb-identity-timestamp": NOW_S }),
				NOW_MS,
			],
			["skew +301 s", signedHeaders(rawBody), NOW_MS + 301_000],
			["skew -301 s", signedHeaders(rawBody), NOW_MS - 301_000],
		];
		for (const [label, headers, now] of cases) {
			const store = fakeStore(legacyRow());
			const response = await call(null, store, { rawBody, headers, now });
			expect(response.status, label).toBe(401);
			expect(response.body, label).toEqual({
				ok: false,
				error: "unauthorized",
			});
			expect(store.lookups, label).toEqual([]);
		}
	});

	it("signature is checked before the body is parsed (unsigned junk → 401, not 400)", async () => {
		const response = await call(null, fakeStore(null), {
			rawBody: "{not json",
			headers: new Headers({
				"x-sb-identity-timestamp": NOW_S,
				"x-sb-identity-signature": `v1=${"0".repeat(64)}`,
			}),
		});
		expect(response.status).toBe(401);
	});

	it("413 when the raw body exceeds 4 KB, even if signed", async () => {
		const rawBody = JSON.stringify({
			op: "lookup",
			email: EMAIL,
			pad: "x".repeat(IDENTITY_MAX_BODY_BYTES),
		});
		const store = fakeStore(legacyRow());
		const response = await call(null, store, { rawBody });
		expect(response.status).toBe(413);
		expect(store.lookups).toEqual([]);
	});

	it("400 for signed but invalid JSON, unknown ops and invalid input", async () => {
		const invalid = [
			"{not json",
			JSON.stringify({ op: "delete-user", email: EMAIL }),
			JSON.stringify({ op: "lookup" }),
			JSON.stringify({ op: "lookup", email: "not-an-email" }),
			JSON.stringify({ op: "migrate", email: EMAIL }),
			JSON.stringify({ op: "migrate", email: EMAIL, password: "" }),
			JSON.stringify({
				op: "migrate",
				email: EMAIL,
				password: "p".repeat(257),
			}),
			JSON.stringify({ op: "provision", uid: "not-a-uuid", email: EMAIL }),
			JSON.stringify({
				op: "provision",
				uid: randomUUID(),
				email: EMAIL,
				firstName: 7,
			}),
			JSON.stringify([{ op: "lookup", email: EMAIL }]),
		];
		for (const rawBody of invalid) {
			const store = fakeStore(legacyRow());
			const response = await call(null, store, { rawBody });
			expect(response.status, rawBody).toBe(400);
			expect(response.body, rawBody).toEqual({
				ok: false,
				error: "bad_request",
			});
			expect(store.lookups, rawBody).toEqual([]);
		}
	});

	it("a replay inside the window is accepted: every op is read-only or idempotent (no nonce store)", async () => {
		const uid = randomUUID();
		const rawBody = JSON.stringify({ op: "provision", uid, email: EMAIL });
		const headers = signedHeaders(rawBody);
		const store = fakeStore(null, ["created", "exists"]);
		const first = await call(null, store, { rawBody, headers });
		const replay = await call(null, store, {
			rawBody,
			headers,
			now: NOW_MS + 299_000,
		});
		expect(first.body).toEqual({ ok: true, status: "created" });
		expect(replay.body).toEqual({ ok: true, status: "exists" });
		const late = await call(null, store, {
			rawBody,
			headers,
			now: NOW_MS + 301_000,
		});
		expect(late.status).toBe(401);
		expect(store.provisions).toHaveLength(2);
	});
});

describe("op=migrate: exactly one bcrypt compare on every path (timing parity)", () => {
	const failures: Array<[string, IdentityUserRow | null | Error, string]> = [
		["no row", null, RIGHT],
		["store error", new Error("lookup failed"), RIGHT],
		["unconfirmed email", legacyRow({ emailConfirmedAt: null }), RIGHT],
		[
			"banned (future)",
			legacyRow({ bannedUntil: "2099-01-01T00:00:00Z" }),
			RIGHT,
		],
		["banned (infinity)", legacyRow({ bannedUntil: "infinity" }), RIGHT],
		["deleted", legacyRow({ deletedAt: "2026-05-01T00:00:00Z" }), RIGHT],
		["no hash", legacyRow({ encryptedPassword: null }), RIGHT],
		["empty hash", legacyRow({ encryptedPassword: "" }), RIGHT],
		[
			"non-bcrypt hash",
			legacyRow({
				encryptedPassword: "$argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA",
			}),
			RIGHT,
		],
		[
			"bcrypt cost too high",
			legacyRow({ encryptedPassword: RIGHT_HASH.replace("$04$", "$31$") }),
			RIGHT,
		],
		["wrong password", legacyRow(), WRONG],
	];

	it.each(
		failures,
	)("%s → 200 {ok:false} after one compare", async (_label, row, password) => {
		const compare = vi.spyOn(bcrypt, "compare");
		const response = await call(
			{ op: "migrate", email: EMAIL, password },
			fakeStore(row),
		);
		expect(response.status).toBe(200);
		expect(response.body).toEqual({ ok: false });
		expect(compare).toHaveBeenCalledTimes(1);
		const [comparedPassword, comparedHash] = compare.mock.calls[0] as [
			string,
			string,
		];
		expect(comparedPassword).toBe(password);
		const usable =
			row !== null &&
			!(row instanceof Error) &&
			row.encryptedPassword === RIGHT_HASH &&
			row.emailConfirmedAt !== null &&
			row.bannedUntil === null &&
			row.deletedAt === null;
		expect(comparedHash).toBe(usable ? RIGHT_HASH : DUMMY_BCRYPT_HASH);
	});

	it("the dummy hash is a cost-10 bcrypt hash (GoTrue's cost)", () => {
		expect(DUMMY_BCRYPT_HASH).toMatch(/^\$2[aby]\$10\$[./A-Za-z0-9]{53}$/);
		expect(bcrypt.getRounds(DUMMY_BCRYPT_HASH)).toBe(10);
	});

	it("right password → uid and names; one compare; the hash never leaves", async () => {
		const compare = vi.spyOn(bcrypt, "compare");
		const row = legacyRow({ bannedUntil: "2020-01-01T00:00:00Z" });
		const store = fakeStore(row);
		const response = await call(
			{ op: "migrate", email: " Operator@Example.TEST ", password: RIGHT },
			store,
		);
		expect(response.status).toBe(200);
		expect(response.body).toEqual({
			ok: true,
			uid: row.id,
			firstName: "Ada",
			lastName: "Example",
			fullName: "Ada Example",
		});
		expect(compare).toHaveBeenCalledTimes(1);
		expect(store.lookups).toEqual([EMAIL]);
		expect(JSON.stringify(response.body)).not.toContain(RIGHT_HASH);
	});

	it("$2a$/$2y$ hashes (GoTrue/PHP prefixes) verify", async () => {
		for (const prefix of ["$2a$", "$2y$"]) {
			const row = legacyRow({
				encryptedPassword: RIGHT_HASH.replace(/^\$2b\$/, prefix),
			});
			const response = await call(
				{ op: "migrate", email: EMAIL, password: RIGHT },
				fakeStore(row),
			);
			expect(response.body, prefix).toMatchObject({ ok: true, uid: row.id });
		}
	});

	it("names are optional, trimmed, and non-strings are dropped", async () => {
		const row = legacyRow({
			userMetadata: { first_name: "  Ada ", last_name: 42, full_name: "" },
		});
		const response = await call(
			{ op: "migrate", email: EMAIL, password: RIGHT },
			fakeStore(row),
		);
		expect(response.body).toEqual({ ok: true, uid: row.id, firstName: "Ada" });
		const bare = legacyRow({ userMetadata: null });
		const bareResponse = await call(
			{ op: "migrate", email: EMAIL, password: RIGHT },
			fakeStore(bare),
		);
		expect(bareResponse.body).toEqual({ ok: true, uid: bare.id });
	});

	it("all failure bodies are byte-identical", async () => {
		const bodies = new Set<string>();
		for (const [, row, password] of failures) {
			const response = await call(
				{ op: "migrate", email: EMAIL, password },
				fakeStore(row),
			);
			bodies.add(`${response.status} ${JSON.stringify(response.body)}`);
		}
		expect([...bodies]).toEqual(['200 {"ok":false}']);
	});
});

describe("op=lookup (forgot-password migration): same eligibility, no password", () => {
	it("eligible row → uid and names, no compare", async () => {
		const compare = vi.spyOn(bcrypt, "compare");
		const row = legacyRow();
		const response = await call({ op: "lookup", email: EMAIL }, fakeStore(row));
		expect(response.body).toEqual({
			ok: true,
			uid: row.id,
			firstName: "Ada",
			lastName: "Example",
			fullName: "Ada Example",
		});
		expect(compare).not.toHaveBeenCalled();
	});

	it.each([
		["no row", null],
		["store error", new Error("lookup failed")],
		["unconfirmed", legacyRow({ emailConfirmedAt: null })],
		["banned", legacyRow({ bannedUntil: "2099-01-01T00:00:00Z" })],
		["deleted", legacyRow({ deletedAt: "2026-05-01T00:00:00Z" })],
		["no bcrypt hash", legacyRow({ encryptedPassword: "" })],
	] as const)("%s → 200 {ok:false}", async (_label, row) => {
		const response = await call({ op: "lookup", email: EMAIL }, fakeStore(row));
		expect(response.status).toBe(200);
		expect(response.body).toEqual({ ok: false });
	});
});

describe("op=signup-check {email, uid}", () => {
	it("allowed only when no auth.users row has the email AND no row has the uid", async () => {
		const uid = randomUUID();
		const free = fakeStore(null);
		expect(
			(await call({ op: "signup-check", email: EMAIL, uid }, free)).body,
		).toEqual({ ok: true, allowed: true });
		expect(free.lookups).toEqual([EMAIL]);
		expect(free.profileLookups).toEqual([uid]);
		for (const row of [
			legacyRow(),
			legacyRow({ emailConfirmedAt: null, encryptedPassword: "" }),
		]) {
			expect(
				(await call({ op: "signup-check", email: EMAIL, uid }, fakeStore(row)))
					.body,
			).toEqual({ ok: true, allowed: false });
		}
	});

	it("an existing uid is never allowed, whatever the email (custom:uid claim takeover)", async () => {
		const victim = randomUUID();
		for (const row of [null, legacyRow()]) {
			const store = fakeStore(row, ["created"], { id: victim });
			const response = await call(
				{ op: "signup-check", email: "new.user@example.test", uid: victim },
				store,
			);
			expect(response.status).toBe(200);
			expect(response.body).toEqual({ ok: true, allowed: false });
			expect(store.profileLookups).toEqual([victim]);
		}
		const response = await call(
			{ op: "signup-check", email: EMAIL, uid: victim },
			fakeStore(null, ["created"], { id: victim }),
		);
		expect(response.log.mock.calls).toEqual([
			[{ op: "signup-check", outcome: "taken:uid" }],
		]);
	});

	it("uid is required and must be a UUID → 400, store untouched", async () => {
		for (const payload of [
			{ op: "signup-check", email: EMAIL },
			{ op: "signup-check", email: EMAIL, uid: "" },
			{ op: "signup-check", email: EMAIL, uid: "not-a-uuid" },
			{ op: "signup-check", email: EMAIL, uid: `${randomUUID()}x` },
			{ op: "signup-check", email: EMAIL, uid: 7 },
			{ op: "signup-check", email: EMAIL, uid: null },
		]) {
			const store = fakeStore(null);
			const response = await call(payload, store);
			expect(response.status, JSON.stringify(payload)).toBe(400);
			expect(response.body).toEqual({ ok: false, error: "bad_request" });
			expect(store.lookups).toEqual([]);
			expect(store.profileLookups).toEqual([]);
		}
	});

	it("a store error on either lookup → {ok:false} (the trigger then rejects the sign-up: fail closed)", async () => {
		const uid = randomUUID();
		for (const store of [
			fakeStore(new Error("down")),
			fakeStore(null, ["created"], new Error("down")),
		]) {
			const response = await call(
				{ op: "signup-check", email: EMAIL, uid },
				store,
			);
			expect(response.status).toBe(200);
			expect(response.body).toEqual({ ok: false });
		}
	});
});

describe("op=provision", () => {
	it("passes uid, lower-cased email and only the three name keys to the store", async () => {
		const uid = randomUUID();
		const store = fakeStore(null, ["created"]);
		const response = await call(
			{
				op: "provision",
				uid,
				email: " New.User@Example.TEST ",
				firstName: " Grace ",
				lastName: "Example",
				fullName: "",
				role: "service_role",
			},
			store,
		);
		expect(response.body).toEqual({ ok: true, status: "created" });
		expect(store.provisions).toEqual([
			{
				uid,
				email: "new.user@example.test",
				metadata: { first_name: "Grace", last_name: "Example" },
			},
		]);
	});

	it("exists → ok; conflict → {ok:false,status:'conflict'}; store error → {ok:false}", async () => {
		const payload = { op: "provision", uid: randomUUID(), email: EMAIL };
		expect((await call(payload, fakeStore(null, ["exists"]))).body).toEqual({
			ok: true,
			status: "exists",
		});
		expect((await call(payload, fakeStore(null, ["conflict"]))).body).toEqual({
			ok: false,
			status: "conflict",
		});
		expect(
			(await call(payload, fakeStore(null, [new Error("down")]))).body,
		).toEqual({ ok: false });
	});
});

describe("logging: op + outcome only", () => {
	it("never logs the body, email, password, hash or uid", async () => {
		const row = legacyRow();
		const runs = [
			await call(
				{ op: "migrate", email: EMAIL, password: RIGHT },
				fakeStore(row),
			),
			await call(
				{ op: "migrate", email: EMAIL, password: WRONG },
				fakeStore(row),
			),
			await call({ op: "lookup", email: EMAIL }, fakeStore(null)),
			await call(
				{ op: "signup-check", email: EMAIL, uid: row.id },
				fakeStore(null, ["created"], { id: row.id }),
			),
			await call(
				{ op: "provision", uid: row.id, email: EMAIL },
				fakeStore(null),
			),
			await call({ op: "lookup", email: EMAIL }, fakeStore(row), {
				headers: new Headers(),
			}),
			await call(null, fakeStore(row), {
				rawBody: JSON.stringify({ op: EMAIL }),
			}),
		];
		const entries = runs.flatMap((run) =>
			run.log.mock.calls.map(([entry]) => entry),
		);
		expect(entries).toHaveLength(runs.length);
		for (const entry of entries) {
			expect(Object.keys(entry).sort()).toEqual(["op", "outcome"]);
			const text = JSON.stringify(entry);
			for (const forbidden of [
				EMAIL,
				RIGHT,
				WRONG,
				RIGHT_HASH,
				row.id,
				"operator",
			]) {
				expect(text).not.toContain(forbidden);
			}
		}
		expect(entries.map((entry) => entry.op)).toEqual([
			"migrate",
			"migrate",
			"lookup",
			"signup-check",
			"provision",
			null,
			null,
		]);
	});

	it("the default logger writes one JSON line without the body", async () => {
		const info = vi.spyOn(console, "info").mockImplementation(() => {});
		const rawBody = JSON.stringify({ op: "lookup", email: EMAIL });
		await handleIdentityRequest({
			rawBody,
			headers: signedHeaders(rawBody),
			now: NOW_MS,
			env: ENV,
			store: fakeStore(null),
		});
		expect(info).toHaveBeenCalledTimes(1);
		const line = String(info.mock.calls[0][0]);
		expect(JSON.parse(line)).toEqual({
			event: "cognito_identity",
			op: "lookup",
			outcome: "no_user",
		});
		expect(line).not.toContain(EMAIL);
	});
});

describe("readIdentityBody: raw body, ≤ 4 KB", () => {
	const request = (
		body: BodyInit | null,
		headers: Record<string, string> = {},
	) =>
		new Request("http://localhost/api/internal/cognito/identity", {
			method: "POST",
			body,
			headers,
		});

	it("returns the exact raw text (no BOM stripping, no JSON parsing)", async () => {
		const raw = '\uFEFF{"op":"lookup",  "email":"operator@example.test"}';
		expect(await readIdentityBody(request(raw))).toEqual({
			ok: true,
			rawBody: raw,
		});
		expect(await readIdentityBody(request(null))).toEqual({
			ok: true,
			rawBody: "",
		});
	});

	it("accepts exactly 4096 bytes and rejects 4097 (streamed) or a larger content-length", async () => {
		expect(await readIdentityBody(request("x".repeat(4096)))).toEqual({
			ok: true,
			rawBody: "x".repeat(4096),
		});
		expect(await readIdentityBody(request("x".repeat(4097)))).toEqual({
			ok: false,
			status: 413,
		});
		// multi-byte characters count as bytes, not code units
		expect(await readIdentityBody(request("é".repeat(2049)))).toEqual({
			ok: false,
			status: 413,
		});
		expect(
			await readIdentityBody(request("{}", { "content-length": "5000" })),
		).toEqual({ ok: false, status: 413 });
	});
});
