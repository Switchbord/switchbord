import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "../../types";
import {
	type CampaignSafetyAuditMode,
	type CampaignSafetyAuditSummary,
	type CampaignSafetyFindingInput,
	completeCampaignSafetyAuditInSupabase,
	failCampaignSafetyAuditInSupabase,
	recordCampaignSafetyFindingsInSupabase,
	startCampaignSafetyAuditInSupabase,
} from "./campaign-safety-audits";

// BORD-701 (epic BORD-699): runnable campaign safety preflight. Ties the audit
// evidence adapter (campaign-safety-audits.ts) together into a single deterministic
// pass over a campaign batch's queued recipients. The gates implemented here are
// SELF-CONTAINED — they need only Switchbord data (contacts + campaign_recipients).
// Identity-expanded gates (Travio/Neo4j/UDB prior-outreach, status hits, pax fuzzy
// matching) are BORD-702/703/704/705 and are intentionally out of scope; see the
// EXTENSION POINT below.
//
// campaign_safety_audits / campaign_safety_audit_findings are newer than the committed
// generated Supabase types, so writes through that adapter use the `(admin as any)`
// escape hatch. This file additionally reads `campaigns`, `campaign_recipients` and
// `contacts` (all in the generated types), but joins/selects across the freshly added
// safety tables and metadata->>'batchKey' filters go through `(admin as any)` for the
// same reason — mirrors campaign-safety-audits.ts.

/** Max ids per `.in()` filter: Supabase REST URLs truncate silently above this. */
const IN_CHUNK_SIZE = 500;

/** A queued campaign recipient joined to its contact's safety-relevant columns. */
interface PreflightRecipient {
	readonly recipientId: string;
	readonly campaignId: string;
	readonly contactId: string | null;
	readonly phoneE164: string | null;
	readonly consentState: string | null;
	readonly subscriberStatus: string | null;
	readonly deletedAt: string | null;
	readonly deletionRequestedAt: string | null;
	readonly contactMetadata: Record<string, unknown>;
}

export interface RunCampaignSafetyPreflightInput {
	readonly workspaceId: string;
	readonly batchKey?: string | null;
	readonly campaignIds?: readonly string[];
	readonly mode?: CampaignSafetyAuditMode;
	readonly config?: Record<string, unknown>;
}

/** A deterministic gate: maps the recipient set to zero or more findings. */
type FindingProducer = (
	recipients: readonly PreflightRecipient[],
) => CampaignSafetyFindingInput[];

const chunk = <T>(items: readonly T[], size: number): T[][] => {
	const chunks: T[][] = [];
	for (let index = 0; index < items.length; index += size) {
		chunks.push(items.slice(index, index + size));
	}
	return chunks;
};

const asRecord = (value: unknown): Record<string, unknown> =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};

/**
 * Resolves campaign ids for the run. With a batchKey, selects campaigns whose
 * metadata->>'batchKey' matches in the workspace; otherwise returns the explicit
 * campaignIds. Throws when neither is usable so we never silently audit nothing.
 */
const resolveCampaignIds = async (
	admin: SupabaseClient<Database>,
	input: RunCampaignSafetyPreflightInput,
): Promise<string[]> => {
	if (input.batchKey) {
		// biome-ignore lint/suspicious/noExplicitAny: metadata->>'batchKey' filter not expressible via generated types.
		const { data, error } = await (admin as any)
			.from("campaigns")
			.select("id")
			.eq("workspace_id", input.workspaceId)
			.eq("metadata->>batchKey", input.batchKey);
		if (error) {
			throw new Error(
				`runCampaignSafetyPreflight: resolve batch: ${error.message}`,
			);
		}
		return ((data ?? []) as Array<{ id: string }>).map((row) => String(row.id));
	}
	const ids = input.campaignIds ?? [];
	if (ids.length === 0) {
		throw new Error(
			"runCampaignSafetyPreflight: require batchKey or at least one campaignId",
		);
	}
	return [...ids];
};

/**
 * Loads the queued campaign_recipients for the given campaigns, joined to the
 * safety-relevant contact columns. Chunks the campaign id `.in()` filter to stay
 * under the Supabase REST URL limit.
 */
