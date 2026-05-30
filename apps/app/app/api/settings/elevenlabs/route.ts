/**
 * BORD-322: ElevenLabs settings — API key (vault) + agent ID (workspaces column).
 *
 * GET  → returns { configured, maskedKey, agentId }
 * POST → stores API key / agent ID and optionally runs a live "test connection"
 *        against ElevenLabs (/v1/convai/agents/{agent_id}) using the submitted
 *        or already-stored key.
 */
import {
	createAdminClient,
	readWorkspaceSecret,
	updateWorkspaceSecrets,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";

const ELEVENLABS_AGENT_ENDPOINT = (agentId: string) =>
	`https://api.elevenlabs.io/v1/convai/agents/${encodeURIComponent(agentId)}`;

const payloadSchema = z.object({
	apiKey: z.string().trim().min(6).max(4096).optional(),
	agentId: z.string().trim().min(1).max(256).optional(),
	test: z.boolean().optional(),
});

type ConnectionTestResult = {
	readonly ok: boolean;
	readonly status?: number;
	readonly agentName?: string;
	readonly error?: string;
};

async function loadState(workspaceId: string) {
	const admin = createAdminClient();
	const { data } = await (
		admin as unknown as {
			from: (t: string) => {
				select: (cols: string) => {
					eq: (
						col: string,
						val: string,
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

	const agentId = data?.elevenlabs_agent_id ?? null;

	// Masked key lookup — check binding row rather than reading vault plaintext.
	const { data: bindingRows } = await (
		admin as unknown as {
			schema: (s: string) => {
				from: (t: string) => {
					select: (c: string) => {
						eq: (
							c: string,
							v: string,
						) => {
							eq: (
								c: string,
								v: string,
							) => {
								maybeSingle: () => Promise<{
									data: { masked_hint?: string | null } | null;
								}>;
							};
						};
					};
				};
			};
		}
	)
		.schema("app_private")
		.from("workspace_secret_bindings")
		.select("masked_hint")
		.eq("workspace_id", workspaceId)
		.eq("secret_kind", "elevenlabs-api-key")
		.maybeSingle();

	return {
		agentId,
		configured: Boolean(bindingRows?.masked_hint),
		maskedKey: bindingRows?.masked_hint ?? undefined,
	};
}

async function testConnection(params: {
	readonly apiKey: string;
	readonly agentId: string;
}): Promise<ConnectionTestResult> {
	try {
		const res = await fetch(ELEVENLABS_AGENT_ENDPOINT(params.agentId), {
			method: "GET",
			headers: {
				"xi-api-key": params.apiKey,
				Accept: "application/json",
			},
		});
		if (!res.ok) {
			return {
				ok: false,
				status: res.status,
				error: `ElevenLabs returned ${res.status}`,
			};
		}
		const body = (await res.json().catch(() => ({}))) as {
			name?: string;
		};
		return { ok: true, status: res.status, agentName: body.name };
	} catch (error) {
		return {
			ok: false,
			error: error instanceof Error ? error.message : "network_error",
		};
	}
}

export const GET = async () => {
	try {
		const { workspaceId } = await requireAiProviderConfigAccess();
		const state = await loadState(workspaceId);
		return NextResponse.json(state);
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		captureException(error);
		return NextResponse.json(
			{ error: "elevenlabs_settings_fetch_failed" },
			{ status: 500 },
		);
	}
};

export const POST = async (request: Request) => {
	try {
		const { userId, workspaceId } = await requireAiProviderConfigAccess();
		const payload = payloadSchema.parse(await request.json());

		// Persist API key if supplied.
		if (payload.apiKey) {
			await updateWorkspaceSecrets({
				actorUserId: userId,
				workspaceId,
				secrets: [{ kind: "elevenlabs-api-key", value: payload.apiKey }],
			});
		}

		// Persist agent ID if supplied (empty string clears it).
		if (typeof payload.agentId === "string") {
			const admin = createAdminClient();
			await (
				admin as unknown as {
					from: (t: string) => {
						update: (row: Record<string, unknown>) => {
							eq: (c: string, v: string) => Promise<unknown>;
						};
					};
				}
			)
				.from("workspaces")
				.update({ elevenlabs_agent_id: payload.agentId || null })
				.eq("id", workspaceId);
		}

		let test: ConnectionTestResult | undefined;
		if (payload.test) {
			const state = await loadState(workspaceId);
			const agentId = payload.agentId ?? state.agentId ?? "";
			const apiKey =
				payload.apiKey ??
				(await readWorkspaceSecret({
					workspaceId,
					kind: "elevenlabs-api-key",
					allowMissing: true,
				}));
			if (!agentId || !apiKey) {
				test = { ok: false, error: "missing_credentials" };
			} else {
				test = await testConnection({ apiKey, agentId });
			}
		}

		const state = await loadState(workspaceId);
		return NextResponse.json({ success: true, ...state, test });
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
		if (error instanceof Error && error.message === "supabase_db_url_missing") {
			return NextResponse.json(
				{ error: "workspace_secret_store_unavailable" },
				{ status: 503 },
			);
		}
		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "elevenlabs_settings_save_failed",
			},
			{ status: 400 },
		);
	}
};
