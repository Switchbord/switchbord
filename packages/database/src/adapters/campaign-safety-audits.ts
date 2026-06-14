import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "../../types";

// BORD-701 (epic BORD-699): adapter for persisted campaign safety preflight
// evidence. The campaign_safety_audits / campaign_safety_audit_findings tables
// are newer than the committed generated Supabase types, so reads/writes go
// through the `(admin as any)` escape hatch — same pattern as other freshly
// migrated adapters (e.g. conversation_labels). Replace with typed access once
// types are regenerated.

export type CampaignSafetySeverity =
	| "hard_block"
	| "medium_review"
	| "dnc"
	| "prior_outreach"
	| "status_hit"
	| "pax_fuzzy"
	| "info";

export type CampaignSafetyAuditMode = "audit_only" | "apply_withholds";

export interface CampaignSafetyFindingInput {
	readonly severity: CampaignSafetySeverity;
	readonly findingType: string;
	readonly campaignRecipientId?: string | null;
	readonly contactId?: string | null;
	readonly matchedTravioId?: string | null;
	readonly matchMethods?: readonly string[];
	readonly evidence?: Record<string, unknown>;
	readonly confidence?: "high" | "medium" | "low" | null;
}

export interface CampaignSafetyAuditSummary {
	readonly id: string;
	readonly workspaceId: string;
	readonly batchKey: string | null;
	readonly campaignIds: readonly string[];
	readonly mode: CampaignSafetyAuditMode;
	readonly status: "running" | "completed" | "failed";
	readonly recipientSetHash: string | null;
	readonly recipientCount: number;
	readonly hardBlockCount: number;
	readonly mediumReviewCount: number;
	readonly dncCount: number;
	readonly priorOutreachCount: number;
	readonly statusHitCount: number;
	readonly paxFuzzyCount: number;
}

/**
 * Deterministic hash of the queued recipient set an audit covered. The launch
 * guard (BORD-700) recomputes this from the LIVE queued recipient ids at launch
 * time and compares: a mismatch means recipients changed after the audit, so
 * the audit is stale and launch must refuse. Sorting makes it order-independent.
 */
export const computeRecipientSetHash = (
	recipientIds: readonly string[],
): string => {
	const sorted = [...recipientIds].map((id) => id.trim()).sort();
	const hash = createHash("sha256");
	hash.update(sorted.join("\n"));
	return `sha256:${hash.digest("hex")}`;
};

const SEVERITY_COUNT_COLUMN: Record<CampaignSafetySeverity, string | null> = {
	hard_block: "hard_block_count",
	medium_review: "medium_review_count",
	dnc: "dnc_count",
	prior_outreach: "prior_outreach_count",
	status_hit: "status_hit_count",
	pax_fuzzy: "pax_fuzzy_count",
	info: null,
};

const mapAuditRow = (
	row: Record<string, unknown>,
): CampaignSafetyAuditSummary => ({
	id: String(row.id),
	workspaceId: String(row.workspace_id),
	batchKey: (row.batch_key as string | null) ?? null,
	campaignIds: Array.isArray(row.campaign_ids)
		? (row.campaign_ids as string[])
		: [],
	mode: (row.mode as CampaignSafetyAuditMode) ?? "audit_only",
	status: (row.status as "running" | "completed" | "failed") ?? "running",
	recipientSetHash: (row.recipient_set_hash as string | null) ?? null,
	recipientCount: Number(row.recipient_count ?? 0),
	hardBlockCount: Number(row.hard_block_count ?? 0),
	mediumReviewCount: Number(row.medium_review_count ?? 0),
	dncCount: Number(row.dnc_count ?? 0),
	priorOutreachCount: Number(row.prior_outreach_count ?? 0),
	statusHitCount: Number(row.status_hit_count ?? 0),
	paxFuzzyCount: Number(row.pax_fuzzy_count ?? 0),
});

