import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	AI_LANE_JOB_TYPES,
	DOORBELL_LANES,
	type DoorbellLane,
	doorbellLaneFor,
	REALTIME_WEBHOOK_TOPICS,
} from "./index";

// Generated ids, no real data.
const ID = "0b6f3a52-4c1d-4e8a-9f2b-7d5e6c4b3a21";
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");

type Case = readonly [
	label: string,
	jobType: string,
	payload: unknown,
	lane: DoorbellLane,
];

// ADR Q §3.2 (F4 enqueue inventory) plus every job type the outbox processor
// handles (packages/database/src/adapters/outbox.ts).
const INVENTORY_CASES: readonly Case[] = [
	[
		"inbound messages webhook",
		"process_webhook_event",
		{ webhookEventId: ID, topic: "messages", messageCount: 1, statusCount: 0 },
		"realtime",
	],
	[
		"user_preferences webhook",
		"process_webhook_event",
		{ topic: "user_preferences" },
		"realtime",
	],
	[
		"status webhook",
		"process_webhook_event",
		{ webhookEventId: ID, topic: "message_status", statusCount: 3 },
		"status",
	],
	[
		"account alert webhook",
		"process_webhook_event",
		{ topic: "account_alerts" },
		"status",
	],
	[
		"template lifecycle webhook",
		"process_webhook_event",
		{ topic: "message_template_status_update" },
		"status",
	],
	[
		"unknown-topic webhook",
		"process_webhook_event",
		{ topic: "unknown" },
		"status",
	],
	["webhook replay", "webhook.replay", { webhookEventId: ID }, "status"],
	[
		"operator text send",
		"message.dispatch",
		{ sendMode: "text", messageId: ID },
		"realtime",
	],
	[
		"operator template send (draft accept RPC, approve route)",
		"message.dispatch",
		{ sendMode: "template", messageId: ID },
		"realtime",
	],
	[
		"campaign template send",
		"message.dispatch",
		{
			sendMode: "template",
			campaignId: ID,
			campaignRecipientId: ID,
			batchKey: "batch-1",
		},
		"bulk",
	],
	["reaction send", "message.reaction.dispatch", { messageId: ID }, "realtime"],
	["campaign dispatch", "campaign.dispatch", { campaignId: ID }, "bulk"],
	["contacts import", "contacts.import.process", {}, "bulk"],
	["CTWA enrichment", "ctwa.attribution.enrich", {}, "bulk"],
	["Meta CAPI dispatch", "meta.capi.dispatch", {}, "bulk"],
	["journey resume", "journey.resume", {}, "bulk"],
	["journey trigger", "journey_trigger", {}, "bulk"],
	["legacy journey trigger", "journey.trigger.legacy", {}, "bulk"],
	["emarsys event", "emarsys.event.process", {}, "bulk"],
	["template sync", "template.sync", {}, "bulk"],
	["GB-agent draft run", "connector.draft_run", {}, "ai"],
	["proactive draft", "connector.proactive_draft", {}, "ai"],
	["agent run", "agent.run", {}, "ai"],
	["campaign responder draft", "campaign.responder.draft", {}, "ai"],
	["audio transcription", "audio.transcribe", {}, "ai"],
	[
		"unknown job type, even with realtime-looking payload",
		"some.future.job",
		{ topic: "messages", sendMode: "text" },
		"bulk",
	],
	["empty job type", "", {}, "bulk"],
];

