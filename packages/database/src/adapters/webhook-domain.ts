// BORD-298 + BORD-299: Typed handler dispatcher for Meta webhook lifecycle
// and conversation/product event families.
//
// Every field listed in `DOMAIN_EVENT_FIELDS` is routed through
// `handleDomainWebhookField`, which normalises the Meta payload into a
// typed row in `public.webhook_domain_events`. For a small subset of
// high-risk fields (account review disapproval, business status
// restriction, phone quality RED, security events) we also tag the row
// severity='critical' so an ops dashboard can surface it without extra
// instrumentation. No other operational side effects ship in this
// iteration — groups/calls/flows/etc. are persist-typed-record only.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { insertAuditLog } from "./messages";
import { nowIso } from "./shared";

// ── Field catalogue ──────────────────────────────────────────────────────

export type DomainEventFamily =
	| "account"
	| "business"
	| "phone"
	| "security"
	| "calls"
	| "flows"
	| "groups"
	| "history"
	| "payments"
	| "smb"
	| "tracking"
	| "user";

export type DomainEventSeverity = "info" | "warning" | "critical";

// BORD-298 — lifecycle
// BORD-299 — conversation/product
export const DOMAIN_EVENT_FIELDS: Readonly<Record<string, DomainEventFamily>> =
	{
		// BORD-298
		account_review_update: "account",
		account_settings_update: "account",
		account_update: "account",
		automatic_events: "account",
		business_capability_update: "business",
		business_status_update: "business",
		phone_number_name_update: "phone",
		phone_number_quality_update: "phone",
		security: "security",
		user_preferences: "user",
		// BORD-299
		calls: "calls",
		flows: "flows",
		group_lifecycle_update: "groups",
		group_participants_update: "groups",
		group_settings_update: "groups",
		group_status_update: "groups",
		history: "history",
		partner_solutions: "account",
		payment_configuration_update: "payments",
		smb_app_state_sync: "smb",
		smb_message_echoes: "smb",
		tracking_events: "tracking",
		// BORD-354
		product_policy: "tracking",
		marketing_lite: "user",
	};

export const isDomainEventField = (field: unknown): field is string =>
	typeof field === "string" && field in DOMAIN_EVENT_FIELDS;

// ── Helpers ──────────────────────────────────────────────────────────────

const asString = (input: unknown): string | undefined =>
	typeof input === "string" && input.length > 0 ? input : undefined;

const pickString = (
	record: Record<string, unknown> | undefined,
	...keys: readonly string[]
): string | undefined => {
	if (!record) return undefined;
	for (const key of keys) {
		const hit = asString(record[key]);
		if (hit) return hit;
	}
	return undefined;
};

// ── Per-field normalisers ────────────────────────────────────────────────

type Normalised = {
	readonly entityId: string | null;
	readonly severity: DomainEventSeverity;
	readonly critical?: {
		readonly action: string;
		readonly summary: string;
	};
	// MM API activation fields (BORD-352) — only populated for account_update events
	readonly mmTermsSigned?: boolean;
	readonly adAccountLinked?: boolean;
	readonly wabaId?: string;
	readonly ownerBusinessId?: string;
	readonly adAccountId?: string;
	// BORD-358: user_preferences opt-in/opt-out
	readonly userPreferencesUpdate?: {
		readonly waId: string;
		readonly status: "unsubscribed" | "subscribed";
	};
	// BORD-354: marketing_lite opt-in/opt-out
	readonly marketingLiteUpdate?: {
		readonly waId: string;
		readonly status: "opted_in" | "opted_out";
	};
	readonly flowLifecycleUpdate?: {
		readonly metaFlowId: string;
		readonly status: string;
	};
};

