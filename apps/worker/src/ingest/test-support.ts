/**
 * BORD-1110 test fakes for the ingest consumer: an in-memory stand-in for the
 * `@repo/database` functions the api ingest uses (with the adapter's dedupe and
 * routing rules), a fake raw store, a fake SQS transport and synthetic Meta
 * deliveries. Ids, secrets and phone number ids are generated per call; phone
 * numbers are reserved fictional +1 555 01xx numbers. Not a test file itself.
 */
import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { WebhookWorkspaceLookup } from "@repo/database";
import type { RecordWebhookEventInput } from "@repo/database/types";
import { buildRawWebhookKey } from "@repo/queue";
import { sha256Hex } from "@repo/queue/meta";
import type { RawWebhookObject } from "@repo/queue/raw-store";
import type { SqsReceivedMessage } from "@repo/queue/sqs";
import { vi } from "vitest";

// ─── @repo/database stand-in ────────────────────────────────────────────────

export type FakeWebhookEvent = {
	readonly id: string;
	readonly workspaceId: string;
	/** The channel the adapter stored the row on. */
	readonly channelId?: string;
	readonly input: RecordWebhookEventInput;
};

export type FakeOutboxJob = {
	readonly id: string;
	readonly input: {
		readonly workspaceId: string;
		readonly jobType: string;
		readonly dedupeKey?: string;
		readonly priority?: number;
		readonly payload?: unknown;
		readonly traceId?: string;
	};
};

/**
 * An error as production throws it: the stack names only the error, so no
 * classifier can pick up words from test-runner frames ("timeout").
 */
export const productionError = (
	message: string,
	Kind: ErrorConstructor | TypeErrorConstructor = Error,
): Error => {
	const error = new Kind(message);
	error.stack = `${error.name}: ${message}`;
	return error;
};

/** What a PostgREST outage looks like at the `@repo/database` boundary. */
export type FakeOutage = "http_503" | "closed_port";
const OUTAGE_DETAIL: Record<FakeOutage, string> = {
	http_503: "upstream connect error or disconnect/reset before headers",
	closed_port: "TypeError: fetch failed",
};

/** resolveWorkspaceSecretInSupabase dereferences `.data!` of a failed read. */
export const secretReadTypeError = () =>
	productionError("Cannot read properties of null (reading 'id')", TypeError);

const DUPLICATE_OUTBOX_MESSAGE = (workspaceId: string, dedupeKey: string) =>
	`queue outbox job: duplicate key value violates unique constraint "outbox_jobs_workspace_id_dedupe_key_key" (workspace_id=${workspaceId}, dedupe_key=${dedupeKey})`;

// packages/database/src/adapters/webhook.ts:1126-1131.
const WABA_ROUTING_UNRESOLVED =
	"recordWebhookEventRow: workspaceId could not be resolved for WABA webhook routing";
const PHONE_ROUTING_UNRESOLVED =
	"recordWebhookEventRow: workspaceId could not be resolved (no workspaceId or phoneNumberId routing found)";
const PINNED_ROUTING_MISMATCH =
	"routes to a different workspace than the verified one";