const loadQueuedRecipients = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	campaignIds: readonly string[],
): Promise<PreflightRecipient[]> => {
	if (campaignIds.length === 0) return [];
	const recipients: PreflightRecipient[] = [];
	for (const idChunk of chunk(campaignIds, IN_CHUNK_SIZE)) {
		// biome-ignore lint/suspicious/noExplicitAny: joins onto contacts via embedded select not in generated types here.
		const { data, error } = await (admin as any)
			.from("campaign_recipients")
			.select(
				"id, campaign_id, contact_id, status, contacts:contact_id (id, phone_e164, consent_state, subscriber_status, deleted_at, deletion_requested_at, metadata)",
			)
			.eq("workspace_id", workspaceId)
			.eq("status", "queued")
			.in("campaign_id", idChunk);
		if (error) {
			throw new Error(
				`runCampaignSafetyPreflight: load recipients: ${error.message}`,
			);
		}
		for (const row of (data ?? []) as Array<Record<string, unknown>>) {
			// The embedded contact may arrive as an object or a single-element array
			// depending on the relationship cardinality reported by PostgREST.
			const rawContact = Array.isArray(row.contacts)
				? (row.contacts[0] ?? null)
				: (row.contacts ?? null);
			const contact = asRecord(rawContact);
			recipients.push({
				recipientId: String(row.id),
				campaignId: String(row.campaign_id),
				contactId: row.contact_id == null ? null : String(row.contact_id),
				phoneE164: (contact.phone_e164 as string | null) ?? null,
				consentState: (contact.consent_state as string | null) ?? null,
				subscriberStatus: (contact.subscriber_status as string | null) ?? null,
				deletedAt: (contact.deleted_at as string | null) ?? null,
				deletionRequestedAt:
					(contact.deletion_requested_at as string | null) ?? null,
				contactMetadata: asRecord(contact.metadata),
			});
		}
	}
	return recipients;
};

/**
 * DNC gate (severity 'dnc'): a recipient is do-not-contact when its contact has
 * opted out, unsubscribed, was deleted, or requested deletion. Emits one
 * 'dnc_opted_out' finding per offending recipient with the matched reasons as
 * evidence so the reviewer can see exactly why it fired.
 */
const dncGate: FindingProducer = (recipients) => {
	const findings: CampaignSafetyFindingInput[] = [];
	for (const recipient of recipients) {
		const reasons: string[] = [];
		if (recipient.consentState === "opted_out")
			reasons.push("consent_opted_out");
		if (recipient.subscriberStatus === "unsubscribed") {
			reasons.push("subscriber_unsubscribed");
		}
		if (recipient.deletedAt != null) reasons.push("contact_deleted");
		if (recipient.deletionRequestedAt != null) {
			reasons.push("deletion_requested");
		}
		if (reasons.length === 0) continue;
		findings.push({
			severity: "dnc",
			findingType: "dnc_opted_out",
			campaignRecipientId: recipient.recipientId,
			contactId: recipient.contactId,
			matchMethods: reasons,
			confidence: "high",
			evidence: {
				reasons,
				consentState: recipient.consentState,
				subscriberStatus: recipient.subscriberStatus,
				deletedAt: recipient.deletedAt,
				deletionRequestedAt: recipient.deletionRequestedAt,
			},
		});
	}
	return findings;
};

/**
 * Ordered list of deterministic, self-contained finding producers. Append-only:
 * new Switchbord-data-only gates slot in here.
 */
const FINDING_PRODUCERS: readonly FindingProducer[] = [dncGate];

/**
 * Runs the campaign safety preflight for a batch (or explicit campaign ids):
 *   1. resolve campaigns + their queued recipients (joined to contacts),
 *   2. open an audit row,
 *   3. run every deterministic gate over the recipients,
 *   4. persist findings, then complete the audit (writing recipient_set_hash),
 *   5. return the rolled-up audit summary.
 * On any error after the audit row is opened, marks the audit 'failed' and rethrows.
 */
export const runCampaignSafetyPreflightInSupabase = async (
	admin: SupabaseClient<Database>,
	input: RunCampaignSafetyPreflightInput,
): Promise<CampaignSafetyAuditSummary> => {
	const campaignIds = await resolveCampaignIds(admin, input);
	const recipients = await loadQueuedRecipients(
		admin,
		input.workspaceId,
		campaignIds,
	);

	const auditId = await startCampaignSafetyAuditInSupabase(admin, {
		workspaceId: input.workspaceId,
		batchKey: input.batchKey ?? null,
		campaignIds,
		mode: input.mode ?? "audit_only",
		config: input.config,
	});

	try {
		const findings: CampaignSafetyFindingInput[] = [];
		for (const produce of FINDING_PRODUCERS) {
			findings.push(...produce(recipients));
		}

		// EXTENSION POINT (BORD-702/703/704/705): plug identity-expanded gates here
		// (Travio prior-outreach, Neo4j relationship hits, UDB status hits, pax fuzzy
		// matching). They will need identity-expanded recipient context, so append
		// their findings after resolving that context — not from `recipients` alone.

		await recordCampaignSafetyFindingsInSupabase(admin, {
			auditId,
			workspaceId: input.workspaceId,
			findings,
		});

		const recipientIds = recipients.map((recipient) => recipient.recipientId);
		return await completeCampaignSafetyAuditInSupabase(admin, {
			auditId,
			workspaceId: input.workspaceId,
			recipientIds,
		});
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		await failCampaignSafetyAuditInSupabase(admin, {
			auditId,
			workspaceId: input.workspaceId,
			reason,
		});
		throw error;
	}
};
