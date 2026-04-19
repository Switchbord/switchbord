import { createAdminClient } from "@repo/database";
import type { Database } from "@repo/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";

type AiAgentUpdate = Database["public"]["Tables"]["ai_agents"]["Update"];

const updateAgentSchema = z.object({
	name: z.string().min(1).max(200).optional(),
	description: z.string().max(1000).nullable().optional(),
	system_prompt: z.string().min(1).max(50000).optional(),
	model: z.string().min(1).max(100).optional(),
	temperature: z.number().min(0).max(2).optional(),
	max_tokens: z.number().int().min(1).max(128000).optional(),
	is_active: z.boolean().optional(),
});

const errorResponse = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (error instanceof Error && error.message === "agent_not_found") {
		return NextResponse.json({ error: "agent_not_found" }, { status: 404 });
	}
	if (error instanceof z.ZodError) {
		return NextResponse.json(
			{ error: "validation_error", issues: error.issues },
			{ status: 400 },
		);
	}
	return NextResponse.json(
		{
			error: "agent_request_failed",
			detail: error instanceof Error ? error.message : "unknown",
		},
		{ status: 500 },
	);
};

/**
 * PATCH /api/agents/[id]
 * Update an agent. Only provided fields are changed.
 * workspaceId is resolved from the authenticated session — never from the request body.
 */
export const PATCH = async (
	request: Request,
	{ params }: { params: Promise<{ id: string }> },
) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const { id } = await params;
		const raw = await request.json().catch(() => ({}));
		const payload = updateAgentSchema.parse(raw);
		const admin = createAdminClient();

		// Build update object from provided fields only
		const updatePayload: AiAgentUpdate = {};
		if (payload.name !== undefined) updatePayload.name = payload.name;
		if (payload.description !== undefined)
			updatePayload.description = payload.description;
		if (payload.system_prompt !== undefined)
			updatePayload.system_prompt = payload.system_prompt;
		if (payload.model !== undefined) updatePayload.model = payload.model;
		if (payload.temperature !== undefined)
			updatePayload.temperature = payload.temperature;
		if (payload.max_tokens !== undefined)
			updatePayload.max_tokens = payload.max_tokens;
		if (payload.is_active !== undefined)
			updatePayload.is_active = payload.is_active;

		if (Object.keys(updatePayload).length === 0) {
			// No fields to update — just return the current agent
			const { data, error } = await admin
				.from("ai_agents")
				.select(
					"id, name, description, system_prompt, model, temperature, max_tokens, is_active, created_at, updated_at",
				)
				.eq("workspace_id", workspaceId)
				.eq("id", id)
				.maybeSingle();

			if (error) throw new Error(error.message);
			if (!data) throw new Error("agent_not_found");

			return NextResponse.json({ agent: data });
		}

		const { data, error } = await admin
			.from("ai_agents")
			.update(updatePayload)
			.eq("workspace_id", workspaceId)
			.eq("id", id)
			.select(
				"id, name, description, system_prompt, model, temperature, max_tokens, is_active, created_at, updated_at",
			)
			.maybeSingle();

		if (error) throw new Error(error.message);
		if (!data) throw new Error("agent_not_found");

		return NextResponse.json({ agent: data });
	} catch (error) {
		return errorResponse(error);
	}
};

/**
 * DELETE /api/agents/[id]
 * Hard-delete an agent from the workspace.
 * workspaceId is resolved from the authenticated session — never from the request body.
 */
export const DELETE = async (
	_request: Request,
	{ params }: { params: Promise<{ id: string }> },
) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const { id } = await params;
		const admin = createAdminClient();

		const { error } = await admin
			.from("ai_agents")
			.delete()
			.eq("workspace_id", workspaceId)
			.eq("id", id);

		if (error) throw new Error(error.message);

		return NextResponse.json({ deleted: true, id });
	} catch (error) {
		return errorResponse(error);
	}
};