const createFakeDatabase = () => {
	const state = {
		workspaces: new Set<string>(),
		secrets: new Map<string, string>(),
		/**
		 * Phone number id → its workspace: the phone_number_routing row, or else
		 * the one workspace with an active Meta channel for it.
		 */
		phoneRouting: new Map<string, string>(),
		/** WABA id → the one workspace whose active Meta channels carry it. */
		wabaRouting: new Map<string, string>(),
		/** Workspace → its active Meta channel (its phone and WABA). */
		channels: new Map<string, string>(),
		events: [] as FakeWebhookEvent[],
		jobs: [] as FakeOutboxJob[],
		/** null = healthy; otherwise every lookup and write fails like that outage. */
		outage: null as FakeOutage | null,
		failures: {
			recordWebhookEvent: [] as unknown[],
			queueOutboxJob: [] as unknown[],
			resolveWorkspaceSecret: [] as unknown[],
		},
	};

	const toResult = (event: FakeWebhookEvent) => ({
		id: event.id,
		source: event.input.source,
		topic: event.input.topic,
		signatureValid: event.input.signatureValid ?? false,
		receivedAt: "2026-11-18T10:00:00.000Z",
		payload: event.input.payload,
		workspace_id: event.workspaceId,
	});

	const isSelfHosted = () => process.env.SELF_HOSTED === "true";

	// Like lookupWorkspaceBy*InSupabase (webhook-routing.ts, BORD-1131): every
	// failed query is `error`, never `not_found`. PostgREST serialises the
	// filter value, so a numeric id matches its digits.
	const lookupIn = (
		routing: ReadonlyMap<string, string>,
		id: unknown,
	): WebhookWorkspaceLookup => {
		if (state.outage) return { kind: "error" };
		const workspaceId = routing.get(String(id));
		return workspaceId ? { kind: "found", workspaceId } : { kind: "not_found" };
	};
	const lookupWorkspaceByPhoneNumberId = vi.fn(
		async (phoneNumberId: string): Promise<WebhookWorkspaceLookup> =>
			lookupIn(state.phoneRouting, phoneNumberId),
	);
	const lookupWorkspaceByWabaId = vi.fn(
		async (wabaId: string): Promise<WebhookWorkspaceLookup> =>
			lookupIn(state.wabaRouting, wabaId),
	);
	const foundWorkspace = (lookup: WebhookWorkspaceLookup) =>
		lookup.kind === "found" ? lookup.workspaceId : undefined;

	/**
	 * Like resolvePinnedWebhookChannelId (webhook.ts:1144-1258, BORD-1131): the
	 * WABA's active channels must be in exactly one workspace, the pinned one;
	 * the phone must be routed (routing row or own active channel) to the
	 * pinned workspace; a foreign one throws, and so does an unknown phone in
	 * hosted mode (self-hosted: no channel). The WABA's channel wins.
	 */
	const pinnedChannelId = (input: {
		readonly workspaceId: string;
		readonly wabaId?: string;
		readonly phoneNumberId?: string;
	}): string | undefined => {
		let wabaChannelId: string | undefined;
		if (input.wabaId) {
			const owner = state.wabaRouting.get(String(input.wabaId));
			if (!owner) throw new Error(WABA_ROUTING_UNRESOLVED);
			if (owner !== input.workspaceId) {
				throw new Error(
					`${WABA_ROUTING_UNRESOLVED}: WABA ${PINNED_ROUTING_MISMATCH}`,
				);
			}
			wabaChannelId = state.channels.get(owner);
		}
		if (!input.phoneNumberId) return wabaChannelId;
		const owner = state.phoneRouting.get(String(input.phoneNumberId));
		if (owner && owner !== input.workspaceId) {
			throw new Error(
				`recordWebhookEventRow: phone_number_id ${PINNED_ROUTING_MISMATCH}`,
			);
		}
		if (!owner && !isSelfHosted()) throw new Error(PHONE_ROUTING_UNRESOLVED);
		const phoneChannelId = owner ? state.channels.get(owner) : undefined;
		return input.wabaId ? wabaChannelId : phoneChannelId;
	};

	const module = {
		// packages/database/src/outbox-priorities.ts (the api uses the same constant).
		OUTBOX_PRIORITY: { WEBHOOK_INGEST: 10 },
		lookupWorkspaceByPhoneNumberId,
		lookupWorkspaceByWabaId,
		// The deprecated swallowing wrappers (impl.ts:1784-1802), still exported
		// by @repo/database: the processor must not call them (asserted).
		resolveWorkspaceByPhoneNumberId: vi.fn(
			async (phoneNumberId: string): Promise<string | undefined> =>
				foundWorkspace(await lookupWorkspaceByPhoneNumberId(phoneNumberId)),
		),
		resolveWorkspaceByWabaId: vi.fn(
			async (wabaId: string): Promise<string | undefined> =>
				foundWorkspace(await lookupWorkspaceByWabaId(wabaId)),
		),
		// Like resolveWorkspaceSecretInSupabase + readWorkspaceSecret: a failed or
		// empty workspace read throws the TypeError (channels.ts:1707-1714); a
		// missing secret throws vault_secret_missing in hosted mode and falls back
		// to WEBHOOK_SIGNATURE_SECRET (trimmed) only when SELF_HOSTED=true.
		resolveWorkspaceSecret: vi.fn(
			async (
				_kind: string,
				workspaceId: string,
			): Promise<string | undefined> => {
				const failure = state.failures.resolveWorkspaceSecret.shift();
				if (failure) throw failure;
				if (state.outage || !state.workspaces.has(workspaceId)) {
					throw secretReadTypeError();
				}
				const secret = state.secrets.get(workspaceId);
				if (secret) return secret;
				if (process.env.SELF_HOSTED === "true") {
					return process.env.WEBHOOK_SIGNATURE_SECRET?.trim();
				}
				throw productionError(
					`vault_secret_missing: No vault entry for "webhook-signing-secret" in workspace ${workspaceId}.`,
				);
			},
		),
		// Like recordWebhookEventRowInSupabase (webhook.ts:1260-1378): dedupe on
		// dedupe_key first (global); a workspaceId with a phone or WABA id is
		// the BORD-1131 pinned path (pinnedChannelId); otherwise route WABA
		// (throws when unresolved) → phone id → the self-hosted single
		// workspace, else throw. A workspace reached without a channel (a
		// workspaceId with neither id, the self-hosted fallback, an unknown
		// pinned phone in self-hosted mode) gets channel_id '', which the uuid
		// column rejects (measured in webhook-ingest-dedupe.pg-test).
		recordWebhookEvent: vi.fn(async (input: RecordWebhookEventInput) => {
			const failure = state.failures.recordWebhookEvent.shift();
			if (failure) throw failure;
			if (state.outage) {
				throw productionError(
					`load webhook event by dedupe key: ${OUTAGE_DETAIL[state.outage]}`,
				);
			}
			const existing = input.dedupeKey
				? state.events.find(
						(event) => event.input.dedupeKey === input.dedupeKey,
					)
				: undefined;
			if (existing) return toResult(existing);
			let workspaceId = input.workspaceId;
			let channelId = input.channelId;
			if (input.workspaceId && (input.wabaId || input.phoneNumberId)) {
				channelId =
					input.channelId ??
					pinnedChannelId({
						workspaceId: input.workspaceId,
						wabaId: input.wabaId,
						phoneNumberId: input.phoneNumberId,
					});
			}
			if (!workspaceId && input.wabaId) {
				workspaceId = state.wabaRouting.get(String(input.wabaId));
				if (!workspaceId) throw new Error(WABA_ROUTING_UNRESOLVED);
				channelId = state.channels.get(workspaceId);
			}
			if (!workspaceId && input.phoneNumberId) {
				workspaceId = state.phoneRouting.get(String(input.phoneNumberId));
				if (workspaceId) channelId = state.channels.get(workspaceId);
			}
			if (!workspaceId && isSelfHosted()) {
				workspaceId = [...state.workspaces][0];
			}
			if (!workspaceId) throw new Error(PHONE_ROUTING_UNRESOLVED);
			if (!channelId) {
				throw productionError(
					'insert webhook event: invalid input syntax for type uuid: ""',
				);
			}
			const event = { id: randomUUID(), workspaceId, channelId, input };
			state.events.push(event);
			return toResult(event);
		}),
		// Like queueOutboxJobInSupabase: (workspace_id, dedupe_key) is unique and a
		// duplicate surfaces the historical constraint message.
		queueOutboxJob: vi.fn(async (input: FakeOutboxJob["input"]) => {
			const failure = state.failures.queueOutboxJob.shift();
			if (failure) throw failure;
			if (state.outage) {
				throw productionError(
					`queue outbox job: ${OUTAGE_DETAIL[state.outage]}`,
				);
			}
			if (
				input.dedupeKey &&
				state.jobs.some(
					(job) =>
						job.input.workspaceId === input.workspaceId &&
						job.input.dedupeKey === input.dedupeKey,
				)
			) {
				throw new Error(
					DUPLICATE_OUTBOX_MESSAGE(input.workspaceId, input.dedupeKey),
				);
			}
			const job = { id: randomUUID(), input };
			state.jobs.push(job);
			return { id: job.id, jobType: input.jobType, status: "pending" };
		}),
	};

	const reset = () => {
		state.workspaces.clear();
		state.secrets.clear();
		state.phoneRouting.clear();
		state.wabaRouting.clear();
		state.channels.clear();
		state.events.length = 0;
		state.jobs.length = 0;
		state.outage = null;
		for (const list of Object.values(state.failures)) list.length = 0;
		for (const fn of Object.values(module)) {
			// Vitest's mockReset drops queued *Once values and restores the fake.
			if (typeof fn === "function" && "mockReset" in fn) fn.mockReset();
		}
	};

	return {
		state,
		module,
		reset,
		duplicateOutboxMessage: DUPLICATE_OUTBOX_MESSAGE,
	};
};

