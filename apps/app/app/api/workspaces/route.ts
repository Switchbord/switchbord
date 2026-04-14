import { analytics } from "@repo/analytics/server";
import { auth } from "@repo/auth/server";
import { createWorkspace, getUserWorkspaces } from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";

const createWorkspaceSchema = z.object({
	name: z.string().min(2).max(80),
	slug: z
		.string()
		.min(2)
		.max(40)
		.regex(/^[a-z0-9-]+$/)
		.optional(),
	timezone: z.string().optional(),
});

export const POST = async (request: Request) => {
	const authState = await auth();
	if (!authState.userId) {
		return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
	}

	// Prevent creating multiple workspaces (alpha: 1 per user)
	const existing = await getUserWorkspaces(authState.userId);
	if (existing.length > 0) {
		return NextResponse.json(
			{ error: "You already have a workspace" },
			{ status: 409 },
		);
	}

	let rawBody: unknown;
	try {
		rawBody = await request.json();
	} catch {
		return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
	}

	const parsed = createWorkspaceSchema.safeParse(rawBody);
	if (!parsed.success) {
		return NextResponse.json(
			{ error: "Invalid request body", details: parsed.error.flatten() },
			{ status: 400 },
		);
	}

	const { name, timezone = "UTC" } = parsed.data;

	// Generate slug from name
	let slug = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 48);

	if (!slug) slug = "workspace";

	// Add random suffix to avoid collisions
	slug = `${slug}-${Math.random().toString(36).slice(2, 6)}`;

	const workspace = await createWorkspace({
		name,
		slug,
		timezone,
		ownerUserId: authState.userId,
	});

	analytics?.capture({
		distinctId: authState.userId,
		event: "workspace_created",
		properties: {
			workspaceId: workspace.id,
			workspaceName: workspace.name,
			workspaceSlug: workspace.slug,
		},
	});
	await analytics?.shutdown();

	return NextResponse.json({ workspace }, { status: 201 });
};
