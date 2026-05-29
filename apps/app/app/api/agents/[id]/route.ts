import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
	isResponseAgentRecord,
	normalizeResponseAgentSettings,
} from "@/lib/response-agent-activation";
import { requireSettingsAccess } from "@/lib/settings-auth";

const updateAgentSchema = z.object({
	name: z.string().min(1).max(200).optional(),
	description: z.string().max(1000).nullable().optional(),
	system_prompt: z.string().min(1).max(50000).optional(),
	model: z.string().min(1).max(100).optional(),
	temperature: z.number().min(0).max(2).optional(),
	max_tokens: z.number().int().min(1).max(128000).optional(),
	is_active: z.boolean().optional(),
	implementer_enabled: z.boolean().optional(),
	metadata: z.record(z.string(), z.unknown()).optional(),
	enabled_tools: z.array(z.string()).optional(),
	mcp_servers: z
		.array(
			z.object({
				id: z.string(),
				name: z.string(),
				url: z.string(),
				headers: z.record(z.string(), z.string()).optional(),
				enabled: z.boolean(),
			}),
		)
		.optional(),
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
	captureException(error);
	return NextResponse.json(
		{
			error: "agent_request_failed",
			detail: error instanceof Error ? error.message : "unknown",
		},
		{ status: 500 },
	);
};

const SELECT_FIELDS =
	"id, name, description, system_prompt, model, temperature, max_tokens, is_active, implementer_enabled, enabled_tools, mcp_servers, metadata, created_at, updated_at";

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
		const updatePayload: Record<string, unknown> = {};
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
		if (payload.implementer_enabled !== undefined)
			updatePayload.implementer_enabled = payload.implementer_enabled;
		if (payload.metadata !== undefined) {
			const existing = await admin
				.from("ai_agents")
				.select("metadata")
				.eq("workspace_id", workspaceId)
				.eq("id", id)
				.maybeSingle();
			if (existing.error) throw new Error(existing.error.message);
			if (!existing.data) throw new Error("agent_not_found");
			const currentMetadata = isResponseAgentRecord(existing.data.metadata)
				? existing.data.metadata
				: {};
			const nextMetadata = { ...payload.metadata };
			if ("responseAgent" in nextMetadata) {
				nextMetadata.responseAgent = normalizeResponseAgentSettings(
					nextMetadata.responseAgent,
				);
			}
			updatePayload.metadata = {
				...currentMetadata,
				...nextMetadata,
			};
		}
		if (payload.enabled_tools !== undefined)
			updatePayload.enabled_tools = payload.enabled_tools;
		if (payload.mcp_servers !== undefined)
			updatePayload.mcp_servers = payload.mcp_servers;

		if (Object.keys(updatePayload).length === 0) {
			// No fields to update — just return the current agent
			const { data, error } = await admin
				.from("ai_agents")
				.select(SELECT_FIELDS)
				.eq("workspace_id", workspaceId)
				.eq("id", id)
				.maybeSingle();

			if (error) throw new Error(error.message);
			if (!data) throw new Error("agent_not_found");

			return NextResponse.json({ agent: data });
		}

		const { data, error } = await admin
			.from("ai_agents")
			// biome-ignore lint/suspicious/noExplicitAny: column not yet in generated types
			.update(updatePayload as any)
			.eq("workspace_id", workspaceId)
			.eq("id", id)
			.select(SELECT_FIELDS)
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