/** One instance per test file (vi.mock factories import it). */
export const fakeDatabase = createFakeDatabase();

// ─── synthetic tenants and Meta deliveries ──────────────────────────────────

export type SyntheticTenant = {
	readonly workspaceId: string;
	readonly secret: string;
	readonly phoneNumberId: string;
	readonly wabaId: string;
	/** Its active Meta channel (carries the phone and the WABA). */
	readonly channelId: string;
};

/** Generated ids (phone number id and WABA id are random digits, never real). */
export const addTenant = (
	options: { readonly withSecret?: boolean } = {},
): SyntheticTenant => {
	const tenant = {
		workspaceId: randomUUID(),
		secret: randomBytes(24).toString("hex"),
		phoneNumberId: `9${randomInt(10 ** 13, 10 ** 14 - 1)}`,
		wabaId: `8${randomInt(10 ** 13, 10 ** 14 - 1)}`,
		channelId: randomUUID(),
	};
	fakeDatabase.state.workspaces.add(tenant.workspaceId);
	if (options.withSecret !== false) {
		fakeDatabase.state.secrets.set(tenant.workspaceId, tenant.secret);
	}
	fakeDatabase.state.phoneRouting.set(tenant.phoneNumberId, tenant.workspaceId);
	fakeDatabase.state.wabaRouting.set(tenant.wabaId, tenant.workspaceId);
	fakeDatabase.state.channels.set(tenant.workspaceId, tenant.channelId);
	return tenant;
};

