import { describe, expect, it } from "vitest";
import {
	buildRawWebhookKey,
	type DoorbellMessage,
	doorbellMessageSchema,
	type IngestMessage,
	ingestMessageSchema,
	parseDoorbellMessage,
	parseIngestMessage,
	RAW_METADATA_KEYS,
	RAW_WEBHOOK_PREFIX,
	WEBHOOK_SOURCES,
} from "./index";

// Generated ids and hashes, no real data.
const JOB_ID = "6a1f0c9e-2b7d-4f3a-8e5c-1d2b3c4d5e6f";
const WORKSPACE_ID = "9c8b7a6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d";
const SHA = `${"a".repeat(32)}0123456789abcdef0123456789abcdef`;

const doorbell: DoorbellMessage = {
	jobId: JOB_ID,
	kind: "message.dispatch",
	lane: "realtime",
	workspaceId: WORKSPACE_ID,
	enqueuedAt: "2026-11-18T10:00:00.123Z",
};

const ingest: IngestMessage = {
	s3Key: `webhook-raw/2026/11/18/${SHA}.json`,
	sha256: SHA,
	receivedAt: "2026-11-18T10:00:00.123Z",
	phoneNumberId: "100000000000001",
};

const body = (value: unknown) => JSON.stringify(value);

/** Deterministic PRNG (mulberry32), so the fuzz run is reproducible. */
const prng = (seed: number) => {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
};

const JUNK: readonly unknown[] = [
	null,
	0,
	-1,
	1.5,
	true,
	"",
	" ",
	"x".repeat(5000),
	[],
	{},
	["realtime"],
	{ nested: true },
	"2026-11-18",
	"DROP TABLE",
	"\n",
];

describe("doorbell message (C3)", () => {
	it("round-trips a valid message", () => {
		expect(parseDoorbellMessage(body(doorbell))).toEqual(doorbell);
	});

	it("accepts PostgREST timestamptz output (microseconds, +00:00 offset)", () => {
		const fromPostgrest = {
			...doorbell,
			enqueuedAt: "2026-11-18T10:00:00.123456+00:00",
		};
		expect(parseDoorbellMessage(body(fromPostgrest))).toEqual(fromPostgrest);
	});

	it("accepts every lane and rejects others", () => {
		for (const lane of ["realtime", "status", "bulk", "ai"]) {
			expect(parseDoorbellMessage(body({ ...doorbell, lane }))?.lane).toBe(
				lane,
			);
		}
		for (const lane of ["REALTIME", "urgent", "", null, 1]) {
			expect(parseDoorbellMessage(body({ ...doorbell, lane }))).toBeNull();
		}
	});

	it("strips unknown keys (forward compatible producers)", () => {
		const parsed = parseDoorbellMessage(
			body({ ...doorbell, v: 2, priority: 10, payload: { secret: "x" } }),
		);
		expect(parsed).toEqual(doorbell);
		expect(Object.keys(parsed ?? {}).sort()).toEqual([
			"enqueuedAt",
			"jobId",
			"kind",
			"lane",
			"workspaceId",
		]);
	});

	it.each([
		["jobId", 42],
		["jobId", "not-a-uuid"],
		["jobId", `${JOB_ID}x`],
		["workspaceId", null],
		["workspaceId", "9c8b7a6d5e4f4a3b9c2d1e0f9a8b7c6d"],
		["kind", ""],
		["kind", "message dispatch"],
		["kind", 'message.dispatch\n{"event":"forged"}'],
		["kind", "k".repeat(129)],
		["kind", 7],
		["enqueuedAt", "2026-11-18T10:00:00"],
		["enqueuedAt", "2026-02-30T10:00:00Z"],
		["enqueuedAt", "yesterday"],
		["enqueuedAt", 1763460000000],
	])("rejects %s = %j", (field, value) => {
		expect(
			parseDoorbellMessage(body({ ...doorbell, [field]: value })),
		).toBeNull();
	});

	it.each([
		"jobId",
		"kind",
		"lane",
		"workspaceId",
		"enqueuedAt",
	])("rejects a message without %s", (field) => {
		const partial: Record<string, unknown> = { ...doorbell };
		delete partial[field];
		expect(parseDoorbellMessage(body(partial))).toBeNull();
	});

	it.each([
		["non-JSON", "{jobId:"],
		["JSON null", "null"],
		["JSON array", body([doorbell])],
		["JSON string", body(body(doorbell))],
		["empty", ""],
		["oversized", body({ ...doorbell, pad: "p".repeat(10_000) })],
	])("returns null for %s bodies", (_label, raw) => {
		expect(parseDoorbellMessage(raw)).toBeNull();
	});

	it("returns null (never throws) for non-string input", () => {
		for (const raw of [undefined, null, 1, {}, Buffer.from(body(doorbell))]) {
			expect(parseDoorbellMessage(raw as never)).toBeNull();
		}
	});

	it("fuzz: never throws; every accepted message re-validates", () => {
		const random = prng(1091);
		const fields = Object.keys(doorbell);
		for (let i = 0; i < 2000; i++) {
			const candidate: Record<string, unknown> = { ...doorbell };
			const mutations = 1 + Math.floor(random() * 3);
			for (let m = 0; m < mutations; m++) {
				const field = fields[Math.floor(random() * fields.length)] ?? "jobId";
				if (random() < 0.2) delete candidate[field];
				else candidate[field] = JUNK[Math.floor(random() * JUNK.length)];
			}
			const raw =
				random() < 0.1
					? body(candidate).slice(0, Math.floor(random() * 80))
					: body(candidate);
			const parsed = parseDoorbellMessage(raw);
			if (parsed !== null) {
				expect(doorbellMessageSchema.safeParse(parsed).success).toBe(true);
			}
		}
	});
});

