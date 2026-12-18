/**
 * OpenRouter model catalog (public GET /api/v1/models), cached in memory, so
 * the classifier can tell which models must reason and which can switch it
 * off. A failed refresh keeps the last good copy.
 */
import type { ModelReasoningInfo } from "./classifier";

const CATALOG_URL = "https://openrouter.ai/api/v1/models";
const DEFAULT_TTL_MS = 60 * 60_000;
const RETRY_AFTER_FAILURE_MS = 5 * 60_000;

type CatalogModel = {
	readonly id?: string;
	readonly reasoning?: ModelReasoningInfo | null;
};

export interface ModelCatalog {
	/** `null` when the model is not in the catalog or the catalog is unavailable. */
	readonly reasoningFor: (
		modelId: string,
	) => Promise<ModelReasoningInfo | null>;
}

export const createModelCatalog = (
	deps: {
		readonly fetchImpl?: typeof fetch;
		readonly ttlMs?: number;
		readonly now?: () => number;
	} = {},
): ModelCatalog => {
	const fetchImpl = deps.fetchImpl ?? fetch;
	const ttlMs = deps.ttlMs ?? DEFAULT_TTL_MS;
	const now = deps.now ?? Date.now;
	let models: Map<string, ModelReasoningInfo | null> | null = null;
	let refreshAfter = 0;
	let inFlight: Promise<void> | null = null;

	const refresh = async () => {
		try {
			const response = await fetchImpl(CATALOG_URL, {
				signal: AbortSignal.timeout(15_000),
			});
			if (!response.ok) throw new Error(`catalog ${response.status}`);
			const payload = (await response.json()) as { data?: CatalogModel[] };
			const next = new Map<string, ModelReasoningInfo | null>();
			for (const model of payload.data ?? []) {
				if (typeof model.id === "string") {
					next.set(model.id, model.reasoning ?? null);
				}
			}
			models = next;
			refreshAfter = now() + ttlMs;
		} catch {
			refreshAfter = now() + RETRY_AFTER_FAILURE_MS;
		}
	};

	return {
		reasoningFor: async (modelId) => {
			if (now() >= refreshAfter) {
				inFlight ??= refresh().finally(() => {
					inFlight = null;
				});
				await inFlight;
			}
			return models?.get(modelId) ?? null;
		},
	};
};
