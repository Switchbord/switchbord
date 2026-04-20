// ---------------------------------------------------------------------------
// /api/internal/templates — Template CRUD via Meta Graph API (BORD-290)
// ---------------------------------------------------------------------------
//
// GET  /internal/templates         → list templates from DB
// POST /internal/templates         → create template in DB + Meta Graph API
// DELETE /internal/templates?id=…  → delete from Meta first, then from DB
// ---------------------------------------------------------------------------

import {
	createAdminClient,
	listTemplates,
	resolveWorkspaceSecret,
} from "@repo/database";
import { createMetaTemplate, deleteMetaTemplate } from "@repo/whatsapp";
import type { NextRequest } from "next/server";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

// ---------------------------------------------------------------------------
// Helpers — resolve WABA ID and Meta access token for a workspace
// ---------------------------------------------------------------------------

/**
 * Attempt to resolve the WABA ID for a workspace.
 * Checks the `channels` table's waba_id column (the canonical source),
 * falling back gracefully if nothing is found.
 */
const resolveWabaId = async (workspaceId: string): Promise<string | null> => {
	try {
		const admin = createAdminClient();
		const result = await admin
			.from("channels")
			.select("waba_id")
			.eq("workspace_id", workspaceId)
			.order("created_at", { ascending: false })
			.limit(1)
			.maybeSingle();
		return result.data?.waba_id ?? null;
	} catch {
		return null;
	}
};

// workspaceId resolved via resolveDefaultWorkspaceId from @/lib/workspace-resolver

// ---------------------------------------------------------------------------
// GET — list templates from DB
// ---------------------------------------------------------------------------

export const GET = async (req: NextRequest) => {
	const { searchParams } = req.nextUrl;
	const limit = Math.min(
		Number.parseInt(searchParams.get("limit") ?? "50", 10) || 50,
		200,
	);
	const offset = Math.max(
		Number.parseInt(searchParams.get("offset") ?? "0", 10) || 0,
		0,
	);
	return Response.json({
		templates: await listTemplates(
			limit,
			offset,
			// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
			(await resolveDefaultWorkspaceId())!,
		),
	});
};

// ---------------------------------------------------------------------------
// POST — create template in DB + submit to Meta Graph API
// ---------------------------------------------------------------------------

export const POST = async (req: NextRequest) => {
	let body: unknown;
	try {
		body = await req.json();
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}

	const input = body as {
		name?: string;
		language?: string;
		locale?: string;
		category?: string;
		components?: unknown[];
		preview?: string;
		variables?: string[];
	};

	const name = input.name?.trim();
	// support both "language" and "locale" field names
	const locale = (input.language ?? input.locale)?.trim();
	const category = input.category?.trim()?.toUpperCase();
	const components = Array.isArray(input.components) ? input.components : [];
	const preview = input.preview?.trim() ?? "";
	const variables: string[] = Array.isArray(input.variables)
		? input.variables
		: [];

	if (!name) {
		return Response.json({ error: "name is required" }, { status: 400 });
	}
	if (!locale) {
		return Response.json(
			{ error: "language (or locale) is required" },
			{ status: 400 },
		);
	}
	if (
		!category ||
		!["MARKETING", "UTILITY", "AUTHENTICATION"].includes(category)
	) {
		return Response.json(
			{
				error:
					"category is required and must be one of: MARKETING, UTILITY, AUTHENTICATION",
			},
			{ status: 400 },
		);
	}

	const admin = createAdminClient();

	// Resolve workspace
	const workspaceId = await resolveDefaultWorkspaceId();
	if (!workspaceId) {
		return Response.json(
			{ error: "No workspace found. Configure the workspace first." },
			{ status: 500 },
		);
	}

	// Resolve channel for channel_id FK
	const channelResult = await admin
		.from("channels")
		.select("id, waba_id")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: false })
		.limit(1)
		.maybeSingle();
	const channelId = channelResult.data?.id ?? null;

	// ---------------------------------------------------------------------------
	// 1. Insert into local DB first (status = pending_approval)
	// ---------------------------------------------------------------------------
	const now = new Date().toISOString();
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const insertResult = await (admin as any)
		.from("templates")
		.insert({
			workspace_id: workspaceId,
			channel_id: channelId,
			name,
			locale,
			category: category.toLowerCase() as
				| "marketing"
				| "utility"
				| "authentication",
			status: "pending_approval",
			preview,
			variables,
			// biome-ignore lint/suspicious/noExplicitAny: components column not yet in generated types
			components: components as any,
			last_synced_at: now,
		})
		.select("id, name, locale, category, status, meta_template_id")
		.single();

	if (insertResult.error) {
		return Response.json(
			{
				error: `Failed to save template to database: ${insertResult.error.message}`,
			},
			{ status: 500 },
		);
	}

	const dbTemplate = insertResult.data as {
		id: string;
		name: string;
		locale: string;
		category: string;
		status: string;
		meta_template_id: string | null;
	};

	// ---------------------------------------------------------------------------
	// 2. Submit to Meta Graph API (non-blocking — skip gracefully if not configured)
	// ---------------------------------------------------------------------------
	let metaTemplateId: string | null = null;
	let metaStatus: string | null = null;
	let metaWarning: string | undefined;

	try {
		const wabaId =
			channelResult.data?.waba_id ?? (await resolveWabaId(workspaceId));

		if (!wabaId) {
			metaWarning =
				"[BORD-290] Skipping Meta template submission: no WABA ID found on channel. Configure the channel first.";
			console.warn(metaWarning);
		} else {
			const accessToken = await resolveWorkspaceSecret(
				"meta-access-token",
				workspaceId,
			);

			if (!accessToken) {
				metaWarning =
					"[BORD-290] Skipping Meta template submission: no meta-access-token configured for this workspace.";
				console.warn(metaWarning);
			} else {
				const metaResult = await createMetaTemplate(accessToken, wabaId, {
					name,
					language: locale,
					category,
					components,
				});
				metaTemplateId = metaResult.id;
				metaStatus = metaResult.status;

				// Persist the Meta template ID back into the DB record
				// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
				const updateResult = await (admin as any)
					.from("templates")
					.update({
						meta_template_id: metaTemplateId,
						status:
							metaStatus?.toUpperCase() === "APPROVED"
								? "approved"
								: "pending_approval",
						updated_at: new Date().toISOString(),
					})
					.eq("id", dbTemplate.id);

				if (updateResult.error) {
					console.warn(
						`[BORD-290] Failed to update meta_template_id after Meta submission: ${updateResult.error.message}`,
					);
				}
			}
		}
	} catch (error) {
		// Meta call failed — log the error but don't fail the request
		// (template is saved locally; Meta can be retried via sync)
		metaWarning = `[BORD-290] Meta template submission failed (saved locally): ${error instanceof Error ? error.message : String(error)}`;
		console.warn(metaWarning);
	}

	return Response.json(
		{
			ok: true,
			template: {
				...dbTemplate,
				meta_template_id: metaTemplateId ?? dbTemplate.meta_template_id,
				meta_status: metaStatus,
			},
			...(metaWarning ? { warning: metaWarning } : {}),
		},
		{ status: 201 },
	);
};