const normaliseField = (
	field: string,
	value: Record<string, unknown>,
): Normalised => {
	switch (field) {
		case "account_review_update": {
			const decision = asString(value.decision)?.toUpperCase();
			const entityId = pickString(value, "waba_id", "business_id") ?? null;
			if (decision === "DISAPPROVED" || decision === "REJECTED") {
				return {
					entityId,
					severity: "critical",
					critical: {
						action: "account.review.disapproved",
						summary: `Account review decision: ${decision}`,
					},
				};
			}
			return { entityId, severity: "info" };
		}
		case "business_status_update": {
			const status =
				asString(value.business_status)?.toUpperCase() ??
				asString(value.status)?.toUpperCase();
			const entityId = pickString(value, "waba_id", "business_id") ?? null;
			if (status === "RESTRICTED" || status === "DISABLED") {
				return {
					entityId,
					severity: "critical",
					critical: {
						action: "business.status.restricted",
						summary: `Business status changed to ${status}`,
					},
				};
			}
			return { entityId, severity: status ? "warning" : "info" };
		}
		case "phone_number_quality_update": {
			const quality =
				asString(value.event)?.toUpperCase() ??
				asString(value.current_quality)?.toUpperCase() ??
				asString(value.quality)?.toUpperCase();
			const entityId =
				pickString(value, "phone_number_id", "display_phone_number") ?? null;
			if (quality === "RED" || quality === "FLAGGED") {
				return {
					entityId,
					severity: "critical",
					critical: {
						action: "phone.quality.red",
						summary: `Phone ${entityId ?? "unknown"} quality dropped to ${quality}`,
					},
				};
			}
			if (quality === "YELLOW") {
				return { entityId, severity: "warning" };
			}
			return { entityId, severity: "info" };
		}
		case "security": {
			const entityId =
				pickString(value, "waba_id", "phone_number_id", "user_id") ?? null;
			return {
				entityId,
				severity: "critical",
				critical: {
					action: "security.event",
					summary: `Security event received for ${entityId ?? "workspace"}`,
				},
			};
		}
		case "account_settings_update":
		case "automatic_events":
		case "business_capability_update":
		case "partner_solutions":
			return {
				entityId: pickString(value, "waba_id", "business_id") ?? null,
				severity: "info",
			};
		case "account_update": {
			// BORD-352: inspect the event subfield for MM API lifecycle events
			const event = typeof value.event === "string" ? value.event : undefined;
			const wabaInfo =
				value.waba_info &&
				typeof value.waba_info === "object" &&
				!Array.isArray(value.waba_info)
					? (value.waba_info as Record<string, unknown>)
					: undefined;

			// MM API Terms of Service signed — WABA is now onboarded for MM API
			if (event === "MM_LITE_TERMS_SIGNED") {
				const wabaId =
					typeof wabaInfo?.waba_id === "string" ? wabaInfo.waba_id : undefined;
				const ownerBusinessId =
					typeof wabaInfo?.owner_business_id === "string"
						? wabaInfo.owner_business_id
						: undefined;
				return {
					entityId:
						wabaId ?? pickString(value, "waba_id", "business_id") ?? null,
					severity: "info",
					mmTermsSigned: true,
					wabaId,
					ownerBusinessId,
				};
			}
			// Ad account linked (from MM API onboarding completion)
			if (event === "AD_ACCOUNT_LINKED") {
				const wabaId =
					typeof wabaInfo?.waba_id === "string" ? wabaInfo.waba_id : undefined;
				// Meta's MM onboarding guide names it ad_account_id; the account_update
				// webhook reference names it ad_account_linked. Accept either.
				const adAccountId =
					typeof wabaInfo?.ad_account_id === "string"
						? wabaInfo.ad_account_id
						: typeof wabaInfo?.ad_account_linked === "string"
							? wabaInfo.ad_account_linked
							: undefined;
				return {
					entityId:
						wabaId ?? pickString(value, "waba_id", "business_id") ?? null,
					severity: "info",
					adAccountLinked: true,
					adAccountId,
					wabaId,
				};
			}
			// Default account_update handling
			return {
				entityId: pickString(value, "waba_id", "business_id") ?? null,
				severity: "info",
			};
		}
		case "phone_number_name_update":
			return {
				entityId:
					pickString(value, "phone_number_id", "display_phone_number") ?? null,
				severity: "info",
			};
		case "user_preferences": {
			// BORD-358: extract wa_id and opt-in/opt-out intent so the caller can
			// update contacts.subscriber_status.
			const waId = pickString(value, "wa_id", "user_id");
			if (waId) {
				// Format A: user_preferences: [{ type: "marketing", status: "stop"|"start" }]
				const prefArr = Array.isArray(value.user_preferences)
					? (value.user_preferences as Array<Record<string, unknown>>)
					: [];
				const prefStatus =
					prefArr.length > 0 ? asString(prefArr[0].status) : undefined;

				// Format B: statuses: [{ type: "stop"|"resume" }]
				const statusArr = Array.isArray(value.statuses)
					? (value.statuses as Array<Record<string, unknown>>)
					: [];
				const statusType =
					statusArr.length > 0 ? asString(statusArr[0].type) : undefined;

				// Resolve a canonical preference signal
				const rawSignal = prefStatus ?? statusType;
				const subscriberStatus: "unsubscribed" | "subscribed" | undefined =
					rawSignal === "stop"
						? "unsubscribed"
						: rawSignal === "start" || rawSignal === "resume"
							? "subscribed"
							: undefined;

				if (subscriberStatus !== undefined) {
					return {
						entityId: waId,
						severity: "info",
						userPreferencesUpdate: { waId, status: subscriberStatus },
					};
				}
				// wa_id present but no actionable signal — just log it
				return { entityId: waId, severity: "info" };
			}
			// No wa_id — fall through to a generic info row
			return { entityId: null, severity: "info" };
		}
		case "calls":
			return {
				entityId: pickString(value, "call_id", "id", "phone_number_id") ?? null,
				severity: "info",
			};
		case "flows": {
			const metaFlowId = pickString(value, "flow_id", "id", "meta_flow_id");
			const status = pickString(value, "status", "event", "flow_status");
			return {
				entityId: metaFlowId ?? pickString(value, "flow_name") ?? null,
				severity: "info",
				...(metaFlowId && status
					? { flowLifecycleUpdate: { metaFlowId, status } }
					: {}),
			};
		}
		case "group_lifecycle_update":
		case "group_participants_update":
		case "group_settings_update":
		case "group_status_update":
			return {
				entityId: pickString(value, "group_id", "id", "wa_group_id") ?? null,
				severity: "info",
			};
		case "history":
			return {
				entityId: pickString(value, "phone_number_id", "waba_id") ?? null,
				severity: "info",
			};
		case "payment_configuration_update":
			return {
				entityId:
					pickString(
						value,
						"configuration_name",
						"payment_configuration_id",
						"waba_id",
					) ?? null,
				severity: "info",
			};
		case "smb_app_state_sync":
		case "smb_message_echoes":
			return {
				entityId: pickString(value, "phone_number_id", "waba_id") ?? null,
				severity: "info",
			};
		case "tracking_events":
			return {
				entityId: pickString(value, "tracking_id", "event_id", "id") ?? null,
				severity: "info",
			};
		// BORD-354: product_policy — policy update affecting marketing message eligibility
		case "product_policy": {
			const policyName = pickString(value, "policy_name", "name");
			const policyStatus = asString(value.status);
			const entityId = policyName ?? null;
			const severity: DomainEventSeverity =
				policyStatus === "declined" ? "warning" : "info";
			return { entityId, severity };
		}
		// BORD-354: marketing_lite — contact opts in/out of marketing lite tier
		case "marketing_lite": {
			const waId = pickString(value, "wa_id", "user_id");
			if (waId) {
				const rawStatus = asString(value.status);
				const mlStatus: "opted_in" | "opted_out" | undefined =
					rawStatus === "opted_in"
						? "opted_in"
						: rawStatus === "opted_out"
							? "opted_out"
							: undefined;
				if (mlStatus !== undefined) {
					return {
						entityId: waId,
						severity: "info",
						marketingLiteUpdate: { waId, status: mlStatus },
					};
				}
				return { entityId: waId, severity: "info" };
			}
			return { entityId: null, severity: "info" };
		}
		default:
			return { entityId: null, severity: "info" };
	}
};