export const SYNTHETIC_TEXT = "synthetic inbound text 7f3a";
/** Reserved fictional numbers (+1 555 01xx). */
export const SYNTHETIC_DISPLAY_NUMBER = "15550142";
export const SYNTHETIC_WA_ID = "15550143";

export const messagesBody = (input: {
	readonly phoneNumberId: string;
	readonly wabaId: string;
}): string =>
	JSON.stringify({
		object: "whatsapp_business_account",
		entry: [
			{
				id: input.wabaId,
				changes: [
					{
						field: "messages",
						value: {
							messaging_product: "whatsapp",
							metadata: {
								display_phone_number: SYNTHETIC_DISPLAY_NUMBER,
								phone_number_id: input.phoneNumberId,
							},
							contacts: [
								{
									profile: { name: "Synthetic Contact" },
									wa_id: SYNTHETIC_WA_ID,
								},
							],
							messages: [
								{
									from: SYNTHETIC_WA_ID,
									id: `wamid.synthetic-${randomUUID()}`,
									timestamp: "1763460000",
									type: "text",
									text: { body: SYNTHETIC_TEXT },
								},
							],
						},
					},
				],
			},
		],
	});

export const templateStatusBody = (wabaId: string): string =>
	JSON.stringify({
		object: "whatsapp_business_account",
		entry: [
			{
				id: wabaId,
				changes: [
					{
						field: "message_template_status_update",
						value: {
							event: "APPROVED",
							message_template_id: randomInt(10 ** 9, 10 ** 10 - 1),
							message_template_name: "synthetic_template",
							message_template_language: "en",
						},
					},
				],
			},
		],
	});

/**
 * No phone number id and no template lifecycle change: only `?w=` can choose
 * the secret. The entry id is a WABA id (random unless given).
 */
export const accountUpdateBody = (
	wabaId: string = `waba-${randomUUID()}`,
): string =>
	JSON.stringify({
		object: "whatsapp_business_account",
		entry: [
			{
				id: wabaId,
				changes: [
					{ field: "account_update", value: { event: "VERIFIED_ACCOUNT" } },
				],
			},
		],
	});

/** A synthetic business portfolio id: digits, never any channel's WABA id. */
export const syntheticBusinessId = (): string =>
	`6${randomInt(10 ** 13, 10 ** 14 - 1)}`;

/**
 * account_update MM_LITE_TERMS_SIGNED as Meta sends it: entry.id is the
 * business portfolio id, the WABA is in value.waba_info.waba_id.
 */
export const mmTermsSignedBody = (input: {
	readonly businessId: string;
	readonly wabaId: string;
}): string =>
	JSON.stringify({
		object: "whatsapp_business_account",
		entry: [
			{
				id: input.businessId,
				time: 1763287200,
				changes: [
					{
						field: "account_update",
						value: {
							event: "MM_LITE_TERMS_SIGNED",
							waba_info: {
								waba_id: input.wabaId,
								owner_business_id: input.businessId,
							},
						},
					},
				],
			},
		],
	});