describe("ingest message (C3)", () => {
	it("round-trips a valid message, phoneNumberId string or null", () => {
		expect(parseIngestMessage(body(ingest))).toEqual(ingest);
		const ambiguous = { ...ingest, phoneNumberId: null };
		expect(parseIngestMessage(body(ambiguous))).toEqual(ambiguous);
	});

	it("strips unknown keys", () => {
		expect(
			parseIngestMessage(body({ ...ingest, source: "meta", extra: [1] })),
		).toEqual(ingest);
	});

	it.each([
		["sha256", SHA.toUpperCase()],
		["sha256", SHA.slice(1)],
		["sha256", `${SHA}0`],
		["sha256", `${SHA.slice(1)}g`],
		["sha256", 1],
		["s3Key", `webhook-raw/2026/11/18/${"b".repeat(64)}.json`],
		["s3Key", `webhook-raw/2026/11/18/${SHA}`],
		["s3Key", `other-prefix/2026/11/18/${SHA}.json`],
		["s3Key", `webhook-raw/2026/11/18/../${SHA}.json`],
		["s3Key", `webhook-raw/26/11/18/${SHA}.json`],
		["s3Key", `/webhook-raw/2026/11/18/${SHA}.json`],
		["s3Key", null],
		["receivedAt", "2026-13-01T00:00:00Z"],
		["receivedAt", "18/11/2026"],
		["receivedAt", ""],
		["phoneNumberId", ""],
		["phoneNumberId", 100000000000001],
		["phoneNumberId", "p".repeat(129)],
	])("rejects %s = %j", (field, value) => {
		expect(parseIngestMessage(body({ ...ingest, [field]: value }))).toBeNull();
	});

	it.each([
		"s3Key",
		"sha256",
		"receivedAt",
		"phoneNumberId",
	])("rejects a message without %s", (field) => {
		const partial: Record<string, unknown> = { ...ingest };
		delete partial[field];
		expect(parseIngestMessage(body(partial))).toBeNull();
	});

	it("returns null for non-JSON, oversized and non-string bodies", () => {
		expect(parseIngestMessage("not json")).toBeNull();
		expect(
			parseIngestMessage(body({ ...ingest, pad: "p".repeat(10_000) })),
		).toBeNull();
		expect(parseIngestMessage(undefined as never)).toBeNull();
	});

	it("schema output equals parser output", () => {
		expect(ingestMessageSchema.parse(ingest)).toEqual(
			parseIngestMessage(body(ingest)),
		);
	});
});

describe("raw webhook keys", () => {
	it("builds webhook-raw/yyyy/mm/dd/<sha256>.json in UTC", () => {
		expect(buildRawWebhookKey(SHA, new Date("2026-01-02T23:59:59.999Z"))).toBe(
			`webhook-raw/2026/01/02/${SHA}.json`,
		);
		// 23:30 at UTC-02:00 is already the next day in UTC.
		expect(buildRawWebhookKey(SHA, new Date("2026-01-02T23:30:00-02:00"))).toBe(
			`webhook-raw/2026/01/03/${SHA}.json`,
		);
	});

	it("produces keys the ingest schema accepts", () => {
		const key = buildRawWebhookKey(SHA, new Date("2026-11-18T10:00:00Z"));
		expect(key.startsWith(RAW_WEBHOOK_PREFIX)).toBe(true);
		expect(parseIngestMessage(body({ ...ingest, s3Key: key }))).not.toBeNull();
	});

	it("rejects a malformed hash or an invalid date", () => {
		expect(() => buildRawWebhookKey(SHA.toUpperCase(), new Date())).toThrow(
			RangeError,
		);
		expect(() => buildRawWebhookKey("../../etc", new Date())).toThrow(
			RangeError,
		);
		expect(() => buildRawWebhookKey(SHA, new Date("nope"))).toThrow(RangeError);
	});

	it("pins the prefix, metadata keys and sources (S3 object metadata contract)", () => {
		expect(RAW_WEBHOOK_PREFIX).toBe("webhook-raw/");
		expect(RAW_METADATA_KEYS).toEqual({
			source: "source",
			signature: "hub-signature-256",
			workspaceHint: "w",
			edgeKey: "edge-key",
			receivedAt: "received-at",
		});
		expect(WEBHOOK_SOURCES).toEqual(["meta", "whatsapp"]);
	});
});
