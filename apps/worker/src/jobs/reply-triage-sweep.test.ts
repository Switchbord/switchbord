import type {
	ConversationReplyTriageRow,
	ConversationReplyTriageWrite,
	createAdminClient,
	ReplyTriageCandidate,
	ReplyTriageContextMessage,
	ReplyTriageSettings,
} from "@repo/database";
import { describe, expect, it, vi } from "vitest";
import {
	createReplyTriageSweep,
	isReplyTriagePlatformKeyFallbackEnabled,
} from "./reply-triage-sweep";

const NOW = Date.parse("2026-12-18T10:00:00.000Z");
const admin = {} as ReturnType<typeof createAdminClient>;
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

const settings = (
	overrides: Partial<ReplyTriageSettings> = {},
): ReplyTriageSettings => ({
	workspaceId: "ws-1",
	enabled: true,
	model: "google/gemini-2.5-flash-lite",
	contextMessages: 3,
	lastSuccessAt: null,
	lastError: null,
	lastErrorAt: null,
	updatedAt: "2026-12-18T09:00:00.000Z",
	...overrides,
});

const message = (
	id: string,
	direction: "inbound" | "outbound",
	body: string,
	secondsAgo: number,
): ReplyTriageContextMessage => ({
	id,
	direction,
	body,
	sendMode: null,
	mediaType: null,
	createdAt: ago(secondsAgo),
});

const candidate = (
	conversationId: string,
	latest: {
		id: string;
		direction: "inbound" | "outbound";
		secondsAgo: number;
		storedSecondsAgo?: number;
	},
	previous: Partial<ConversationReplyTriageRow> | null = null,
): ReplyTriageCandidate => ({
	conversationId,
	lastMessageAt: "2026-12-18T09:59:50.000Z",
	latest: {
		id: latest.id,
		direction: latest.direction,
		createdAt: ago(latest.secondsAgo),
		storedAt: ago(latest.storedSecondsAgo ?? latest.secondsAgo),
	},
	previous: previous
		? {
				conversationId,
				messageId: "older",
				messageCreatedAt: "2026-12-18T09:00:00.000Z",
				lastMessageAt: "2026-12-18T09:00:00.000Z",
				needsReply: false,
				reason: null,
				model: null,
				classifiedAt: "2026-12-18T09:00:00.000Z",
				...previous,
			}
		: null,
});

const ok = (
	needsReply: boolean,
	reason: string | null = "Asks a question",
) => ({
	ok: true as const,
	needsReply,
	reason,
	costUsd: 0,
});

const setup = (input: {
	readonly settings?: ReplyTriageSettings[];
	readonly available?: boolean;
	readonly candidates?: ReplyTriageCandidate[];
	readonly contexts?: Record<string, ReplyTriageContextMessage[]>;
	readonly classify?: ReturnType<typeof vi.fn>;
	readonly apiKey?: string | undefined;
	readonly pii?: { enabled: boolean; level: "conservative" | "aggressive" };
	readonly recordOutcome?: ReturnType<typeof vi.fn>;
}) => {
	let currentSettings = input.settings ?? [settings()];
	const saved: ConversationReplyTriageWrite[][] = [];
	const save = vi.fn(
		async (
			_admin: unknown,
			_workspaceId: string,
			rows: readonly ConversationReplyTriageWrite[],
		) => {
			saved.push([...rows]);
		},
	);
	const broadcast = vi.fn(async () => undefined);
	const recordOutcome = input.recordOutcome ?? vi.fn(async () => undefined);
	const redact = vi.fn(async (text: string) => `REDACTED(${text})`);
	const loadContext = vi.fn(
		async (_admin: unknown, { conversationId }: { conversationId: string }) =>
			input.contexts?.[conversationId] ?? [],
	);
	const log = vi.fn();
	const classify = input.classify ?? vi.fn(async () => ok(true));
	const sweep = createReplyTriageSweep({
		admin,
		listEnabled: vi.fn(async () => ({
			available: input.available ?? true,
			settings: currentSettings,
		})),
		listCandidates: vi.fn(async () => input.candidates ?? []),
		loadContext: loadContext as never,
		save: save as never,
		recordOutcome: recordOutcome as never,
		broadcast,
		classify: classify as never,
		readApiKey: vi.fn(async () =>
			"apiKey" in input ? input.apiKey : "or-key",
		),
		loadPiiSettings: vi.fn(
			async () =>
				input.pii ?? { enabled: false, level: "conservative" as const },
		),
		redact,
		catalog: { reasoningFor: vi.fn(async () => ({ mandatory: false })) },
		now: () => NOW,
		log,
	});
	return {
		sweep,
		save,
		saved,
		broadcast,
		recordOutcome,
		classify,
		redact,
		loadContext,
		log,
		setSettings: (next: ReplyTriageSettings[]) => {
			currentSettings = next;
		},
	};
};

