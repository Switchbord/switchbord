// BORD-1091 (ADR Q §3.2): with OUTBOX_DOORBELL unset/off the doorbell does no
// SQS work at all — `@repo/queue/sqs` is never imported, no client, no
// credential lookup, no send — and every enqueue site issues byte-identical
// PostgREST requests. The fixtures under __fixtures__/outbox-doorbell-flag-off
// were recorded by this file on the base commit (e2496817), before the
// doorbell existed; a mismatch means a site changed its flag-off requests.
// Site 8 was re-recorded in v0.18.210: webhook processing's
// resolveWorkspaceContext no longer reads workspaces.metadata and checks the
// channel with an id-only read (no enqueue request changed).
//
// The same module runs in every runtime that imports packages/database, so the
// proof runs with the env shaped like each: app/api on Vercel (VERCEL=1,
// NODE_ENV=production) and the worker on ECS (no VERCEL).
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	FIXED_NOW,
	normalizeRequests,
	runSite,
	SITES,
} from "./support/outbox-doorbell-harness";

const sqs = vi.hoisted(() => ({
	loaded: false,
	transports: 0,
	credentialLookups: 0,
	sends: 0,
}));

vi.mock("@repo/queue/sqs", () => {
	sqs.loaded = true;
	return {
		createSqsTransport: () => {
			sqs.transports += 1;
			return {
				region: "eu-south-1",
				send: async () => {
					sqs.sends += 1;
					return { messageId: "m" };
				},
			};
		},
		resolveQueueCredentials: () => {
			sqs.credentialLookups += 1;
			return undefined;
		},
	};
});
vi.mock("../../broadcast", () => ({
	broadcastEvent: vi.fn(async () => undefined),
}));
vi.mock("../../classifier", () => ({
	classifyAndTagMessage: vi.fn(async () => undefined),
}));

const TEMPLATE =
	"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell-{lane}";

const RUNTIMES: ReadonlyArray<{
	readonly name: string;
	readonly env: Readonly<Record<string, string | undefined>>;
}> = [
	{
		// Vercel Production with every other doorbell setting present.
		name: "app/api on Vercel, OUTBOX_DOORBELL unset",
		env: {
			VERCEL: "1",
			NODE_ENV: "production",
			OUTBOX_DOORBELL: undefined,
			OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE: TEMPLATE,
			OUTBOX_DOORBELL_AWS_ROLE_ARN:
				"arn:aws:iam::123456789012:role/sb12-vercel-outbox",
		},
	},
	{
		name: "worker on ECS, OUTBOX_DOORBELL=off",
		env: {
			VERCEL: undefined,
			NODE_ENV: "production",
			OUTBOX_DOORBELL: "off",
			OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE: TEMPLATE,
		},
	},
	{
		name: "worker on ECS, OUTBOX_DOORBELL=true (not a valid value)",
		env: {
			VERCEL: undefined,
			NODE_ENV: "production",
			OUTBOX_DOORBELL: "true",
		},
	},
];

const fixturePath = (siteId: string) =>
	`./__fixtures__/outbox-doorbell-flag-off/${siteId}.snap`;

describe.each(RUNTIMES)("flag off — $name", ({ env }) => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date(FIXED_NOW));
		for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		vi.spyOn(console, "log");
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it.each(SITES)("$id: base-identical requests, no SQS work", async (site) => {
		const { requests } = await runSite(site);

		expect(requests.length).toBeGreaterThan(0);
		await expect(
			`${JSON.stringify(normalizeRequests(requests), null, "\t")}\n`,
		).toMatchFileSnapshot(fixturePath(site.id));
		expect(sqs).toEqual({
			loaded: false,
			transports: 0,
			credentialLookups: 0,
			sends: 0,
		});
		const doorbellLogs = vi
			.mocked(console.log)
			.mock.calls.filter((call) => String(call[0]).includes("outbox.doorbell"));
		expect(doorbellLogs).toEqual([]);
	});

	it("direct rings return at once without importing the SQS transport", async () => {
		// Variable specifier: the module is new in BORD-1091 (this test is RED on base).
		const modulePath = "../outbox-doorbell";
		const doorbell = await import(/* @vite-ignore */ modulePath);
		expect(doorbell.isOutboxDoorbellEnabled()).toBe(false);
		await doorbell.ringOutboxDoorbell({
			id: "6f9c2a52-4d1e-4c55-9a3e-0b7d2f1e8c41",
			jobType: "message.dispatch",
			workspaceId: "0b7d2f1e-4d1e-4c55-9a3e-6f9c2a528c41",
		});
		await doorbell.ringOutboxDoorbellsForRows([
			{ id: "job-1", job_type: "agent.run", workspace_id: "ws-1" },
		]);
		await doorbell.ringAcceptedDraftDispatchDoorbell(
			{ action: "accepted", outbox_job_id: "job-2" },
			"ws-1",
		);
		const from = vi.fn();
		await doorbell.ringOutboxDoorbellByDedupeKey({ from } as never, {
			workspaceId: "ws-1",
			dedupeKey: "conv-1:msg-1",
			writeError: null,
		});
		expect(from).not.toHaveBeenCalled();
		expect(sqs.loaded).toBe(false);
		expect(sqs.sends).toBe(0);
	});
});

afterAll(() => {
	// Whole file: the SDK transport module was never loaded.
	expect(sqs.loaded).toBe(false);
});
