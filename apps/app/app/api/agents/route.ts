import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeResponseAgentSettings } from "@/lib/response-agent-activation";
import { requireSettingsAccess } from "@/lib/settings-auth";

const createAgentSchema = z.object({
	name: z.string().min(1).max(200),
	description: z.string().max(1000).optional(),
	system_prompt: z.string().min(1).max(50000),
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

/**
 * GET /api/agents
 * List all agents for the current workspace.
 */
export const GET = async () => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const admin = createAdminClient();

		const { data, error } = await admin
			.from("ai_agents")
			.select(
				"id, name, description, system_prompt, model, temperature, max_tokens, is_active, implementer_enabled, enabled_tools, mcp_servers, metadata, created_at, updated_at",
			)
			.eq("workspace_id", workspaceId)
			.order("created_at", { ascending: true });

		if (error) {
			throw new Error(error.message);
		}

		return NextResponse.json({ agents: data });
	} catch (error) {
		return errorResponse(error);
	}
};

/**
 * POST /api/agents
 * Create a new agent in the current workspace.
 * workspaceId is resolved from the authenticated session — never from the request body.
 */
export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const raw = await request.json().catch(() => ({}));
		const payload = createAgentSchema.parse(raw);
		const admin = createAdminClient();

		const metadata = { ...(payload.metadata ?? {}) };
		if ("responseAgent" in metadata) {
			metadata.responseAgent = normalizeResponseAgentSettings(
				metadata.responseAgent,
			);
		}

		const insertPayload: Record<string, unknown> = {
			workspace_id: workspaceId,
			name: payload.name,
			description: payload.description ?? null,
			system_prompt: payload.system_prompt,
			model: payload.model ?? "gpt-4o",
			temperature: payload.temperature ?? 0.7,
			max_tokens: payload.max_tokens ?? 4096,
			is_active: payload.is_active ?? true,
			implementer_enabled: payload.implementer_enabled ?? false,
			enabled_tools: payload.enabled_tools ?? [],
			mcp_servers: payload.mcp_servers ?? [],
			metadata,
		};

		const { data, error } = await admin
			.from("ai_agents")
			// biome-ignore lint/suspicious/noExplicitAny: column not yet in generated types
			.insert(insertPayload as any)
			.select(
				"id, name, description, system_prompt, model, temperature, max_tokens, is_active, implementer_enabled, enabled_tools, mcp_servers, metadata, created_at, updated_at",
			)
			.single();

		if (error) {
			throw new Error(error.message);
		}

		return NextResponse.json({ agent: data }, { status: 201 });
	} catch (error) {
		return errorResponse(error);
	}
};
