import { createAdminClient } from "@repo/database";
import { secureWebhook } from "@repo/security";
import { NextResponse } from "next/server";
import {
	ingestMetaWebhook,
	verifyMetaWebhookChallenge,
} from "@/lib/meta-webhook";

// ---------------------------------------------------------------------------
// BORD-289: Template lifecycle webhook handler
//
// Meta sends TEMPLATE_STATUS_UPDATE events when a template is approved,
// rejected, paused, disabled, or reinstated. The payload arrives as a
// change entry with field === "message_template_status_update".
//
// This handler pre-processes those changes inline and updates the local
// templates table, then delegates the rest of the envelope to the standard
// ingestMetaWebhook path (which handles messages / statuses).
// ---------------------------------------------------------------------------

/** Meta template status events → local template_status enum values */
const META_EVENT_TO_STATUS: Record<
	string,
	"approved" | "rejected" | "paused" | "disabled" | "pending_approval" | "draft"
> = {
	APPROVED: "approved",
	REINSTATED: "approved",
	REJECTED: "rejected",
	PAUSED: "paused",
	DISABLED: "disabled",
};

interface TemplateStatusChange {
	readonly event?: string;
	readonly message_template_id?: number | string;
	readonly message_template_name?: string;
	readonly message_template_language?: string;
	readonly reason?: string;
	readonly disable_date?: string;
	readonly other_info?: Record<string, unknown>;
	readonly quality_score?: unknown;
}

/**
 * Processes message_template_status_update changes from a Meta webhook
 * envelope.  Uses the admin Supabase client so it bypasses RLS and works
 * without a user session.  Scoped to the workspace identified by the `?w=`
 * query parameter (if present).
 */
const processTemplateStatusUpdates = async (
	parsedBody: unknown,
	workspaceId: string | null,
): Promise<number> => {
	const envelope = parsedBody as {
		entry?: Array<{
			changes?: Array<{
				field?: string;
				value?: unknown;
			}>;
		}>;
	};

	if (!Array.isArray(envelope?.entry)) {
		return 0;
	}

	const templateChanges: TemplateStatusChange[] = [];

	for (const entry of envelope.entry) {
		if (!Array.isArray(entry?.changes)) continue;
		for (const change of entry.changes) {
			if (change?.field === "message_template_status_update") {
				templateChanges.push(change.value as TemplateStatusChange);
			}
		}
	}

	if (templateChanges.length === 0) {
		return 0;
	}

	const admin = createAdminClient();
	let processed = 0;

	for (const change of templateChanges) {
		const metaTemplateId =
			change.message_template_id != null
				? String(change.message_template_id)
				: null;

		if (!metaTemplateId) {
			console.warn(
				"[BORD-289] template_status_update missing message_template_id, skipping",
			);
			continue;
		}

		const event = change.event ?? "";
		const localStatus = META_EVENT_TO_STATUS[event];

		if (!localStatus) {
			console.warn(
				`[BORD-289] unknown template status event: ${event}, skipping`,
			);
			continue;
		}

		const now = new Date().toISOString();

		// Build the update payload — use (admin as any) for the new jsonb columns
		// until the generated types are regenerated after the migration is applied.
		const updatePayload: Record<string, unknown> = {
			status: localStatus,
			updated_at: now,
		};

		if (change.reason) {
			(updatePayload as Record<string, unknown>).rejection_reasons = {
				reason: change.reason,
			};
		}

		if (change.quality_score != null) {
			(updatePayload as Record<string, unknown>).quality_score =
				change.quality_score;
		}

		// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
		let query = (admin as any)
			.from("templates")
			.update(updatePayload)
			.eq("meta_template_id", metaTemplateId);

		if (workspaceId) {
			query = query.eq("workspace_id", workspaceId);
		}

		const { error } = await query;

		if (error) {
			console.error(
				`[BORD-289] failed to update template ${metaTemplateId}: ${error.message}`,
			);
		} else {
			console.info(
				`[BORD-289] template ${metaTemplateId} updated to status=${localStatus}`,
			);
			processed++;
		}
	}

	return processed;
};

export const GET = async (request: Request) =>
	verifyMetaWebhookChallenge(request);

export const POST = async (request: Request) => {
	try {
		await secureWebhook(request);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Webhook access denied";
		return NextResponse.json({ error: message }, { status: 429 });
	}

	// BORD-289: Clone the request so that ingestMetaWebhook can still read
	// the body (request bodies can only be consumed once).
	const clonedForIngestion = request.clone();

	// Pre-process TEMPLATE_STATUS_UPDATE changes before handing off to the
	// standard ingestion path.  We read+parse the body here and handle any
	// template lifecycle events inline.
	const workspaceId = new URL(request.url).searchParams.get("w");
	try {
		const rawBody = await request.text();
		let parsed: unknown = null;
		try {
			parsed = JSON.parse(rawBody);
		} catch {
			// Non-JSON body — let ingestMetaWebhook handle the error response.
		}

		if (parsed !== null) {
			await processTemplateStatusUpdates(parsed, workspaceId);
		}
	} catch (error) {
		// Template status processing is best-effort — log and continue so
		// the normal ingest path (messages/statuses) is not affected.
		console.error("[BORD-289] template status update processing error:", error);
	}

	return ingestMetaWebhook(
		clonedForIngestion,
		"whatsapp",
		workspaceId ?? undefined,
	);
};
