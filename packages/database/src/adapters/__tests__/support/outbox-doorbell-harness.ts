// BORD-1091: shared harness for the outbox doorbell site tests.
//
// Wraps the in-memory Supabase stand-in (./fake-supabase) so every PostgREST
// request a site issues is recorded as (method, table, query, body, prefer):
// the complete input supabase-js turns into the HTTP request (path, query
// string, JSON body, Prefer header). Identical records ⇒ identical requests.
//
// This file must not import the doorbell module: the flag-off fixture was
// recorded with it on the base commit, before the module existed.
import { acceptDraftForDispatchInSupabase } from "../../campaign-responder-drafts";
import { executeCampaignResponseRouteInSupabase } from "../../campaigns";
import { queueCtwaAttributionEnrichmentJob } from "../../ctwa-attribution-enrichment";
import {
	acceptProactiveDraftForAutoSendInSupabase,
	getGbAgentWorkspaceSettingsFromSupabase,
	queueProactiveDraftInSupabase,
} from "../../gb-agent-settings";
import { queueOutboxJobInSupabase } from "../../messages";
import { queueQuoteRequestedCapiEvent } from "../../meta-capi-reservation-events";
import { upsertMetaCapiDispatchJob } from "../../meta-capi-utils";
import { processStoredWebhookEventInSupabase } from "../../webhook";
import {
	appendWebsiteWidgetVisitorMessageInSupabase,
	createWebsiteWidgetSessionInSupabase,
} from "../../website-widget-public";
import { createFakeSupabase } from "./fake-supabase";

type Row = Record<string, unknown>;
type Fake = ReturnType<typeof createFakeSupabase>;

export const WS = "ws-1";
/** Frozen clock for the recorded runs (scheduled_at / nowIso() in bodies). */
export const FIXED_NOW = "2026-11-18T09:00:00.000Z";
export const ACCEPTED_JOB_ID = "6f9c2a52-4d1e-4c55-9a3e-0b7d2f1e8c41";

export type RecordedRequest = {
	readonly method: "GET" | "POST" | "PATCH" | "DELETE";
	readonly table: string;
	readonly query: ReadonlyArray<readonly unknown[]>;
	readonly body: unknown;
	readonly prefer: Readonly<Record<string, unknown>>;
};

const WRITE_METHODS: Record<string, RecordedRequest["method"]> = {
	insert: "POST",
	upsert: "POST",
	update: "PATCH",
	delete: "DELETE",
};

const clone = (value: unknown): unknown =>
	value === undefined ? null : JSON.parse(JSON.stringify(value));

const toRequest = (
	table: string,
	calls: ReadonlyArray<readonly [string, ...unknown[]]>,
): RecordedRequest => {
	const write = calls.find(([name]) => name in WRITE_METHODS);
	const query: unknown[][] = [];
	const prefer: Record<string, unknown> = {};
	let returning = false;
	for (const [name, ...args] of calls) {
		if (name in WRITE_METHODS) continue;
		if (name === "select") {
			if (write) returning = true;
			const options = args[1] as Row | undefined;
			if (options?.count) prefer.count = options.count;
			if (options?.head) prefer.head = true;
			query.push(["select", args[0] ?? "*"]);
			continue;
		}
		query.push([name, ...args.map(clone)]);
	}
	if (write) {
		const [name, values, options] = write;
		if (name === "upsert") {
			const upsertOptions = (options ?? {}) as Row;
			prefer.resolution = upsertOptions.ignoreDuplicates
				? "ignore-duplicates"
				: "merge-duplicates";
			if (upsertOptions.onConflict)
				prefer.onConflict = upsertOptions.onConflict;
		}
		if (name !== "delete")
			prefer.return = returning ? "representation" : "minimal";
		return {
			method: WRITE_METHODS[name] ?? "POST",
			table,
			query,
			body: clone(values),
			prefer,
		};
	}
	return { method: "GET", table, query, body: null, prefer };
};

export type RpcHandler = (
	fn: string,
	args: unknown,
) => { data: unknown; error: unknown } | undefined;