/** Opens a new audit row in 'running' status. */
export const startCampaignSafetyAuditInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly batchKey?: string | null;
		readonly campaignIds?: readonly string[];
		readonly mode?: CampaignSafetyAuditMode;
		readonly config?: Record<string, unknown>;
	},
): Promise<string> => {
	if (!input.batchKey && (input.campaignIds?.length ?? 0) === 0) {
		throw new Error(
			"startCampaignSafetyAudit: require batchKey or at least one campaignId",
		);
	}
	// biome-ignore lint/suspicious/noExplicitAny: campaign_safety_audits not in generated types yet.
	const { data, error } = await (admin as any)
		.from("campaign_safety_audits")
		.insert({
			workspace_id: input.workspaceId,
			batch_key: input.batchKey ?? null,
			campaign_ids: input.campaignIds ?? [],
			mode: input.mode ?? "audit_only",
			status: "running",
			config: input.config ?? {},
		})
		.select("id")
		.single();
	if (error) {
		throw new Error(`startCampaignSafetyAudit: ${error.message}`);
	}
	return String(data.id);
};

/** Inserts findings in bulk and increments the audit's rolled-up severity counts. */
export const recordCampaignSafetyFindingsInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly auditId: string;
		readonly workspaceId: string;
		readonly findings: readonly CampaignSafetyFindingInput[];
	},
): Promise<void> => {
	if (input.findings.length === 0) return;
	const rows = input.findings.map((finding) => ({
		audit_id: input.auditId,
		workspace_id: input.workspaceId,
		severity: finding.severity,
		finding_type: finding.findingType,
		campaign_recipient_id: finding.campaignRecipientId ?? null,
		contact_id: finding.contactId ?? null,
		matched_travio_id: finding.matchedTravioId ?? null,
		match_methods: finding.matchMethods ?? [],
		evidence: finding.evidence ?? {},
		confidence: finding.confidence ?? null,
	}));
	// biome-ignore lint/suspicious/noExplicitAny: findings table not in generated types yet.
	const { error } = await (admin as any)
		.from("campaign_safety_audit_findings")
		.insert(rows);
	if (error) {
		throw new Error(`recordCampaignSafetyFindings: ${error.message}`);
	}
};

/**
 * Completes an audit: writes the recipient_set_hash + count, recomputes the
 * rolled-up severity counts from the persisted findings (authoritative — avoids
 * drift from incremental counting), and flips status to 'completed'.
 */
export const completeCampaignSafetyAuditInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly auditId: string;
		readonly workspaceId: string;
		readonly recipientIds: readonly string[];
		readonly summary?: Record<string, unknown>;
		readonly artifactPaths?: readonly string[];
	},
): Promise<CampaignSafetyAuditSummary> => {
	// biome-ignore lint/suspicious/noExplicitAny: findings table not in generated types yet.
	const { data: findingRows, error: findingsError } = await (admin as any)
		.from("campaign_safety_audit_findings")
		.select("severity")
		.eq("audit_id", input.auditId)
		.eq("workspace_id", input.workspaceId);
	if (findingsError) {
		throw new Error(
			`completeCampaignSafetyAudit: load findings: ${findingsError.message}`,
		);
	}
	const counts: Record<string, number> = {
		hard_block_count: 0,
		medium_review_count: 0,
		dnc_count: 0,
		prior_outreach_count: 0,
		status_hit_count: 0,
		pax_fuzzy_count: 0,
	};
	for (const row of (findingRows ?? []) as Array<{ severity: string }>) {
		const column =
			SEVERITY_COUNT_COLUMN[row.severity as CampaignSafetySeverity];
		if (column) counts[column] = (counts[column] ?? 0) + 1;
	}
	// biome-ignore lint/suspicious/noExplicitAny: audits table not in generated types yet.
	const { data, error } = await (admin as any)
		.from("campaign_safety_audits")
		.update({
			status: "completed",
			recipient_set_hash: computeRecipientSetHash(input.recipientIds),
			recipient_count: input.recipientIds.length,
			summary: input.summary ?? {},
			artifact_paths: input.artifactPaths ?? [],
			finished_at: new Date().toISOString(),
			updated_at: new Date().toISOString(),
			...counts,
		})
		.eq("id", input.auditId)
		.eq("workspace_id", input.workspaceId)
		.select("*")
		.single();
	if (error) {
		throw new Error(`completeCampaignSafetyAudit: ${error.message}`);
	}
	return mapAuditRow(data);
};