// ---------------------------------------------------------------------------
// DELETE — remove from Meta first, then from DB
// ---------------------------------------------------------------------------

export const DELETE = async (req: NextRequest) => {
	const { searchParams } = req.nextUrl;
	const templateId = searchParams.get("id")?.trim();

	if (!templateId) {
		return Response.json(
			{ error: "id query parameter is required" },
			{ status: 400 },
		);
	}

	const admin = createAdminClient();

	// Fetch the template row to get name and workspace
	const fetchResult = await admin
		.from("templates")
		.select("id, name, workspace_id, meta_template_id")
		.eq("id", templateId)
		.maybeSingle();

	if (fetchResult.error) {
		return Response.json(
			{ error: `Failed to fetch template: ${fetchResult.error.message}` },
			{ status: 500 },
		);
	}

	if (!fetchResult.data) {
		return Response.json({ error: "Template not found" }, { status: 404 });
	}

	const template = fetchResult.data as {
		id: string;
		name: string;
		workspace_id: string;
		meta_template_id: string | null;
	};

	// ---------------------------------------------------------------------------
	// 1. Delete from Meta first (skip gracefully if not configured)
	// ---------------------------------------------------------------------------
	let metaWarning: string | undefined;

	try {
		const wabaId = await resolveWabaId(template.workspace_id);

		if (!wabaId) {
			metaWarning =
				"[BORD-290] Skipping Meta template deletion: no WABA ID found. Deleting from local DB only.";
			console.warn(metaWarning);
		} else {
			const accessToken = await resolveWorkspaceSecret(
				"meta-access-token",
				template.workspace_id,
			);

			if (!accessToken) {
				metaWarning =
					"[BORD-290] Skipping Meta template deletion: no meta-access-token configured. Deleting from local DB only.";
				console.warn(metaWarning);
			} else {
				// Meta DELETE uses template name (removes all language variants)
				await deleteMetaTemplate(accessToken, wabaId, template.name);
			}
		}
	} catch (error) {
		// Meta delete failed — log but proceed with local deletion
		metaWarning = `[BORD-290] Meta template deletion failed (will delete locally): ${error instanceof Error ? error.message : String(error)}`;
		console.warn(metaWarning);
	}

	// ---------------------------------------------------------------------------
	// 2. Delete from local DB
	// ---------------------------------------------------------------------------
	const deleteResult = await admin
		.from("templates")
		.delete()
		.eq("id", templateId);

	if (deleteResult.error) {
		return Response.json(
			{
				error: `Failed to delete template from database: ${deleteResult.error.message}`,
			},
			{ status: 500 },
		);
	}

	return Response.json(
		{
			ok: true,
			deleted: { id: templateId, name: template.name },
			...(metaWarning ? { warning: metaWarning } : {}),
		},
		{ status: 200 },
	);
};