// ── Public API ───────────────────────────────────────────────────────────

export interface HandleDomainWebhookFieldInput {
	readonly workspaceId: string;
	readonly webhookEventId: string;
	readonly field: string;
	readonly value: Record<string, unknown>;
	readonly occurredAt?: string;
}

export interface HandleDomainWebhookFieldResult {
	readonly handled: boolean;
	readonly family: DomainEventFamily | null;
	readonly severity: DomainEventSeverity | null;
	readonly entityId: string | null;
	// MM API activation fields (BORD-352) — set when account_update carries MM lifecycle events
	readonly mmTermsSigned?: boolean;
	readonly adAccountLinked?: boolean;
	readonly wabaId?: string;
	readonly ownerBusinessId?: string;
	readonly adAccountId?: string;
	// BORD-358: user_preferences opt-in/opt-out — set when user_preferences carries a stop/start signal
	readonly userPreferencesUpdate?: {
		readonly waId: string;
		readonly status: "unsubscribed" | "subscribed";
	};
	// BORD-354: marketing_lite opt-in/opt-out — set when marketing_lite carries an opted_in/opted_out signal
	readonly marketingLiteUpdate?: {
		readonly waId: string;
		readonly status: "opted_in" | "opted_out";
	};
	readonly flowLifecycleUpdate?: {
		readonly metaFlowId: string;
		readonly status: string;
	};
}

/**
 * Dispatch a single Meta webhook `change` (one field + value) into
 * `webhook_domain_events`. Returns { handled: false } when the field is
 * not in the managed catalogue — the caller should keep its existing
 * pass-through behaviour in that case.
 *
 * Replay-safe: the composite unique index on
 * (webhook_event_id, field_name, coalesce(entity_id, '')) means a second
 * call with the same webhook_event_id + field + entity is a no-op at the
 * DB level; we swallow the 23505 conflict here.
 */