/** Marks an audit 'failed' (preflight errored mid-run). Best-effort. */
export const failCampaignSafetyAuditInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly auditId: string;
		readonly workspaceId: string;
		readonly reason: string;
	},
): Promise<void> => {
	// biome-ignore lint/suspicious/noExplicitAny: audits table not in generated types yet.
	await (admin as any)
		.from("campaign_safety_audits")
		.update({
			status: "failed",
			error_reason: input.reason.slice(0, 2000),
			finished_at: new Date().toISOString(),
			updated_at: new Date().toISOString(),
		})
		.eq("id", input.auditId)
		.eq("workspace_id", input.workspaceId);
};

/**
 * Latest COMPLETED audit for a batchKey (preferred) or a campaign id, used by
 * the launch guard (BORD-700). Returns null when none exists.
 */
export const getLatestCampaignSafetyAuditFromSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly batchKey?: string | null;
		readonly campaignId?: string | null;
	},
): Promise<CampaignSafetyAuditSummary | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: audits table not in generated types yet.
	let query = (admin as any)
		.from("campaign_safety_audits")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("status", "completed");
	if (input.batchKey) {
		query = query.eq("batch_key", input.batchKey);
	} else if (input.campaignId) {
		query = query.contains("campaign_ids", [input.campaignId]);
	} else {
		throw new Error(
			"getLatestCampaignSafetyAudit: require batchKey or campaignId",
		);
	}
	const { data, error } = await query
		.order("started_at", { ascending: false })
		.limit(1)
		.maybeSingle();
	if (error) {
		throw new Error(`getLatestCampaignSafetyAudit: ${error.message}`);
	}
	return data ? mapAuditRow(data) : null;
};

/**
 * Launch-guard verdict for a campaign's live queued recipient set. PASS only
 * when a completed audit exists, has zero hard blocks, and its recipient set
 * hash matches the live queued set (i.e. recipients have not changed since the
 * audit). Returns a structured reason on every block so the caller can throw a
 * loud, specific error.
 */
export const evaluateCampaignLaunchGuard = (
	audit: CampaignSafetyAuditSummary | null,
	liveQueuedRecipientIds: readonly string[],
):
	| { readonly ok: true; readonly auditId: string }
	| { readonly ok: false; readonly reason: string } => {
	if (!audit) {
		return {
			ok: false,
			reason: "no completed campaign safety preflight audit found",
		};
	}
	if (audit.hardBlockCount > 0) {
		return {
			ok: false,
			reason: `safety preflight audit ${audit.id} has ${audit.hardBlockCount} hard-block finding(s)`,
		};
	}
	// An audit of an empty recipient set hashes to the fixed empty-set digest and
	// would vacuously match a campaign that currently has zero queued recipients.
	// Refuse — a "preflight of nothing" is not evidence anything was checked.
	// (launchCampaign separately rejects zero queued recipients, but the guard
	// must be sound on its own for any future caller — adversarial review #4.)
	if (liveQueuedRecipientIds.length === 0 || audit.recipientCount === 0) {
		return {
			ok: false,
			reason: `safety preflight audit ${audit.id} or live recipient set is empty; rerun preflight on a non-empty set`,
		};
	}
	const liveHash = computeRecipientSetHash(liveQueuedRecipientIds);
	if (audit.recipientSetHash !== liveHash) {
		return {
			ok: false,
			reason: `recipient set changed since audit ${audit.id} (expected ${audit.recipientSetHash}, got ${liveHash}); rerun preflight`,
		};
	}
	return { ok: true, auditId: audit.id };
};
