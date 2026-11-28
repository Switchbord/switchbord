import { createHmac, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	accountLevelInfoWabaId,
	extractAccountLevelWabaId,
	extractTemplateLifecycleWabaId,
	extractUnambiguousPhoneNumberId,
	isWellFormedMetaSignature,
	sha256Hex,
	verifyMetaSignature,
} from "./meta";

vi.mock("node:crypto", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:crypto")>();
	return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

afterEach(() => {
	vi.mocked(timingSafeEqual).mockClear();
});

// ─── Verbatim copy of the private helpers in apps/api/lib/meta-webhook.ts ────
// (lines 131-264 at bcc47de7, #1667). Do not edit: the parity tests below
// assert that @repo/queue/meta returns exactly what these return on the same
// fixtures.
const toBuffer = (value: string) => Buffer.from(value, "utf8");

type MetaWebhookChange = {
	readonly field?: unknown;
	readonly value?: {
		readonly metadata?: { readonly phone_number_id?: string };
		readonly waba_info?: { readonly waba_id?: unknown };
	};
};

type MetaWebhookEntry = {
	readonly id?: unknown;
	readonly changes?: readonly MetaWebhookChange[];
};

const extractWebhookEntries = (
	payload: unknown,
): readonly MetaWebhookEntry[] => {
	const entries = (payload as { readonly entry?: unknown })?.entry;
	return Array.isArray(entries) ? (entries as MetaWebhookEntry[]) : [];
};

const uniqueStrings = (values: readonly (string | undefined)[]) =>
	Array.from(
		new Set(values.filter((value): value is string => Boolean(value))),
	);

const apiExtractUnambiguousPhoneNumberId = (
	payload: unknown,
): string | undefined => {
	try {
		const ids = uniqueStrings(
			extractWebhookEntries(payload).flatMap((entry) =>
				(entry.changes ?? []).map(
					(change) => change.value?.metadata?.phone_number_id,
				),
			),
		);
		return ids.length === 1 ? ids[0] : undefined;
	} catch {
		return undefined;
	}
};

const TEMPLATE_LIFECYCLE_FIELDS = new Set([
	"message_template_status_update",
	"message_template_quality_update",
	"message_template_components_update",
	"template_category_update",
	"template_correct_category_detection",
]);

const apiExtractTemplateLifecycleWabaId = (
	payload: unknown,
): string | undefined => {
	try {
		for (const entry of extractWebhookEntries(payload)) {
			const changes = Array.isArray(entry.changes) ? entry.changes : [];
			const hasTemplateLifecycleChange = changes.some((change) => {
				if (!change || typeof change !== "object" || Array.isArray(change)) {
					return false;
				}
				return TEMPLATE_LIFECYCLE_FIELDS.has(
					String((change as { field?: unknown }).field ?? ""),
				);
			});
			const wabaId = typeof entry.id === "string" ? entry.id : undefined;
			if (hasTemplateLifecycleChange && wabaId) {
				return wabaId;
			}
		}
	} catch {
		return undefined;
	}
	return undefined;
};

const ACCOUNT_LEVEL_FIELDS = new Set([
	"account_update",
	"account_alerts",
	"account_review_update",
	"business_capability_update",
	"phone_number_name_update",
	"phone_number_quality_update",
]);

const accountLevelChangeWabaIds = (
	payload: unknown,
): (string | undefined)[] => {
	const ids: (string | undefined)[] = [];
	for (const entry of extractWebhookEntries(payload)) {
		const changes = Array.isArray(entry.changes) ? entry.changes : [];
		for (const change of changes) {
			if (!change || typeof change !== "object" || Array.isArray(change)) {
				continue;
			}
			if (!ACCOUNT_LEVEL_FIELDS.has(String(change.field ?? ""))) continue;
			const fromInfo = change.value?.waba_info?.waba_id;
			const id =
				typeof fromInfo === "string" && fromInfo
					? fromInfo
					: typeof entry.id === "string"
						? entry.id
						: undefined;
			ids.push(id);
		}
	}
	return ids;
};

const apiExtractAccountLevelWabaId = (payload: unknown): string | undefined => {
	try {
		const ids = accountLevelChangeWabaIds(payload);
		if (ids.length === 0 || ids.some((id) => !id || !/^\d+$/.test(id))) {
			return undefined;
		}
		const unique = uniqueStrings(ids);
		return unique.length === 1 ? unique[0] : undefined;
	} catch {
		return undefined;
	}
};

const apiIsMetaSignatureValid = (
	rawBody: string,
	signatureHeader: string | null,
	secret: string | undefined,
) => {
	if (!signatureHeader || !secret) {
		return false;
	}

	const digest = createHmac("sha256", secret).update(rawBody).digest("hex");
	const expected = `sha256=${digest}`;

	try {
		return timingSafeEqual(toBuffer(signatureHeader), toBuffer(expected));
	} catch {
		return false;
	}
};
// ─── end of verbatim copy ────────────────────────────────────────────────────

// Fake ids (Meta-shaped, not real numbers or accounts).
const PHONE_A = "100000000000001";
const PHONE_B = "100000000000002";
const WABA = "200000000000001";
const WABA_B = "200000000000002";
const BUSINESS = "300000000000001";

/** account_update MM_LITE_TERMS_SIGNED: entry.id is the business id. */
const termsSignedEntry = (wabaId: unknown = WABA, business = BUSINESS) => ({
	id: business,
	changes: [
		{
			field: "account_update",
			value: {
				event: "MM_LITE_TERMS_SIGNED",
				waba_info: { waba_id: wabaId, owner_business_id: business },
			},
		},
	],
});

const messageChange = (phone?: unknown, field: unknown = "messages") => ({
	field,
	value: {
		messaging_product: "whatsapp",
		metadata: { display_phone_number: "15550000000", phone_number_id: phone },
		messages: [{ id: "wamid.fake-1", from: "15550000001", type: "text" }],
	},
});

const envelope = (...entries: unknown[]) => ({
	object: "whatsapp_business_account",
	entry: entries,
});

const hostile = new Proxy(
	{},
	{
		get() {
			throw new Error("boom");
		},
	},
);

const FIXTURES: ReadonlyArray<readonly [string, unknown]> = [
	["single change", envelope({ id: WABA, changes: [messageChange(PHONE_A)] })],
	[
		"same phone twice (batched)",
		envelope(
			{ id: WABA, changes: [messageChange(PHONE_A), messageChange(PHONE_A)] },
			{ id: WABA, changes: [messageChange(PHONE_A)] },
		),
	],
	[
		"two phones (ambiguous)",
		envelope({
			id: WABA,
			changes: [messageChange(PHONE_A), messageChange(PHONE_B)],
		}),
	],
	[
		"two phones across entries",
		envelope(
			{ id: WABA, changes: [messageChange(PHONE_A)] },
			{ id: WABA, changes: [messageChange(PHONE_B)] },
		),
	],
	[
		"one phone plus a change without metadata",
		envelope({
			id: WABA,
			changes: [messageChange(PHONE_A), { field: "messages", value: {} }],
		}),
	],
	["empty phone id", envelope({ id: WABA, changes: [messageChange("")] })],
	[
		"numeric phone id (api quirk: passes through)",
		envelope({ id: WABA, changes: [messageChange(42)] }),
	],
	["no entry", { object: "whatsapp_business_account" }],
	["entry not an array", { entry: { id: WABA } }],
	["empty entry", envelope()],
	["entry without changes", envelope({ id: WABA })],
	[
		"changes not an array",
		envelope({ id: WABA, changes: { 0: messageChange(PHONE_A) } }),
	],
	["null entry", envelope(null)],
	["null change", envelope({ id: WABA, changes: [null] })],
	[
		"value null",
		envelope({ id: WABA, changes: [{ field: "messages", value: null }] }),
	],
	[
		"template status update",
		envelope({
			id: WABA,
			changes: [
				{
					field: "message_template_status_update",
					value: { event: "APPROVED" },
				},
			],
		}),
	],
	...[
		"message_template_quality_update",
		"message_template_components_update",
		"template_category_update",
		"template_correct_category_detection",
	].map(
		(field) =>
			[
				`template field ${field}`,
				envelope({ id: WABA, changes: [{ field }] }),
			] as const,
	),
	[
		"lifecycle change in the second entry",
		envelope(
			{ id: "200000000000009", changes: [messageChange(PHONE_A)] },
			{ id: WABA, changes: [{ field: "template_category_update" }] },
		),
	],
	[
		"lifecycle field with non-string entry id",
		envelope({
			id: 200000000000001,
			changes: [{ field: "template_category_update" }],
		}),
	],
	[
		"lifecycle field with empty entry id",
		envelope({ id: "", changes: [{ field: "template_category_update" }] }),
	],
	[
		"array change",
		envelope({ id: WABA, changes: [["template_category_update"]] }),
	],
	["field missing", envelope({ id: WABA, changes: [{}] })],
	[
		"uppercase field",
		envelope({ id: WABA, changes: [{ field: "TEMPLATE_CATEGORY_UPDATE" }] }),
	],
	[
		"changes object",
		envelope({ id: WABA, changes: { field: "template_category_update" } }),
	],
	["payload null", null],
	["payload undefined", undefined],
	["payload string", "entry"],
	["payload number", 7],
	[
		"payload array",
		[envelope({ id: WABA, changes: [messageChange(PHONE_A)] })],
	],
	["payload with throwing getters", hostile],
	["entry with throwing getters", envelope(hostile)],
	// Account-level fields (#1667).
	["MM_LITE_TERMS_SIGNED (business entry.id)", envelope(termsSignedEntry())],
	[
		"account_update without waba_info (entry.id is the WABA)",
		envelope({
			id: WABA,
			changes: [
				{ field: "account_update", value: { event: "ACCOUNT_VIOLATION" } },
			],
		}),
	],
	...[
		"account_alerts",
		"account_review_update",
		"business_capability_update",
		"phone_number_name_update",
		"phone_number_quality_update",
	].map(
		(field) =>
			[
				`account-level field ${field}`,
				envelope({ id: WABA, changes: [{ field, value: {} }] }),
			] as const,
	),
	[
		"two account-level WABAs (ambiguous)",
		envelope(termsSignedEntry(WABA), termsSignedEntry(WABA_B)),
	],
	[
		"same WABA twice (waba_info and entry.id)",
		envelope(termsSignedEntry(WABA), {
			id: WABA,
			changes: [{ field: "account_alerts", value: {} }],
		}),
	],
	[
		"non-numeric entry.id",
		envelope({ id: "waba-1", changes: [{ field: "account_alerts" }] }),
	],
	["non-numeric waba_info", envelope(termsSignedEntry("waba-1"))],
	[
		"numeric waba_info (non-string) falls back to the business entry.id",
		envelope(termsSignedEntry(200000000000001)),
	],
	["empty waba_info", envelope(termsSignedEntry(""))],
	[
		"waba_info null",
		envelope({
			id: WABA,
			changes: [{ field: "account_update", value: { waba_info: null } }],
		}),
	],
	[
		"account-level next to a messages change",
		envelope(
			{ id: WABA, changes: [messageChange(PHONE_A)] },
			termsSignedEntry(WABA),
		),
	],
	[
		"account-level change with a non-string entry.id",
		envelope({ id: 7, changes: [{ field: "account_alerts" }] }),
	],
	[
		"waba_info on a non-account-level field (ignored)",
		envelope({
			id: WABA,
			changes: [
				{ field: "messages", value: { waba_info: { waba_id: WABA_B } } },
			],
		}),
	],
	[
		"waba_info on account_alerts (any account-level field, as in the api)",
		envelope({
			id: WABA,
			changes: [
				{ field: "account_alerts", value: { waba_info: { waba_id: WABA_B } } },
			],
		}),
	],
];

describe("parity with apps/api/lib/meta-webhook.ts private helpers", () => {
	it.each(
		FIXTURES,
	)("extractUnambiguousPhoneNumberId: %s", (_label, payload) => {
		expect(extractUnambiguousPhoneNumberId(payload)).toEqual(
			apiExtractUnambiguousPhoneNumberId(payload),
		);
	});

	it.each(FIXTURES)("extractTemplateLifecycleWabaId: %s", (_label, payload) => {
		expect(extractTemplateLifecycleWabaId(payload)).toEqual(
			apiExtractTemplateLifecycleWabaId(payload),
		);
	});

	it.each(FIXTURES)("extractAccountLevelWabaId: %s", (_label, payload) => {
		expect(extractAccountLevelWabaId(payload)).toEqual(
			apiExtractAccountLevelWabaId(payload),
		);
	});

	it("fixtures exercise both outcomes of every helper", () => {
		const phones = FIXTURES.map(([, p]) => extractUnambiguousPhoneNumberId(p));
		const wabas = FIXTURES.map(([, p]) => extractTemplateLifecycleWabaId(p));
		const accounts = FIXTURES.map(([, p]) => extractAccountLevelWabaId(p));
		expect(phones).toContain(PHONE_A);
		expect(phones).toContain(undefined);
		expect(wabas).toContain(WABA);
		expect(wabas).toContain(undefined);
		expect(accounts).toContain(WABA);
		expect(accounts).toContain(undefined);
		// MM_LITE_TERMS_SIGNED as Meta sends it: waba_info wins over the business
		// entry.id. (A non-string waba_id falls back to entry.id, as in the api;
		// a business id matches no channel, so that fails closed.)
		expect(extractAccountLevelWabaId(envelope(termsSignedEntry()))).toBe(WABA);
	});

	it("same results on the parsed JSON body (what the ingress sees)", () => {
		for (const [, payload] of FIXTURES) {
			if (payload === undefined || payload === hostile) continue;
			let json: unknown;
			try {
				json = JSON.parse(JSON.stringify(payload));
			} catch {
				continue;
			}
			expect(extractUnambiguousPhoneNumberId(json)).toEqual(
				apiExtractUnambiguousPhoneNumberId(json),
			);
			expect(extractTemplateLifecycleWabaId(json)).toEqual(
				apiExtractTemplateLifecycleWabaId(json),
			);
			expect(extractAccountLevelWabaId(json)).toEqual(
				apiExtractAccountLevelWabaId(json),
			);
		}
	});
});

describe("parity: accountLevelInfoWabaId is the api's accountLevelChangeWabaIds pick", () => {
	// The api's per-change rule, rebuilt from accountLevelInfoWabaId: the
	// waba_info pick when it returns one, else entry.id. Over the shared
	// fixtures it must yield exactly the api's id sequence (or both throw).
	const viaQueue = (payload: unknown): (string | undefined)[] => {
		const ids: (string | undefined)[] = [];
		for (const entry of extractWebhookEntries(payload)) {
			const changes = Array.isArray(entry.changes) ? entry.changes : [];
			for (const change of changes) {
				if (!change || typeof change !== "object" || Array.isArray(change)) {
					continue;
				}
				if (!ACCOUNT_LEVEL_FIELDS.has(String(change.field ?? ""))) {
					// Non-account-level changes never name a routing WABA.
					expect(accountLevelInfoWabaId(change)).toBeUndefined();
					continue;
				}
				ids.push(
					accountLevelInfoWabaId(change) ??
						(typeof entry.id === "string" ? entry.id : undefined),
				);
			}
		}
		return ids;
	};
	const outcome = (fn: () => (string | undefined)[]) => {
		try {
			return { ids: fn() };
		} catch {
			return { threw: true };
		}
	};

	it.each(FIXTURES)("%s", (_label, payload) => {
		expect(outcome(() => viaQueue(payload))).toEqual(
			outcome(() => accountLevelChangeWabaIds(payload)),
		);
	});

	it("the fixtures exercise the waba_info pick, the entry.id fallback and no id", () => {
		const all = FIXTURES.flatMap(([, payload]) => {
			const result = outcome(() => accountLevelChangeWabaIds(payload));
			return "ids" in result ? (result.ids ?? []) : [];
		});
		expect(all).toContain(WABA);
		expect(all).toContain(WABA_B);
		expect(all).toContain(BUSINESS);
		expect(all).toContain(undefined);
	});
});

describe("accountLevelInfoWabaId (worker D-7 tenant check)", () => {
	it("returns waba_info.waba_id of an account-level change, so a business entry.id is not looked up", () => {
		expect(accountLevelInfoWabaId(termsSignedEntry().changes[0])).toBe(WABA);
		expect(
			accountLevelInfoWabaId({
				field: "account_alerts",
				value: { waba_info: { waba_id: WABA_B } },
			}),
		).toBe(WABA_B);
	});

	it.each([
		[
			"no waba_info (routes by entry.id)",
			{ field: "account_update", value: {} },
		],
		["empty waba_id", termsSignedEntry("").changes[0]],
		["non-string waba_id", termsSignedEntry(42).changes[0]],
		[
			"not an account-level field",
			{ field: "messages", value: { waba_info: { waba_id: WABA } } },
		],
		["null", null],
		["array", ["account_update"]],
		["throwing getters", hostile],
	])("is undefined for %s", (_label, change) => {
		expect(accountLevelInfoWabaId(change)).toBeUndefined();
	});
});

describe("sha256Hex", () => {
	it("hashes bytes and UTF-8 strings identically", () => {
		expect(sha256Hex("")).toBe(
			"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
		);
		const text = '{"entry":[{"id":"ciao ✓ è"}]}';
		expect(sha256Hex(Buffer.from(text, "utf8"))).toBe(sha256Hex(text));
		expect(sha256Hex(new Uint8Array(Buffer.from(text, "utf8")))).toBe(
			sha256Hex(text),
		);
		expect(sha256Hex(text)).toMatch(/^[0-9a-f]{64}$/);
	});
});

const SECRET = "test-app-secret-0123456789"; // dummy, non-functional
const BODY = JSON.stringify(
	envelope({ id: WABA, changes: [messageChange(PHONE_A)] }),
);
const sign = (body: string | Uint8Array, secret = SECRET) =>
	`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

describe("isWellFormedMetaSignature", () => {
	it("accepts exactly sha256=<64 lowercase hex>", () => {
		expect(isWellFormedMetaSignature(sign(BODY))).toBe(true);
		expect(isWellFormedMetaSignature(`sha256=${"0".repeat(64)}`)).toBe(true);
	});

	it.each([
		["uppercase hex", sign(BODY).toUpperCase().replace("SHA256=", "sha256=")],
		["63 hex", sign(BODY).slice(0, -1)],
		["65 hex", `${sign(BODY)}0`],
		["missing prefix", sign(BODY).slice("sha256=".length)],
		["sha1 prefix", sign(BODY).replace("sha256=", "sha1=")],
		["trailing newline", `${sign(BODY)}\n`],
		["leading space", ` ${sign(BODY)}`],
		["empty", ""],
		["null", null],
		["number", 1],
	])("rejects %s", (_label, header) => {
		expect(isWellFormedMetaSignature(header as never)).toBe(false);
	});
});

describe("verifyMetaSignature", () => {
	const bytes = Buffer.from(BODY, "utf8");

	it("accepts the HMAC of the exact bytes, comparing equal-length buffers in constant time", () => {
		expect(verifyMetaSignature(bytes, sign(BODY), SECRET)).toBe(true);
		expect(
			verifyMetaSignature(new Uint8Array(bytes), sign(bytes), SECRET),
		).toBe(true);
		const calls = vi.mocked(timingSafeEqual).mock.calls;
		expect(calls.length).toBeGreaterThan(0);
		for (const [a, b] of calls) {
			expect((a as Uint8Array).byteLength).toBe((b as Uint8Array).byteLength);
		}
	});

	it.each([
		["wrong secret", bytes, sign(BODY, "another-app-secret-000"), SECRET],
		[
			"wrong body (one byte)",
			Buffer.from(BODY.replace(PHONE_A, PHONE_B)),
			sign(BODY),
			SECRET,
		],
		[
			"uppercase hex of the right digest",
			bytes,
			`sha256=${sign(BODY).slice(7).toUpperCase()}`,
			SECRET,
		],
		["wrong length", bytes, sign(BODY).slice(0, -2), SECRET],
		["missing prefix", bytes, sign(BODY).slice(7), SECRET],
		["empty secret", bytes, sign(BODY, ""), ""],
		["non-string secret", bytes, sign(BODY), undefined],
		["non-string header", bytes, null, SECRET],
		["string body instead of bytes", BODY, sign(BODY), SECRET],
	])("rejects %s", (_label, body, header, secret) => {
		expect(
			verifyMetaSignature(body as never, header as never, secret as never),
		).toBe(false);
	});

	it("is false, never an exception, for hostile bodies", () => {
		const trap = new Proxy(new Uint8Array(bytes), {
			getPrototypeOf() {
				throw new Error("trap");
			},
		});
		const transparent = new Proxy(new Uint8Array(bytes), {});
		for (const body of [trap, transparent]) {
			expect(() =>
				verifyMetaSignature(body as never, sign(BODY), SECRET),
			).not.toThrow();
			expect(verifyMetaSignature(body as never, sign(BODY), SECRET)).toBe(
				false,
			);
		}
	});

	it("rejects malformed headers before any comparison", () => {
		verifyMetaSignature(bytes, sign(BODY).slice(0, -2), SECRET);
		verifyMetaSignature(bytes, "sha256=zz", SECRET);
		expect(vi.mocked(timingSafeEqual)).not.toHaveBeenCalled();
	});

	it("agrees with the api's isMetaSignatureValid on the same deliveries", () => {
		const headers = [
			sign(BODY),
			sign(BODY, "another-app-secret-000"),
			sign(`${BODY} `),
			sign(BODY).toUpperCase(),
			sign(BODY).slice(0, -1),
			"sha256=",
			"",
		];
		for (const header of headers) {
			for (const secret of [SECRET, "another-app-secret-000"]) {
				expect(verifyMetaSignature(bytes, header, secret)).toBe(
					apiIsMetaSignatureValid(BODY, header, secret),
				);
			}
		}
	});
});

describe("drift guard: apps/api/lib/meta-webhook.ts helpers", () => {
	const here = dirname(fileURLToPath(import.meta.url));
	const apiFile = join(here, "../../../apps/api/lib/meta-webhook.ts");
	const HELPERS = [
		"MetaWebhookChange",
		"MetaWebhookEntry",
		"extractWebhookEntries",
		"uniqueStrings",
		"extractUnambiguousPhoneNumberId",
		"TEMPLATE_LIFECYCLE_FIELDS",
		"extractTemplateLifecycleWabaId",
		"ACCOUNT_LEVEL_FIELDS",
		"accountLevelChangeWabaIds",
		"extractAccountLevelWabaId",
	];

	/** `const|type <name> = …;` up to its closing `;`, without `export`, whitespace collapsed. */
	const declaration = (source: string, name: string): string | null => {
		const start = source.search(
			new RegExp(`^(?:export )?(?:const|type) ${name}\\b`, "m"),
		);
		if (start < 0) return null;
		let depth = 0;
		let quote: string | null = null;
		for (let index = start; index < source.length; index += 1) {
			const char = source.charAt(index);
			if (quote) {
				if (char === "\\") index += 1;
				else if (char === quote) quote = null;
			} else if (char === '"' || char === "'" || char === "`") {
				quote = char;
			} else if ("([{".includes(char)) {
				depth += 1;
			} else if (")]}".includes(char)) {
				depth -= 1;
			} else if (char === ";" && depth === 0) {
				return source
					.slice(start, index + 1)
					.replace(/^export /, "")
					.replace(/\s+/g, " ");
			}
		}
		return null;
	};

	it.skipIf(!existsSync(apiFile))(
		"@repo/queue/meta keeps the api helpers' exact source text",
		() => {
			const api = readFileSync(apiFile, "utf8");
			const queue = readFileSync(join(here, "meta.ts"), "utf8");
			for (const name of HELPERS) {
				const expected = declaration(api, name);
				expect(expected, `${name} in apps/api`).not.toBeNull();
				// On failure: port the api change to meta.ts (and the verbatim
				// copy above), or retire the api helper at R2 and delete this guard.
				expect(declaration(queue, name), name).toBe(expected);
			}
		},
	);
});