const failure = (
	kind: string,
	scope: "workspace" | "conversation",
	fatal: boolean,
) => ({ ok: false as const, kind, scope, fatal, message: `${kind} happened` });

describe("reply triage sweep", () => {
	it("stays idle, and says so once, while the migration is missing", async () => {
		const { sweep, log, classify } = setup({ available: false });
		await sweep();
		await sweep();
		expect(classify).not.toHaveBeenCalled();
		expect(log).toHaveBeenCalledTimes(1);
	});

	it("asks the model about a customer's latest message and stores the answer", async () => {
		const { sweep, saved, classify, broadcast, recordOutcome } = setup({
			candidates: [
				candidate("conv-1", { id: "m2", direction: "inbound", secondsAgo: 10 }),
			],
			contexts: {
				"conv-1": [
					message("m1", "outbound", "Il prezzo è 120€", 120),
					message("m2", "inbound", "E per due notti?", 10),
				],
			},
		});

		const summary = await sweep();

		expect(summary.classified).toBe(1);
		expect(classify).toHaveBeenCalledWith(
			expect.objectContaining({
				apiKey: "or-key",
				model: "google/gemini-2.5-flash-lite",
				transcript: "BUSINESS: Il prezzo è 120€\nCUSTOMER: E per due notti?",
				reasoning: { effort: "none" },
			}),
		);
		expect(saved.flat()).toEqual([
			{
				conversationId: "conv-1",
				messageId: "m2",
				messageCreatedAt: ago(10),
				lastMessageAt: "2026-12-18T09:59:50.000Z",
				needsReply: true,
				reason: "Asks a question",
				model: "google/gemini-2.5-flash-lite",
			},
		]);
		expect(broadcast).toHaveBeenCalledWith("ws-1", "conv-1");
		expect(recordOutcome).toHaveBeenCalledWith(admin, "ws-1", { ok: true });
	});

	it("stores 'no reply needed' in one write, without reading messages or asking a model, when the business wrote last", async () => {
		const { sweep, save, saved, classify, broadcast, loadContext } = setup({
			candidates: [
				candidate(
					"conv-1",
					{ id: "m2", direction: "outbound", secondsAgo: 30 },
					{ needsReply: true },
				),
				candidate("conv-2", { id: "m9", direction: "outbound", secondsAgo: 5 }),
			],
		});

		const summary = await sweep();

		expect(classify).not.toHaveBeenCalled();
		expect(loadContext).not.toHaveBeenCalled();
		expect(save).toHaveBeenCalledTimes(1);
		expect(
			saved[0]?.map((row) => [row.conversationId, row.needsReply]),
		).toEqual([
			["conv-1", false],
			["conv-2", false],
		]);
		expect(summary.decidedWithoutModel).toBe(2);
		// conv-1 was flagged before: open inboxes must drop its "!".
		expect(broadcast).toHaveBeenCalledTimes(1);
		expect(broadcast).toHaveBeenCalledWith("ws-1", "conv-1");
	});

	it("waits for a burst to settle, measured from when the message was stored", async () => {
		const { sweep, save, classify } = setup({
			candidates: [
				// WhatsApp says it was sent a minute ago; the worker stored it 1 s ago.
				candidate("conv-1", {
					id: "m1",
					direction: "inbound",
					secondsAgo: 60,
					storedSecondsAgo: 1,
				}),
			],
			contexts: { "conv-1": [message("m1", "inbound", "Ciao", 60)] },
		});
		await sweep();
		expect(classify).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
	});

	it("keeps the answer when last_message_at moved but the latest message did not", async () => {
		const { sweep, saved, classify } = setup({
			candidates: [
				candidate(
					"conv-1",
					{ id: "m1", direction: "inbound", secondsAgo: 60 },
					{
						messageId: "m1",
						needsReply: true,
						reason: "Asks a question",
						model: "x/y",
					},
				),
			],
		});
		await sweep();
		expect(classify).not.toHaveBeenCalled();
		expect(saved.flat()[0]).toMatchObject({
			messageId: "m1",
			needsReply: true,
			reason: "Asks a question",
			model: "x/y",
		});
	});

	it("pseudonymizes the transcript when the workspace asks for it", async () => {
		const { sweep, classify, redact } = setup({
			candidates: [
				candidate("conv-1", { id: "m1", direction: "inbound", secondsAgo: 60 }),
			],
			contexts: { "conv-1": [message("m1", "inbound", "Chiamami", 60)] },
			pii: { enabled: true, level: "aggressive" },
		});
		await sweep();
		expect(redact).toHaveBeenCalledWith("CUSTOMER: Chiamami", "aggressive");
		expect(classify).toHaveBeenCalledWith(
			expect.objectContaining({ transcript: "REDACTED(CUSTOMER: Chiamami)" }),
		);
	});

	it("holds a workspace back after a fatal error even though recording the error bumps updated_at", async () => {
		const classify = vi.fn(async () =>
			failure("insufficient_credits", "workspace", true),
		);
		let bumps = 0;
		const state = { setSettings: (_next: ReplyTriageSettings[]) => {} };
		// Like the set_updated_at trigger: every outcome write moves updated_at.
		const recordOutcome = vi.fn(async () => {
			bumps += 1;
			state.setSettings([
				settings({ updatedAt: `2026-12-18T09:00:0${bumps}.000Z` }),
			]);
		});
		const harness = setup({
			classify,
			recordOutcome,
			candidates: [
				candidate("conv-1", { id: "m1", direction: "inbound", secondsAgo: 60 }),
			],
			contexts: { "conv-1": [message("m1", "inbound", "Quanto costa?", 60)] },
		});
		state.setSettings = harness.setSettings;

		for (let tick = 0; tick < 12; tick += 1) await harness.sweep();
		expect(classify).toHaveBeenCalledTimes(1);
		expect(recordOutcome).toHaveBeenCalledWith(admin, "ws-1", {
			ok: false,
			error: expect.stringContaining("no credits"),
		});

		// A different model is a real settings change: try again at once.
		harness.setSettings([settings({ model: "anthropic/claude-haiku-5.5" })]);
		await harness.sweep();
		expect(classify).toHaveBeenCalledTimes(2);
	});

	it("does not let one conversation the model cannot answer for hold back the others", async () => {
		const classify = vi.fn(async ({ transcript }: { transcript: string }) =>
			transcript.includes("weird")
				? failure("unparseable_output", "conversation", false)
				: ok(true),
		);
		const { sweep, saved } = setup({
			classify,
			candidates: [
				candidate("conv-bad", {
					id: "m-bad",
					direction: "inbound",
					secondsAgo: 30,
				}),
				candidate("conv-good", {
					id: "m-good",
					direction: "inbound",
					secondsAgo: 60,
				}),
			],
			contexts: {
				"conv-bad": [message("m-bad", "inbound", "weird", 30)],
				"conv-good": [message("m-good", "inbound", "Quanto costa?", 60)],
			},
		});

		await sweep();
		expect(saved.flat().map((row) => row.conversationId)).toEqual([
			"conv-good",
		]);

		// After 3 attempts the bad one is stored as answered and stops costing calls.
		await sweep();
		await sweep();
		expect(
			saved.flat().find((row) => row.conversationId === "conv-bad"),
		).toMatchObject({
			needsReply: false,
			messageId: "m-bad",
		});
	});

	it("reports a missing OpenRouter key instead of calling a model", async () => {
		const { sweep, classify, recordOutcome } = setup({
			apiKey: undefined,
			candidates: [
				candidate("conv-1", { id: "m1", direction: "inbound", secondsAgo: 60 }),
			],
			contexts: { "conv-1": [message("m1", "inbound", "Quanto costa?", 60)] },
		});
		await sweep();
		expect(classify).not.toHaveBeenCalled();
		expect(recordOutcome).toHaveBeenCalledWith(admin, "ws-1", {
			ok: false,
			error: expect.stringContaining("No OpenRouter API key"),
		});
	});

	it("classifies at most 10 conversations per workspace per tick", async () => {
		const candidates = Array.from({ length: 14 }, (_, index) =>
			candidate(`conv-${index}`, {
				id: `m${index}`,
				direction: "inbound",
				secondsAgo: 60,
			}),
		);
		const contexts = Object.fromEntries(
			candidates.map((entry, index) => [
				entry.conversationId,
				[message(`m${index}`, "inbound", "Domanda?", 60)],
			]),
		);
		const { sweep, classify } = setup({ candidates, contexts });
		const summary = await sweep();
		expect(classify).toHaveBeenCalledTimes(10);
		expect(summary.classified).toBe(10);
	});

	it("skips a tick while the previous one is still running", async () => {
		let release: () => void = () => undefined;
		const classify = vi.fn(
			() =>
				new Promise((resolve) => {
					release = () => resolve(ok(false, null));
				}),
		);
		const { sweep } = setup({
			classify,
			candidates: [
				candidate("conv-1", { id: "m1", direction: "inbound", secondsAgo: 60 }),
			],
			contexts: { "conv-1": [message("m1", "inbound", "ok", 60)] },
		});
		const first = sweep();
		await vi.waitFor(() => expect(classify).toHaveBeenCalledTimes(1));
		await expect(sweep()).resolves.toMatchObject({ workspaces: 0 });
		release();
		await first;
	});
});

describe("platform key fallback", () => {
	it("is off unless explicitly enabled", () => {
		expect(isReplyTriagePlatformKeyFallbackEnabled(undefined)).toBe(false);
		expect(isReplyTriagePlatformKeyFallbackEnabled("")).toBe(false);
		expect(isReplyTriagePlatformKeyFallbackEnabled("0")).toBe(false);
		expect(isReplyTriagePlatformKeyFallbackEnabled("1")).toBe(true);
		expect(isReplyTriagePlatformKeyFallbackEnabled("TRUE")).toBe(true);
	});
});