export const signBytes = (body: Uint8Array | string, secret: string) =>
	`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

// ─── raw store + SQS fakes ──────────────────────────────────────────────────

export const createFakeRawStore = () => {
	const objects = new Map<string, RawWebhookObject>();
	const failures: unknown[] = [];
	const get = vi.fn(async (key: string): Promise<RawWebhookObject | null> => {
		const failure = failures.shift();
		if (failure) throw failure;
		return objects.get(key) ?? null;
	});
	return { objects, failures, store: { get } };
};
export type FakeRawStore = ReturnType<typeof createFakeRawStore>;

export type Delivery = {
	readonly bytes: Buffer;
	readonly sha256: string;
	readonly key: string;
	readonly signature: string | undefined;
	/** The C3 ingest message body the ingress Lambda would send. */
	readonly message: string;
};

/** Does what the ingress Lambda does: S3 object (+ metadata), then the message body. */
export const deliver = (
	raw: FakeRawStore,
	input: {
		readonly body: string | Buffer;
		readonly source?: string;
		/** Sign the bytes with this secret; omit for no signature metadata. */
		readonly signWith?: string;
		readonly signature?: string;
		readonly hint?: string;
		readonly edgeKey?: string;
		readonly receivedAt?: Date;
		readonly phoneNumberId?: string | null;
		readonly metadata?: Record<string, string>;
		/** Store these bytes instead of `body` (corrupted object). */
		readonly storedBytes?: Buffer;
	},
): Delivery => {
	const bytes =
		typeof input.body === "string"
			? Buffer.from(input.body, "utf8")
			: input.body;
	const sha256 = sha256Hex(bytes);
	const receivedAt = input.receivedAt ?? new Date("2026-11-18T10:00:00.000Z");
	const key = buildRawWebhookKey(sha256, receivedAt);
	const signature =
		input.signature ??
		(input.signWith ? signBytes(bytes, input.signWith) : undefined);
	raw.objects.set(key, {
		body: input.storedBytes ?? bytes,
		metadata: {
			source: input.source ?? "meta",
			...(signature ? { "hub-signature-256": signature } : {}),
			...(input.hint ? { w: input.hint } : {}),
			"edge-key": input.edgeKey ?? "platform",
			"received-at": receivedAt.toISOString(),
			...input.metadata,
		},
	});
	const message = JSON.stringify({
		s3Key: key,
		sha256,
		receivedAt: receivedAt.toISOString(),
		phoneNumberId: input.phoneNumberId ?? null,
	});
	return { bytes, sha256, key, signature, message };
};

export const sqsMessage = (
	body: string,
	receiveCount = 1,
): SqsReceivedMessage => ({
	messageId: randomUUID(),
	receiptHandle: `rh-${randomUUID()}`,
	body,
	receiveCount,
});

const abortError = () => {
	const error = new Error("The operation was aborted.");
	error.name = "AbortError";
	return error;
};

/** In-memory SQS: receive long-polls until a message is sent or the signal aborts. */
export const createFakeSqs = () => {
	const visible: SqsReceivedMessage[] = [];
	const deleted: string[] = [];
	const receives: { readonly max: number; readonly waitSeconds: number }[] = [];
	const receiveFailures: unknown[] = [];
	const waiters = new Set<() => void>();
	let pendingPolls = 0;
	let abortedPolls = 0;

	const transport = {
		receive: vi.fn(
			async (
				_url: string,
				options: {
					readonly waitSeconds: number;
					readonly max: number;
					readonly signal?: AbortSignal;
				},
			): Promise<SqsReceivedMessage[]> => {
				receives.push({ max: options.max, waitSeconds: options.waitSeconds });
				const failure = receiveFailures.shift();
				if (failure) throw failure;
				pendingPolls += 1;
				try {
					while (visible.length === 0) {
						if (options.signal?.aborted) {
							abortedPolls += 1;
							throw abortError();
						}
						await new Promise<void>((resolve) => {
							const wake = () => {
								waiters.delete(wake);
								options.signal?.removeEventListener("abort", wake);
								resolve();
							};
							waiters.add(wake);
							options.signal?.addEventListener("abort", wake, { once: true });
						});
					}
					return visible.splice(0, options.max);
				} finally {
					pendingPolls -= 1;
				}
			},
		),
		deleteBatch: vi.fn(
			async (_url: string, receiptHandles: readonly string[]) => {
				deleted.push(...receiptHandles);
				return { failed: [] as string[] };
			},
		),
	};

	const send = (body: string, receiveCount = 1): string => {
		const message = sqsMessage(body, receiveCount);
		visible.push(message);
		for (const wake of [...waiters]) wake();
		return message.receiptHandle;
	};

	return {
		transport,
		send,
		deleted,
		receives,
		receiveFailures,
		pendingPolls: () => pendingPolls,
		abortedPolls: () => abortedPolls,
	};
};

// ─── log capture ────────────────────────────────────────────────────────────

/** Captures every console line (log/info/warn/error) for later assertions. */
export const captureConsole = () => {
	const lines: string[] = [];
	const spies = (["log", "info", "warn", "error"] as const).map((method) =>
		vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
			lines.push(
				args
					.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg)))
					.join(" "),
			);
		}),
	);
	return {
		lines,
		events: () =>
			lines.flatMap((line) => {
				try {
					return [JSON.parse(line) as Record<string, unknown>];
				} catch {
					return [];
				}
			}),
		restore: () => {
			for (const spy of spies) spy.mockRestore();
		},
	};
};