export const handleDomainWebhookField = async (
	admin: SupabaseClient<Database>,
	input: HandleDomainWebhookFieldInput,
): Promise<HandleDomainWebhookFieldResult> => {
	const family = DOMAIN_EVENT_FIELDS[input.field];
	if (!family) {
		return {
			handled: false,
			family: null,
			severity: null,
			entityId: null,
		};
	}

	const normalised = normaliseField(input.field, input.value);
	const { entityId, severity, critical } = normalised;
	const occurredAt = input.occurredAt ?? nowIso();

	// biome-ignore lint/suspicious/noExplicitAny: table not yet in generated types
	const insertResult = await (admin as any)
		.from("webhook_domain_events")
		.insert({
			workspace_id: input.workspaceId,
			webhook_event_id: input.webhookEventId,
			event_family: family,
			field_name: input.field,
			entity_id: entityId,
			severity,
			payload: input.value,
			occurred_at: occurredAt,
		});

	if (insertResult.error) {
		// 23505 = unique_violation → replay of an already-processed event.
		const code = (insertResult.error as { code?: string }).code;
		const message = insertResult.error.message ?? "";
		const isDuplicate =
			code === "23505" ||
			message.includes("duplicate key") ||
			message.includes("webhook_domain_events_replay_uidx");
		if (!isDuplicate) {
			throw new Error(
				`insert webhook_domain_events ${input.field}: ${message}`,
			);
		}
	}

	if (critical) {
		try {
			await insertAuditLog(admin, {
				workspaceId: input.workspaceId,
				actorType: "system",
				action: critical.action,
				entityType: "webhook_domain_event",
				entityId: entityId ?? input.webhookEventId,
				summary: critical.summary,
			});
		} catch (error) {
			// Audit logging must never break webhook processing.
			console.error(
				"[webhook-domain] audit log failed",
				(error as Error).message,
			);
		}
	}

	return {
		handled: true,
		family,
		severity,
		entityId,
		// Pass through MM API activation flags when present (BORD-352)
		...(normalised.mmTermsSigned !== undefined && {
			mmTermsSigned: normalised.mmTermsSigned,
		}),
		...(normalised.adAccountLinked !== undefined && {
			adAccountLinked: normalised.adAccountLinked,
		}),
		...(normalised.wabaId !== undefined && { wabaId: normalised.wabaId }),
		...(normalised.ownerBusinessId !== undefined && {
			ownerBusinessId: normalised.ownerBusinessId,
		}),
		...(normalised.adAccountId !== undefined && {
			adAccountId: normalised.adAccountId,
		}),
		// Pass through user_preferences update signal when present (BORD-358)
		...(normalised.userPreferencesUpdate !== undefined && {
			userPreferencesUpdate: normalised.userPreferencesUpdate,
		}),
		// Pass through marketing_lite update signal when present (BORD-354)
		...(normalised.marketingLiteUpdate !== undefined && {
			marketingLiteUpdate: normalised.marketingLiteUpdate,
		}),
		...(normalised.flowLifecycleUpdate !== undefined && {
			flowLifecycleUpdate: normalised.flowLifecycleUpdate,
		}),
	};
};

// ── Ops counter helper ───────────────────────────────────────────────────

export interface DomainEventCountRow {
	readonly field_name: string;
	readonly count: number;
	readonly failure_count: number;
}

/**
 * Lightweight counter for a future ops dashboard: per-field event counts
 * within a lookback window, plus a "failure_count" that maps to the
 * count of rows flagged critical (the thing we want alerting on).
 */
export const getDomainEventCounts = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	since: string,
): Promise<DomainEventCountRow[]> => {
	// biome-ignore lint/suspicious/noExplicitAny: table not yet in generated types
	const result = await (admin as any)
		.from("webhook_domain_events")
		.select("field_name, severity")
		.eq("workspace_id", workspaceId)
		.gte("occurred_at", since);

	if (result.error) {
		throw new Error(
			`load webhook_domain_events counts: ${result.error.message}`,
		);
	}

	const rows = (result.data ?? []) as ReadonlyArray<{
		readonly field_name: string;
		readonly severity: string;
	}>;
	const totals = new Map<string, { count: number; failure_count: number }>();
	for (const row of rows) {
		const entry = totals.get(row.field_name) ?? {
			count: 0,
			failure_count: 0,
		};
		entry.count += 1;
		if (row.severity === "critical") {
			entry.failure_count += 1;
		}
		totals.set(row.field_name, entry);
	}

	return Array.from(totals.entries()).map(([field_name, value]) => ({
		field_name,
		count: value.count,
		failure_count: value.failure_count,
	}));
};