// Edge cases of claim_next_realtime_outbox_job_leased
// (20261116120001_outbox_fenced_leases.sql:170-194), evaluated as Postgres
// evaluates the jsonb operators on the stored (JSON-serialised) payload.
const PREDICATE_CASES: readonly Case[] = [
	[
		"topic is case-sensitive",
		"process_webhook_event",
		{ topic: "Messages" },
		"status",
	],
	["topic missing", "process_webhook_event", {}, "status"],
	["topic JSON null", "process_webhook_event", { topic: null }, "status"],
	[
		"topic not a string",
		"process_webhook_event",
		{ topic: ["messages"] },
		"status",
	],
	[
		"topic with toJSON() → stored as the string",
		"process_webhook_event",
		{ topic: { toJSON: () => "messages" } },
		"realtime",
	],
	[
		"webhook payload is an array",
		"process_webhook_event",
		[{ topic: "messages" }],
		"status",
	],
	["webhook payload null", "process_webhook_event", null, "status"],
	["webhook payload missing", "process_webhook_event", undefined, "status"],
	["sendMode media", "message.dispatch", { sendMode: "media" }, "realtime"],
	[
		"sendMode is case-sensitive (Template ≠ template)",
		"message.dispatch",
		{ sendMode: "Template", campaignId: ID },
		"realtime",
	],
	["sendMode empty string", "message.dispatch", { sendMode: "" }, "realtime"],
	["sendMode number", "message.dispatch", { sendMode: 1 }, "realtime"],
	// `->>` of a JSON object/array is its text ('{}', '[]'), not null.
	["sendMode JSON object", "message.dispatch", { sendMode: {} }, "realtime"],
	["sendMode JSON array", "message.dispatch", { sendMode: [] }, "realtime"],
	["sendMode missing", "message.dispatch", { messageId: ID }, "bulk"],
	["sendMode JSON null", "message.dispatch", { sendMode: null }, "bulk"],
	[
		"sendMode undefined (dropped by JSON.stringify)",
		"message.dispatch",
		{ sendMode: undefined },
		"bulk",
	],
	[
		"sendMode NaN (serialised as null)",
		"message.dispatch",
		{ sendMode: Number.NaN },
		"bulk",
	],
	[
		"non-template send ignores campaign markers",
		"message.dispatch",
		{ sendMode: "text", campaignId: ID, macroTag: "campaign" },
		"realtime",
	],
	[
		"template + campaignId",
		"message.dispatch",
		{ sendMode: "template", campaignId: ID },
		"bulk",
	],
	[
		"template + campaignRecipientId",
		"message.dispatch",
		{ sendMode: "template", campaignRecipientId: ID },
		"bulk",
	],
	[
		"template + batchKey",
		"message.dispatch",
		{ sendMode: "template", batchKey: "batch-7" },
		"bulk",
	],
	[
		"template + macroTag campaign",
		"message.dispatch",
		{ sendMode: "template", macroTag: "campaign" },
		"bulk",
	],
	[
		"template + macroTag CAMPAIGN (lower())",
		"message.dispatch",
		{ sendMode: "template", macroTag: "CAMPAIGN" },
		"bulk",
	],
	[
		"template + macroTag Campaign (lower())",
		"message.dispatch",
		{ sendMode: "template", macroTag: "Campaign" },
		"bulk",
	],
	[
		"template + marker key with JSON null value (key exists)",
		"message.dispatch",
		{ sendMode: "template", campaignId: null },
		"bulk",
	],
	[
		"template + marker key undefined (dropped by JSON.stringify)",
		"message.dispatch",
		{ sendMode: "template", campaignId: undefined, batchKey: undefined },
		"realtime",
	],
	[
		"template + boxed String sendMode (JSON unboxes it)",
		"message.dispatch",
		{ sendMode: new String("template"), campaignId: ID },
		"bulk",
	],
	[
		"template + other macroTag",
		"message.dispatch",
		{ sendMode: "template", macroTag: "follow_up" },
		"realtime",
	],
	[
		"template + macroTag with whitespace",
		"message.dispatch",
		{ sendMode: "template", macroTag: " campaign" },
		"realtime",
	],
	[
		"template + macroTag JSON null (coalesce → '')",
		"message.dispatch",
		{ sendMode: "template", macroTag: null },
		"realtime",
	],
	[
		"template + macroTag not a string",
		"message.dispatch",
		{ sendMode: "template", macroTag: ["campaign"] },
		"realtime",
	],
	[
		"template + macroTag with U+0130 (Postgres lower() gives campaign)",
		"message.dispatch",
		{ sendMode: "template", macroTag: "CAMPA\u0130GN" },
		"bulk",
	],
	[
		"template + macroTag with i + U+0307 (Postgres keeps the dot)",
		"message.dispatch",
		{ sendMode: "template", macroTag: "campai\u0307gn" },
		"realtime",
	],
	[
		"dispatch payload is an array",
		"message.dispatch",
		[{ sendMode: "text" }],
		"bulk",
	],
	["dispatch payload is a string", "message.dispatch", "sendMode", "bulk"],
	["reaction with any payload", "message.reaction.dispatch", null, "realtime"],
];

describe("DOORBELL_LANES", () => {
	it("are the four planned BORD-1091 lanes, in contract order", () => {
		expect(DOORBELL_LANES).toEqual(["realtime", "status", "bulk", "ai"]);
	});

	it("AI lane = the worker's slow job types", () => {
		expect([...AI_LANE_JOB_TYPES].sort()).toEqual([
			"agent.run",
			"audio.transcribe",
			"campaign.responder.draft",
			"connector.draft_run",
			"connector.proactive_draft",
		]);
	});
});

