import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";

const errorResponse = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (error instanceof z.ZodError) {
		return NextResponse.json(
			{ error: "validation_error", issues: error.issues },
			{ status: 400 },
		);
	}
	captureException(error);
	return NextResponse.json(
		{
			error: "request_failed",
			detail: error instanceof Error ? error.message : "unknown",
		},
		{ status: 500 },
	);
};

/**
 * GET /api/tags
 * Returns all tags for the workspace.
 */
export const GET = async () => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: tags table pending generated-types refresh
		const result = await (admin as any)
			.from("tags")
			.select("id, label, tone")
			.eq("workspace_id", workspaceId)
			.order("label", { ascending: true });
		return NextResponse.json({ tags: result.data ?? [] });
	} catch (error) {
		return errorResponse(error);
	}
};

const createTagSchema = z.object({
	label: z
		.string()
		.min(1, "Label must not be empty")
		.max(64, "Label must be 64 characters or fewer")
		.transform((s) => s.trim()),
});

/**
 * POST /api/tags
 * Create a new tag for the workspace. Returns existing tag if label already exists.
 */
export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const raw = await request.json().catch(() => ({}));
		const { label } = createTagSchema.parse(raw);
		const admin = createAdminClient();

		// Guard against tag proliferation — cap at 500 tags per workspace.
		// biome-ignore lint/suspicious/noExplicitAny: tags table pending generated-types refresh
		const countResult = await (admin as any)
			.from("tags")
			.select("id", { count: "exact", head: true })
			.eq("workspace_id", workspaceId);
		if ((countResult.count ?? 0) >= 500) {
			return NextResponse.json(
				{
					error: "tag_limit_exceeded",
					detail: "Workspace has reached the 500-tag limit.",
				},
				{ status: 429 },
			);
		}

		// biome-ignore lint/suspicious/noExplicitAny: tags table pending generated-types refresh
		await (admin as any)
			.from("tags")
			.upsert([{ workspace_id: workspaceId, label, tone: "neutral" }], {
				onConflict: "workspace_id,label",
				ignoreDuplicates: true,
			});
		// biome-ignore lint/suspicious/noExplicitAny: tags table pending generated-types refresh
		const tagResult = await (admin as any)
			.from("tags")
			.select("id, label, tone")
			.eq("workspace_id", workspaceId)
			.eq("label", label)
			.single();
		if (tagResult.error) {
			throw new Error(`create tag: ${tagResult.error.message}`);
		}
		return NextResponse.json({ tag: tagResult.data }, { status: 201 });
	} catch (error) {
		return errorResponse(error);
	}
};
