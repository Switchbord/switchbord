/**
 * BORD-1110 test fakes for the ingest consumer: an in-memory stand-in for the
 * `@repo/database` functions the api ingest uses (with the adapter's dedupe and
 * routing rules), a fake raw store, a fake SQS transport and synthetic Meta
 * deliveries. Ids, secrets and phone number ids are generated per call; phone
 * numbers are reserved fictional +1 555 01xx numbers. Not a test file itself.
 */
import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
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

const DUPLICATE_OUTBOX_MESSAGE = (workspaceId: string, dedupeKey: string) =>
	`queue outbox job: duplicate key value violates unique constraint "outbox_jobs_workspace_id_dedupe_key_key" (workspace_id=${workspaceId}, dedupe_key=${dedupeKey})`;

const createFakeDatabase = () => {
	const state = {
		workspaces: new Set<string>(),
		secrets: new Map<string, string>(),
		phoneRouting: new Map<string, string>(),
		wabaRouting: new Map<string, string>(),
		events: [] as FakeWebhookEvent[],
		jobs: [] as FakeOutboxJob[],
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

	const module = {
		// packages/database/src/outbox-priorities.ts (the api uses the same constant).
		OUTBOX_PRIORITY: { WEBHOOK_INGEST: 10 },
		resolveWorkspaceByPhoneNumberId: vi.fn(
			async (phoneNumberId: string): Promise<string | undefined> =>
				state.phoneRouting.get(phoneNumberId),
		),
		resolveWorkspaceByWabaId: vi.fn(
			async (wabaId: string): Promise<string | undefined> =>
				state.wabaRouting.get(wabaId),
		),
		// Like resolveWorkspaceSecretInSupabase + readWorkspaceSecret: a missing
		// workspace throws (`.single()` data null), a missing secret falls back to
		// WEBHOOK_SIGNATURE_SECRET (trimmed), else undefined.
		resolveWorkspaceSecret: vi.fn(
			async (
				_kind: string,
				workspaceId: string,
			): Promise<string | undefined> => {
				const failure = state.failures.resolveWorkspaceSecret.shift();
				if (failure) throw failure;
				if (!state.workspaces.has(workspaceId)) {
					throw new TypeError("Cannot read properties of null (reading 'id')");
				}
				return (
					state.secrets.get(workspaceId) ??
					process.env.WEBHOOK_SIGNATURE_SECRET?.trim()
				);
			},
		),
		// Like recordWebhookEventRowInSupabase: dedupe on dedupe_key first, then
		// route workspaceId → WABA (throws when unresolved) → phone id → the
		// self-hosted single workspace, else throw.
		recordWebhookEvent: vi.fn(async (input: RecordWebhookEventInput) => {
			const failure = state.failures.recordWebhookEvent.shift();
			if (failure) throw failure;
			const existing = input.dedupeKey
				? state.events.find(
						(event) => event.input.dedupeKey === input.dedupeKey,
					)
				: undefined;
			if (existing) return toResult(existing);
			let workspaceId = input.workspaceId;
			if (!workspaceId && input.wabaId) {
				workspaceId = state.wabaRouting.get(input.wabaId);
				if (!workspaceId) {
					throw new Error(
						"recordWebhookEventRow: workspaceId could not be resolved for WABA webhook routing",
					);
				}
			}
			if (!workspaceId && input.phoneNumberId) {
				workspaceId = state.phoneRouting.get(input.phoneNumberId);
			}
			if (!workspaceId && process.env.SELF_HOSTED === "true") {
				workspaceId = [...state.workspaces][0];
			}
			if (!workspaceId) {
				throw new Error(
					"recordWebhookEventRow: workspaceId could not be resolved (no workspaceId or phoneNumberId routing found)",
				);
			}
			const event = { id: randomUUID(), workspaceId, input };
			state.events.push(event);
			return toResult(event);
		}),
		// Like queueOutboxJobInSupabase: (workspace_id, dedupe_key) is unique and a
		// duplicate surfaces the historical constraint message.
		queueOutboxJob: vi.fn(async (input: FakeOutboxJob["input"]) => {
			const failure = state.failures.queueOutboxJob.shift();
			if (failure) throw failure;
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
		state.events.length = 0;
		state.jobs.length = 0;
		for (const list of Object.values(state.failures)) list.length = 0;
		for (const fn of Object.values(module)) {
			if (typeof fn === "function" && "mockClear" in fn) fn.mockClear();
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
	};
	fakeDatabase.state.workspaces.add(tenant.workspaceId);
	if (options.withSecret !== false) {
		fakeDatabase.state.secrets.set(tenant.workspaceId, tenant.secret);
	}
	fakeDatabase.state.phoneRouting.set(tenant.phoneNumberId, tenant.workspaceId);
	fakeDatabase.state.wabaRouting.set(tenant.wabaId, tenant.workspaceId);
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