describe("doorbellLaneFor", () => {
	it.each(
		INVENTORY_CASES,
	)("inventory: %s (%s) → %s", (_l, jobType, payload, lane) => {
		expect(doorbellLaneFor({ jobType, payload })).toBe(lane);
	});

	it.each(
		PREDICATE_CASES,
	)("predicate: %s (%s) → %s", (_l, jobType, payload, lane) => {
		expect(doorbellLaneFor({ jobType, payload })).toBe(lane);
	});

	it("classifies a payload exactly like its stored JSON", () => {
		for (const [, jobType, payload] of [
			...INVENTORY_CASES,
			...PREDICATE_CASES,
		]) {
			if (payload === undefined) continue;
			const stored: unknown = JSON.parse(JSON.stringify(payload));
			expect(doorbellLaneFor({ jobType, payload: stored })).toBe(
				doorbellLaneFor({ jobType, payload }),
			);
		}
	});

	it("ignores priority: lanes follow the claim predicate, not the priority (inverted priorities)", () => {
		// Same TEMPLATE_DISPATCH priority, different lanes; a high-priority
		// campaign send stays bulk and a low-priority operator send stays realtime.
		const operatorTemplate = {
			jobType: "message.dispatch",
			payload: { sendMode: "template", priority: 90 },
			priority: 90,
		};
		const campaignTemplate = {
			jobType: "message.dispatch",
			payload: { sendMode: "template", campaignId: ID, priority: 1 },
			priority: 1,
		};
		expect(doorbellLaneFor(operatorTemplate)).toBe("realtime");
		expect(doorbellLaneFor(campaignTemplate)).toBe("bulk");
	});

	it("never throws and always returns a contract lane", () => {
		const hostile = new Proxy(
			{},
			{
				get() {
					throw new Error("boom");
				},
				has() {
					throw new Error("boom");
				},
				getOwnPropertyDescriptor() {
					throw new Error("boom");
				},
			},
		);
		for (const jobType of ["process_webhook_event", "message.dispatch"]) {
			for (const payload of [hostile, 42, true, Symbol("x"), () => 1]) {
				const lane = doorbellLaneFor({ jobType, payload });
				expect(DOORBELL_LANES).toContain(lane);
			}
		}
	});
});

describe("drift guards (fail when the SQL or the worker changes without the classifier)", () => {
	const migrationsDir = join(repoRoot, "supabase/migrations");
	const workerFile = join(repoRoot, "apps/worker/src/worker.ts");

	it.skipIf(!existsSync(migrationsDir))(
		"mirrors the newest claim_next_realtime_outbox_job_leased predicate",
		() => {
			const marker =
				"create or replace function public.claim_next_realtime_outbox_job_leased(";
			const newest = readdirSync(migrationsDir)
				.filter((file) => file.endsWith(".sql"))
				.sort()
				.filter((file) =>
					readFileSync(join(migrationsDir, file), "utf8").includes(marker),
				)
				.at(-1);
			expect(newest).toBeDefined();
			const sql = readFileSync(join(migrationsDir, newest ?? ""), "utf8");
			const fn = sql.slice(sql.indexOf(marker));
			const predicate = fn
				.slice(
					fn.indexOf("job_type = 'process_webhook_event'"),
					fn.indexOf("order by priority asc"),
				)
				.replace(/\s+/g, " ")
				.trim();
			expect(predicate).toBe(
				[
					"job_type = 'process_webhook_event'",
					"and payload->>'topic' in ('messages', 'user_preferences') )",
					"or ( job_type = 'message.dispatch'",
					"and ( ( payload ? 'sendMode' and payload->>'sendMode' <> 'template' )",
					"or ( payload->>'sendMode' = 'template'",
					"and not ( payload ? 'campaignId' or payload ? 'campaignRecipientId'",
					"or payload ? 'batchKey'",
					"or lower(coalesce(payload->>'macroTag', '')) = 'campaign' ) ) ) )",
					"or job_type = 'message.reaction.dispatch' )",
				].join(" "),
			);
			// The classifier's topic set is exactly the SQL list (no extra topic).
			const sqlTopics = [
				...(
					predicate.match(/payload->>'topic' in \(([^)]*)\)/)?.[1] ?? ""
				).matchAll(/'([^']*)'/g),
			].map((entry) => entry[1]);
			expect([...REALTIME_WEBHOOK_TOPICS].sort()).toEqual(sqlTopics.sort());
		},
	);

	it.skipIf(!existsSync(workerFile))(
		"AI lane matches apps/worker SLOW_OUTBOX_JOB_TYPES",
		() => {
			const source = readFileSync(workerFile, "utf8");
			const match = source.match(/const SLOW_OUTBOX_JOB_TYPES = \[([^\]]*)\]/);
			if (!match) {
				// Once the worker imports the list from @repo/queue there is nothing to compare.
				expect(source).toContain("AI_LANE_JOB_TYPES");
				return;
			}
			const workerTypes = [...(match[1] ?? "").matchAll(/"([^"]+)"/g)].map(
				(entry) => entry[1],
			);
			expect([...workerTypes].sort()).toEqual([...AI_LANE_JOB_TYPES].sort());
		},
	);
});
