/**
 * BORD-322: ElevenLabs KB sync endpoint.
 *
 * POST /api/elevenlabs/kb/sync
 *
 * For the current workspace, reads every `workspace_knowledge_entries` row
 * whose tags contain `kb` or `memory` (the two operator-curated knowledge
 * sources Margaret also reads) and mirrors each into the configured
 * ElevenLabs voice agent's knowledge base.
 *
 * Per-row sync state is tracked via `elevenlabs_document_id`:
 *   - null     → create a new document via POST
 *                /v1/convai/agents/{agent_id}/knowledge-base
 *   - present  → update the document via PATCH
 *                /v1/convai/knowledge-base/{document_id}
 *
 * `dryRun` is the default: we return what *would* be sent without hitting
 * ElevenLabs. Operators flip `dryRun: false` once they've verified the plan.
 * Keeps this ship safe to merge even if the remote API shape shifts.
 */
import { createAdminClient, readWorkspaceSecret } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";

const ELEVENLABS_AGENT_KB_ENDPOINT = (agentId: string) =>
	`https://api.elevenlabs.io/v1/convai/agents/${encodeURIComponent(agentId)}/knowledge-base`;

const ELEVENLABS_KB_DOC_ENDPOINT = (documentId: string) =>
	`https://api.elevenlabs.io/v1/convai/knowledge-base/${encodeURIComponent(documentId)}`;

const payloadSchema = z.object({
	dryRun: z.boolean().optional(),
	tags: z.array(z.string()).optional(),
});

type KbEntry = {
	readonly id: string;
	readonly title: string;
	readonly body: string;
	readonly tags: readonly string[] | null;
	readonly elevenlabs_document_id: string | null;
};

type SyncAction = {
	readonly entryId: string;
	readonly title: string;
	readonly verb: "create" | "update";
	readonly documentId?: string;
	readonly ok: boolean;
	readonly status?: number;
	readonly error?: string;
};

async function upsertRemoteDocument(params: {
	readonly apiKey: string;
	readonly agentId: string;
	readonly entry: KbEntry;
}): Promise<{
	readonly ok: boolean;
	readonly status: number;
	readonly documentId?: string;
	readonly error?: string;
}> {
	const headers: Record<string, string> = {
		"xi-api-key": params.apiKey,
		"Content-Type": "application/json",
		Accept: "application/json",
	};
	const existingId = params.entry.elevenlabs_document_id;

	// The ElevenLabs conversational-AI API accepts a KB document as
	// `{ name, text }`. If the shape shifts upstream this route surfaces
	// the ElevenLabs status code to the caller unchanged.
	const body = JSON.stringify({
		name: params.entry.title,
		text: params.entry.body,
	});

	const url = existingId
		? ELEVENLABS_KB_DOC_ENDPOINT(existingId)
		: ELEVENLABS_AGENT_KB_ENDPOINT(params.agentId);
	const method = existingId ? "PATCH" : "POST";

	try {
		const res = await fetch(url, { method, headers, body });
		if (!res.ok) {
			return {
				ok: false,
				status: res.status,
				error: `ElevenLabs returned ${res.status}`,
				documentId: existingId ?? undefined,
			};
		}
		const json = (await res.json().catch(() => ({}))) as {
			id?: string;
			document_id?: string;
		};
		return {
			ok: true,
			status: res.status,
			documentId: existingId ?? json.id ?? json.document_id ?? undefined,
		};
	} catch (error) {
		return {
			ok: false,
			status: 0,
			error: error instanceof Error ? error.message : "network_error",
			documentId: existingId ?? undefined,
		};
	}
}

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireAiProviderConfigAccess();
		const payload = payloadSchema.parse(await request.json().catch(() => ({})));
		const dryRun = payload.dryRun ?? true;
		const tagFilter = payload.tags ?? ["kb", "memory"];

		const admin = createAdminClient();

		// Load workspace → need agent ID.
		const { data: wsRow } = await (
			admin as unknown as {
				from: (t: string) => {
					select: (c: string) => {
						eq: (
							c: string,
							v: string,
						) => {
							maybeSingle: () => Promise<{
								data: { elevenlabs_agent_id?: string | null } | null;
							}>;
						};
					};
				};
			}
		)
			.from("workspaces")
			.select("elevenlabs_agent_id")
			.eq("id", workspaceId)
			.maybeSingle();
		const agentId = wsRow?.elevenlabs_agent_id ?? null;

		// Load KB rows whose tags overlap `kb` / `memory`. Using tags && filter.
		const { data: rows, error: rowsError } = await (
			admin as unknown as {
				from: (t: string) => {
					select: (c: string) => {
						eq: (
							c: string,
							v: string,
						) => {
							overlaps: (
								c: string,
								v: readonly string[],
							) => Promise<{ data: KbEntry[] | null; error: unknown }>;
						};
					};
				};
			}
		)
			.from("workspace_knowledge_entries")
			.select("id, title, body, tags, elevenlabs_document_id")
			.eq("workspace_id", workspaceId)
			.overlaps("tags", tagFilter);

		if (rowsError) {
			captureException(rowsError);
			return NextResponse.json({ error: "kb_read_failed" }, { status: 500 });
		}

		const entries = (rows ?? []) as KbEntry[];

		if (!agentId) {
			return NextResponse.json(
				{
					error: "elevenlabs_agent_not_configured",
					hint: "Set the ElevenLabs Agent ID under Settings → Integrations → AI → ElevenLabs.",
					candidates: entries.length,
				},
				{ status: 400 },
			);
		}

		// Dry run — return planned actions without touching ElevenLabs.
		if (dryRun) {
			return NextResponse.json({
				dryRun: true,
				agentId,
				candidates: entries.length,
				actions: entries.map((entry) => ({
					entryId: entry.id,
					title: entry.title,
					verb: entry.elevenlabs_document_id ? "update" : "create",
					documentId: entry.elevenlabs_document_id ?? undefined,
					ok: true,
				})) satisfies SyncAction[],
			});
		}

		// Live sync — resolve API key from vault.
		const apiKey = await readWorkspaceSecret({
			workspaceId,
			kind: "elevenlabs-api-key",
			allowMissing: true,
		});
		if (!apiKey) {
			return NextResponse.json(
				{ error: "elevenlabs_api_key_missing" },
				{ status: 400 },
			);
		}

		const actions: SyncAction[] = [];
		for (const entry of entries) {
			const result = await upsertRemoteDocument({ apiKey, agentId, entry });
			actions.push({
				entryId: entry.id,
				title: entry.title,
				verb: entry.elevenlabs_document_id ? "update" : "create",
				documentId: result.documentId,
				ok: result.ok,
				status: result.status,
				error: result.error,
			});

			// Persist the remote document id when we learn it (creates only).
			if (result.ok && result.documentId && !entry.elevenlabs_document_id) {
				await (
					admin as unknown as {
						from: (t: string) => {
							update: (row: Record<string, unknown>) => {
								eq: (c: string, v: string) => Promise<unknown>;
							};
						};
					}
				)
					.from("workspace_knowledge_entries")
					.update({ elevenlabs_document_id: result.documentId })
					.eq("id", entry.id);
			}
		}

		const succeeded = actions.filter((a) => a.ok).length;
		return NextResponse.json({
			dryRun: false,
			agentId,
			candidates: entries.length,
			succeeded,
			failed: entries.length - succeeded,
			actions,
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (error instanceof z.ZodError) {
			return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
		}
		captureException(error);
		return NextResponse.json(
			{
				error:
					error instanceof Error ? error.message : "elevenlabs_sync_failed",
			},
			{ status: 500 },
		);
	}
};