/** Records every executed query of `fake.admin`; rpc answers come from `rpc`. */
export const createRecordingAdmin = (fake: Fake, rpc?: RpcHandler) => {
	const requests: RecordedRequest[] = [];
	const wrap = (table: string, builder: Row) => {
		const calls: Array<[string, ...unknown[]]> = [];
		let recorded = false;
		let countRows = false;
		let headOnly = false;
		const record = () => {
			if (recorded) return;
			recorded = true;
			requests.push(toRequest(table, calls));
		};
		const proxy: Row = new Proxy(builder, {
			get(target, property, receiver) {
				const value = Reflect.get(target, property, receiver);
				if (typeof property !== "string" || typeof value !== "function") {
					return value;
				}
				if (property === "then") {
					return (
						onFulfilled?: (v: unknown) => unknown,
						onRejected?: (e: unknown) => unknown,
					) => {
						record();
						return (value as (...a: unknown[]) => PromiseLike<unknown>)
							.call(target, (result: Row) => {
								if (!countRows || !result || result.error) return result;
								const rows = Array.isArray(result.data) ? result.data : [];
								return {
									...result,
									count: rows.length,
									data: headOnly ? null : result.data,
								};
							})
							.then(onFulfilled, onRejected);
					};
				}
				return (...args: unknown[]) => {
					calls.push([property, ...args]);
					if (property === "select") {
						const options = args[1] as Row | undefined;
						countRows = Boolean(options?.count);
						headOnly = Boolean(options?.head);
					}
					if (property === "single" || property === "maybeSingle") record();
					const result = (value as (...a: unknown[]) => unknown).apply(
						target,
						args,
					);
					return result === target ? proxy : result;
				};
			},
		});
		return proxy;
	};
	const admin = {
		...fake.admin,
		from: (table: string) => wrap(table, fake.admin.from(table)),
		rpc: async (fn: string, args: unknown) => {
			requests.push({
				method: "POST",
				table: `rpc/${fn}`,
				query: [],
				body: clone(args),
				prefer: {},
			});
			return rpc?.(fn, args) ?? { data: null, error: null };
		},
	};
	// biome-ignore lint/suspicious/noExplicitAny: structural stand-in for SupabaseClient<Database>.
	return { admin: admin as any, requests };
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const LONG_HEX = /\b[0-9a-f]{32,}\b/gi;

/** Random ids/tokens (randomUUID, token hashes) → stable placeholders by first appearance. */
export const normalizeRequests = (requests: readonly RecordedRequest[]) => {
	const seen = new Map<string, string>();
	const placeholder = (kind: string) => (match: string) => {
		const key = `${kind}:${match}`;
		let value = seen.get(key);
		if (!value) {
			value = `<${kind}-${seen.size + 1}>`;
			seen.set(key, value);
		}
		return value;
	};
	const text = JSON.stringify(requests)
		.replace(UUID, placeholder("uuid"))
		.replace(LONG_HEX, placeholder("hex"));
	return JSON.parse(text) as RecordedRequest[];
};

// ─── sites (ADR Q §3.2) ──────────────────────────────────────────────────────

export type DoorbellLaneName = "realtime" | "status" | "bulk" | "ai";

export type SiteCase = {
	readonly id: string;
	/** ADR §3.2 row. */
	readonly site: string;
	readonly kind: string;
	readonly lane: DoorbellLaneName;
	/** Expected SQS DelaySeconds at FIXED_NOW (default 0). */
	readonly delaySeconds?: number;
	readonly seed: () => Record<string, Row[]>;
	readonly rpc?: RpcHandler;
	readonly run: (admin: unknown) => Promise<unknown>;
	/** Expected doorbell jobId once the site ran. */
	readonly jobId: (fake: Fake) => string | undefined;
};

const workspaceSeed = () => ({
	workspaces: [
		{
			id: WS,
			slug: "ws",
			name: "Workspace",
			locale: "en-US",
			timezone: "UTC",
			metadata: {},
			created_at: "2026-01-01T00:00:00.000Z",
		},
	],
});

const outboxJobId = (jobType: string) => (fake: Fake) =>
	fake.rows("outbox_jobs").find((row) => row.job_type === jobType)?.id as
		| string
		| undefined;

const responseRouteMetadata = {
	responseRoutes: {
		futura_not_booked: {
			label: "Non ho prenotato",
			actions: [
				{ type: "tag_contact", tagLabel: "Futura interested/not booked" },
				{ type: "open_conversation", queue: "sales" },
			],
		},
	},
	responderAutomation: {
		enabled: true,
		agentId: "agent-1",
		agentVersion: "futura-pilot:v1",
		modelProvider: "anthropic",
		modelId: "model-1",
	},
};

const inboundEnvelope = () => ({
	object: "whatsapp_business_account",
	entry: [
		{
			id: "waba-1",
			changes: [
				{
					field: "messages",
					value: {
						messaging_product: "whatsapp",
						metadata: {
							phone_number_id: "pn-1",
							display_phone_number: "15550000000",
						},
						contacts: [{ profile: { name: "Test" }, wa_id: "15550001111" }],
						messages: [
							{
								id: "wamid.in-1",
								from: "15550001111",
								timestamp: "1763287200",
								type: "text",
								text: { body: "Hello there" },
							},
						],
					},
				},
			],
		},
	],
});

const acceptedRpc: RpcHandler = (fn) =>
	fn === "accept_message_draft_for_dispatch"
		? {
				data: {
					action: "accepted",
					draft_id: "draft-1",
					message_id: "message-1",
					outbox_job_id: ACCEPTED_JOB_ID,
					outcome: "accepted",
					edited: false,
				},
				error: null,
			}
		: undefined;

export const SITES: readonly SiteCase[] = [
	{
		id: "1-messages-queueOutboxJob-insert",
		site: "messages.ts queueOutboxJobInSupabase (insert)",
		kind: "message.dispatch",
		lane: "realtime",
		seed: workspaceSeed,
		run: (admin) =>
			queueOutboxJobInSupabase(
				admin as never,
				{
					jobType: "message.dispatch",
					priority: 10,
					payload: {
						conversationId: "conv-1",
						messageId: "msg-1",
						sendMode: "freeform",
						body: "Hello",
					},
				},
				WS,
			),
		jobId: outboxJobId("message.dispatch"),
	},
	{
		id: "1-messages-queueOutboxJob-upsert",
		site: "messages.ts queueOutboxJobInSupabase (dedupe upsert)",
		kind: "journey_trigger",
		lane: "bulk",
		delaySeconds: 5,
		seed: workspaceSeed,
		run: (admin) =>
			queueOutboxJobInSupabase(
				admin as never,
				{
					jobType: "journey_trigger",
					dedupeKey: "journey:contact-1",
					scheduledAt: "2026-11-18T09:00:05.000Z",
					payload: { journeyId: "journey-1", contactId: "contact-1" },
				},
				WS,
			),
		jobId: outboxJobId("journey_trigger"),
	},
	{
		id: "2-campaigns-idempotent-upsert",
		site: "campaigns.ts queueCampaignOutboxJobIdempotentlyInSupabase (upsert)",
		kind: "campaign.responder.draft",
		lane: "ai",
		seed: () => ({
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: WS,
					channel_id: "channel-1",
					metadata: responseRouteMetadata,
				},
			],
			campaign_recipients: [
				{
					id: "recipient-1",
					workspace_id: WS,
					campaign_id: "campaign-1",
					contact_id: "contact-1",
					message_id: "outbound-1",
					status: "delivered",
					metadata: {},
					responded_at: null,
					response_button_id: null,
					response_button_title: null,
					response_inbound_message_id: null,
				},
			],
			channels: [{ id: "channel-1", workspace_id: WS, is_active: true }],
			contacts: [
				{
					id: "contact-1",
					workspace_id: WS,
					wa_id: "393001112222",
					subscriber_status: "subscribed",
					consent_state: "opted_in",
					metadata: {},
				},
			],
			conversations: [
				{
					id: "conversation-1",
					workspace_id: WS,
					channel_id: "channel-1",
					contact_id: "contact-1",
					status: "resolved",
					queue: "general",
					metadata: {},
				},
			],
			messages: [
				{
					id: "outbound-1",
					workspace_id: WS,
					conversation_id: "conversation-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					provider_message_id: "wamid.outbound-1",
					direction: "outbound",
					payload: {
						campaignId: "campaign-1",
						campaignRecipientId: "recipient-1",
					},
				},
			],
		}),
		run: (admin) =>
			executeCampaignResponseRouteInSupabase(admin as never, WS, {
				contactId: "contact-1",
				channelId: "channel-1",
				conversationId: "conversation-1",
				buttonId: "futura_not_booked",
				buttonTitle: "Button title",
				inboundMessageId: "inbound-1",
				providerMessageId: "wamid.inbound-1",
				originProviderMessageId: "wamid.outbound-1",
			}),
		jobId: outboxJobId("campaign.responder.draft"),
	},
	{
		id: "3-gb-agent-queueProactiveDraft",
		site: "gb-agent-settings.ts queueProactiveDraftInSupabase (upsert)",
		kind: "connector.proactive_draft",
		lane: "ai",
		// The settings reader caps proactive_draft_delay_seconds at 300.
		delaySeconds: 300,
		seed: () => ({
			gb_agent_workspace_settings: [
				{
					workspace_id: WS,
					enabled: true,
					proactive_draft_enabled: true,
					proactive_draft_delay_seconds: 1200,
					proactive_draft_label_filters: [],
				},
			],
		}),
		run: async (admin) =>
			queueProactiveDraftInSupabase(admin as never, {
				workspaceId: WS,
				conversationId: "conv-1",
				inboundMessageId: "msg-1",
				settings: await getGbAgentWorkspaceSettingsFromSupabase(
					admin as never,
					WS,
				),
			}),
		jobId: outboxJobId("connector.proactive_draft"),
	},
	{
		id: "10a-gb-agent-accept-rpc",
		site: "gb-agent-settings.ts acceptProactiveDraftForAutoSendInSupabase (accept RPC)",
		kind: "message.dispatch",
		lane: "realtime",
		seed: () => ({
			message_drafts: [{ id: "draft-1", workspace_id: WS, metadata: {} }],
		}),
		rpc: acceptedRpc,
		run: (admin) =>
			acceptProactiveDraftForAutoSendInSupabase(admin as never, {
				workspaceId: WS,
				conversationId: "conv-1",
				draftId: "draft-1",
				autoSendReason: "flow_completion",
			}),
		jobId: () => ACCEPTED_JOB_ID,
	},
	{
		id: "4-website-widget-proactive-draft",
		site: "website-widget-public.ts maybeQueueWidgetProactiveDraft (upsert)",
		kind: "connector.proactive_draft",
		lane: "ai",
		delaySeconds: 5,
		seed: () => ({
			website_widget_channels: [
				{
					id: "wwc-1",
					workspace_id: WS,
					channel_id: "channel-1",
					settings: { aiMode: "draft" },
				},
			],
			gb_agent_workspace_settings: [
				{ workspace_id: WS, enabled: true, proactive_draft_delay_seconds: 0 },
			],
		}),
		run: async (admin) => {
			const session = await createWebsiteWidgetSessionInSupabase(
				admin as never,
				{
					workspaceId: WS,
					channelId: "channel-1",
					anonymousId: "anon-1",
				},
			);
			return appendWebsiteWidgetVisitorMessageInSupabase(admin as never, {
				workspaceId: WS,
				channelId: "channel-1",
				sessionId: session.sessionId,
				sessionToken: session.sessionToken,
				text: "Hello from the widget",
				clientMessageId: "cmid-1",
			});
		},
		jobId: outboxJobId("connector.proactive_draft"),
	},
	{
		id: "5-ctwa-attribution-enrichment",
		site: "ctwa-attribution-enrichment.ts queueCtwaAttributionEnrichmentJob (upsert)",
		kind: "ctwa.attribution.enrich",
		lane: "bulk",
		seed: () => ({}),
		run: (admin) =>
			queueCtwaAttributionEnrichmentJob(admin as never, {
				workspaceId: WS,
				attributionId: "attr-1",
				conversationId: "conv-1",
				sourceId: "ad-1",
			}),
		jobId: outboxJobId("ctwa.attribution.enrich"),
	},
	{
		id: "6-meta-capi-reservation-events",
		site: "meta-capi-reservation-events.ts upsertDispatchJob (upsert)",
		kind: "meta.capi.dispatch",
		lane: "bulk",
		seed: () => ({
			conversation_attributions: [
				{
					id: "attr-1",
					workspace_id: WS,
					channel_id: "ch-1",
					contact_id: "contact-1",
					conversation_id: "conv-1",
					source_type: "ad",
					ctwa_clid: "click-1",
					wa_id: "15550001111",
					first_seen_at: "2026-06-09T09:00:00.000Z",
				},
			],
			channel_meta_capi_bindings: [
				{
					id: "binding-1",
					workspace_id: WS,
					channel_id: "ch-1",
					dataset_id: "dataset-1",
					page_id: "page-1",
					enabled: true,
					dry_run: true,
					allowed_event_names: ["QuoteRequested", "Purchase"],
				},
			],
			contacts: [{ id: "contact-1", workspace_id: WS }],
		}),
		run: (admin) =>
			queueQuoteRequestedCapiEvent(admin as never, {
				workspaceId: WS,
				contactId: "contact-1",
				conversationId: "conv-1",
				reservationTravioId: "quote-1",
				occurredAt: "2026-06-09T10:00:00.000Z",
				priceGross: 1234.56,
				destination: "Sardegna",
			}),
		jobId: outboxJobId("meta.capi.dispatch"),
	},
	{
		id: "7-meta-capi-utils",
		site: "meta-capi-utils.ts upsertMetaCapiDispatchJob (upsert)",
		kind: "meta.capi.dispatch",
		lane: "bulk",
		seed: () => ({}),
		run: (admin) =>
			upsertMetaCapiDispatchJob(admin as never, {
				workspaceId: WS,
				channelId: "ch-1",
				eventId: "meta-capi:lead:ws-1:attr-1",
			}),
		jobId: outboxJobId("meta.capi.dispatch"),
	},
	{
		id: "8-webhook-agent-run",
		site: "webhook.ts processStoredWebhookEventInSupabase agent.run (insert)",
		kind: "agent.run",
		lane: "ai",
		seed: () => ({
			...workspaceSeed(),
			channels: [
				{
					id: "ch-1",
					workspace_id: WS,
					provider: "meta_whatsapp_cloud",
					waba_id: "waba-1",
					phone_number_id: "pn-1",
					phone_number_e164: "+155****0000",
					display_name: "Main",
					is_active: true,
					auto_reply_mode: "auto",
					auto_reply_agent_id: "agent-1",
					created_at: "2026-01-01T00:00:00.000Z",
					updated_at: "2026-01-01T00:00:00.000Z",
				},
			],
			webhook_events: [
				{
					id: "wh-1",
					workspace_id: WS,
					channel_id: "ch-1",
					direction: "inbound",
					source: "meta",
					topic: "messages",
					dedupe_key: "meta:wh-1",
					signature_valid: true,
					payload: inboundEnvelope(),
					processing_status: "processed",
					attempt_count: 1,
					received_at: "2026-11-16T10:00:00.000Z",
				},
			],
		}),
		run: (admin) => processStoredWebhookEventInSupabase(admin as never, "wh-1"),
		jobId: outboxJobId("agent.run"),
	},
	{
		id: "10b-campaign-responder-accept-rpc",
		site: "campaign-responder-drafts.ts acceptDraftForDispatchInSupabase (accept RPC)",
		kind: "message.dispatch",
		lane: "realtime",
		seed: () => ({}),
		rpc: acceptedRpc,
		run: (admin) =>
			acceptDraftForDispatchInSupabase(admin as never, {
				workspaceId: WS,
				conversationId: "conv-1",
				draftId: "draft-1",
				userId: "user-1",
			}),
		jobId: () => ACCEPTED_JOB_ID,
	},
];

/** Runs one site against a fresh fake; returns the fake and the recorded requests. */
export const runSite = async (site: SiteCase) => {
	const fake = createFakeSupabase(site.seed());
	const { admin, requests } = createRecordingAdmin(fake, site.rpc);
	const result = await site.run(admin);
	return { fake, admin, requests, result };
};
