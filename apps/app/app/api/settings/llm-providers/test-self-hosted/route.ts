/**
 * Test connectivity to a self-hosted LLM provider (Ollama or vLLM).
 * Returns available models if the connection succeeds.
 */
import { NextResponse } from "next/server";
import { requireAiProviderConfigAccess } from "@/lib/settings-auth";

export const POST = async (request: Request) => {
	try {
		await requireAiProviderConfigAccess();

		const body = (await request.json()) as {
			provider?: string;
			baseUrl?: string;
			apiKey?: string;
		};

		const { provider, baseUrl, apiKey } = body;

		if (!provider || !baseUrl) {
			return NextResponse.json(
				{ error: "provider_and_base_url_required" },
				{ status: 400 },
			);
		}

		if (!["ollama", "vllm"].includes(provider)) {
			return NextResponse.json(
				{ error: "unsupported_provider" },
				{ status: 400 },
			);
		}

		const models: string[] = [];

		if (provider === "ollama") {
			// Ollama: GET {baseUrl}/api/tags
			const response = await fetch(`${baseUrl}/api/tags`, {
				method: "GET",
				signal: AbortSignal.timeout(8000),
			});

			if (!response.ok) {
				return NextResponse.json(
					{ error: `ollama_connection_failed: HTTP ${response.status}` },
					{ status: 502 },
				);
			}

			const data = (await response.json()) as {
				models?: Array<{ name: string }>;
			};
			if (Array.isArray(data.models)) {
				for (const m of data.models) {
					if (m.name) models.push(m.name);
				}
			}
		} else if (provider === "vllm") {
			// vLLM: GET {baseUrl}/v1/models (OpenAI-compatible endpoint)
			const headers: Record<string, string> = {};
			if (apiKey) {
				headers.Authorization = `Bearer ${apiKey}`;
			}

			const response = await fetch(`${baseUrl}/v1/models`, {
				method: "GET",
				headers,
				signal: AbortSignal.timeout(8000),
			});

			if (!response.ok) {
				return NextResponse.json(
					{ error: `vllm_connection_failed: HTTP ${response.status}` },
					{ status: 502 },
				);
			}

			const data = (await response.json()) as {
				data?: Array<{ id: string }>;
			};
			if (Array.isArray(data.data)) {
				for (const m of data.data) {
					if (m.id) models.push(m.id);
				}
			}
		}

		return NextResponse.json({ models, connected: true });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		// Connection timeout or network error
		return NextResponse.json(
			{
				error:
					error instanceof Error ? error.message : "connection_test_failed",
			},
			{ status: 502 },
		);
	}
};
