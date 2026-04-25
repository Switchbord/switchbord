// ---------------------------------------------------------------------------
// Meta Graph API – Template CRUD helpers (BORD-290, BORD-334)
// ---------------------------------------------------------------------------
//
// Thin wrappers around the Meta Graph API for creating, deleting, and listing
// WhatsApp message templates inside a WABA (WhatsApp Business Account).
//
// These functions use native fetch and throw descriptive errors on failure
// so callers can decide how to handle partial or degraded states.
//
// BORD-334: extractMetaError now surfaces the full structured Meta error
// payload (error_user_title, error_user_msg, error_data, error_subcode,
// fbtrace_id) so the UI and persistence layer can show real reasons instead
// of "(#100) Invalid parameter".
// ---------------------------------------------------------------------------

const META_GRAPH_BASE = "https://graph.facebook.com";
export const META_API_VERSION_DEFAULT = "v25.0";

/**
 * Resolve the Graph API version from env, falling back to v25.0.
 * Mirrors `resolveProviderApiVersion` in ./index without creating a
 * circular import at module-evaluation time.
 */
const resolveApiVersion = (): string => {
	const env = (
		globalThis as unknown as {
			process?: { env?: Record<string, string | undefined> };
		}
	).process?.env;
	const candidates = [
		env?.WHATSAPP_META_API_VERSION,
		env?.WHATSAPP_PROVIDER_API_VERSION,
	];
	for (const candidate of candidates) {
		const normalized = candidate?.trim();
		if (normalized && normalized.length > 0) return normalized;
	}
	return META_API_VERSION_DEFAULT;
};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface MetaTemplate {
	readonly id: string;
	readonly name: string;
	readonly status: string;
	readonly category: string;
	readonly language: string;
	readonly components: readonly unknown[];
}

export interface MetaTemplateCreateInput {
	readonly name: string;
	readonly language: string;
	readonly category: string;
	readonly components: unknown[];
	readonly parameter_format?: "named" | "positional";
}

export interface MetaTemplateCreateResult {
	readonly id: string;
	readonly status: string;
}

export interface MetaTemplateDeleteResult {
	readonly success: boolean;
}

// ---------------------------------------------------------------------------
// Structured Meta API error
// ---------------------------------------------------------------------------

type MetaErrorPayload = {
	message?: string;
	type?: string;
	code?: number;
	error_subcode?: number;
	error_user_title?: string;
	error_user_msg?: string;
	error_data?: {
		messaging_product?: string;
		details?: string;
		blame_field_specs?: unknown[];
	};
	fbtrace_id?: string;
};

export interface MetaTemplateError {
	readonly httpStatus: number;
	readonly code?: number;
	readonly subcode?: number;
	readonly title?: string;
	readonly message?: string;
	readonly userMessage?: string;
	readonly details?: string;
	readonly fbtraceId?: string;
	readonly raw?: MetaErrorPayload;
	/** Human-readable one-liner for UI display. */
	readonly summary: string;
}

/**
 * Error subclass that carries the structured Meta payload on `.meta`.
 * Callers can `catch (err)` and read `(err as MetaApiError).meta` to
 * persist the full rejection details.
 */
export class MetaApiError extends Error {
	readonly meta: MetaTemplateError;
	constructor(meta: MetaTemplateError) {
		super(meta.summary);
		this.name = "MetaApiError";
		this.meta = meta;
	}
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const metaUrl = (path: string) =>
	`${META_GRAPH_BASE}/${resolveApiVersion()}/${path}`;

const extractMetaError = async (res: Response): Promise<MetaTemplateError> => {
	let payload: MetaErrorPayload | null = null;
	try {
		const json = (await res.json()) as { error?: MetaErrorPayload };
		payload = json?.error ?? null;
	} catch {
		// fall through
	}
	if (!payload) {
		const text = await res.text().catch(() => "");
		return {
			httpStatus: res.status,
			summary: `Meta API error (HTTP ${res.status}): ${text || "unknown error"}`,
		};
	}
	const title = payload.error_user_title;
	const userMsg = payload.error_user_msg;
	const details = payload.error_data?.details;
	const parts: string[] = [];
	parts.push(`HTTP ${res.status}`);
	if (payload.code) parts.push(`code ${payload.code}`);
	if (payload.error_subcode) parts.push(`subcode ${payload.error_subcode}`);
	const meta = parts.join(" / ");
	const headline = title ?? payload.message ?? "Meta API error";
	const body = userMsg ?? details ?? payload.message ?? "no details";
	const summary = `Meta API error (${meta}): ${headline} — ${body}${
		payload.fbtrace_id ? ` (trace ${payload.fbtrace_id})` : ""
	}`;
	return {
		httpStatus: res.status,
		code: payload.code,
		subcode: payload.error_subcode,
		title,
		message: payload.message,
		userMessage: userMsg,
		details,
		fbtraceId: payload.fbtrace_id,
		raw: payload,
		summary,
	};
};

const throwMetaError = async (res: Response): Promise<never> => {
	const metaErr = await extractMetaError(res);
	throw new MetaApiError(metaErr);
};

// ---------------------------------------------------------------------------
// createMetaTemplate
// ---------------------------------------------------------------------------

/**
 * Creates a new message template in Meta's WhatsApp Business Account.
 *
 * POST https://graph.facebook.com/v25.0/{waba_id}/message_templates
 *
 * Returns the { id, status } of the newly-created template.
 * Throws a MetaApiError carrying the full structured Meta error on non-2xx
 * responses — inspect `err.meta` for code/subcode/user_msg/details.
 */
export async function createMetaTemplate(
	accessToken: string,
	wabaId: string,
	template: MetaTemplateCreateInput,
): Promise<MetaTemplateCreateResult> {
	const url = metaUrl(`${wabaId}/message_templates`);

	const res = await fetch(url, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${accessToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			name: template.name,
			language: template.language,
			category: template.category.toUpperCase(),
			components: template.components,
			...(template.parameter_format
				? { parameter_format: template.parameter_format }
				: {}),
		}),
	});

	if (!res.ok) {
		await throwMetaError(res);
	}

	const body = (await res.json()) as {
		id?: string;
		status?: string;
	};

	if (!body.id) {
		throw new Error(
			`createMetaTemplate: Meta returned ok but no template id. Response: ${JSON.stringify(body)}`,
		);
	}

	return {
		id: body.id,
		status: body.status ?? "PENDING",
	};
}

// ---------------------------------------------------------------------------
// deleteMetaTemplate
// ---------------------------------------------------------------------------

/**
 * Deletes a message template from a WhatsApp Business Account by name.
 *
 * DELETE https://graph.facebook.com/v25.0/{waba_id}/message_templates?name={name}
 *
 * Note: Meta deletes ALL language variants that share the given name.
 * Throws a MetaApiError carrying the full structured Meta error on non-2xx.
 */
export async function deleteMetaTemplate(
	accessToken: string,
	wabaId: string,
	name: string,
): Promise<MetaTemplateDeleteResult> {
	const params = new URLSearchParams({ name });
	const url = `${metaUrl(`${wabaId}/message_templates`)}?${params.toString()}`;

	const res = await fetch(url, {
		method: "DELETE",
		headers: {
			Authorization: `Bearer ${accessToken}`,
			"Content-Type": "application/json",
		},
	});

	if (!res.ok) {
		await throwMetaError(res);
	}

	return { success: true };
}

// ---------------------------------------------------------------------------
// listMetaTemplates
// ---------------------------------------------------------------------------

/**
 * Fetches all message templates for a WABA from Meta, following pagination.
 *
 * GET https://graph.facebook.com/v25.0/{waba_id}/message_templates
 *       ?fields=id,name,status,category,language,components
 *
 * Throws a MetaApiError on non-2xx responses.
 */
export async function listMetaTemplates(
	accessToken: string,
	wabaId: string,
): Promise<MetaTemplate[]> {
	const templates: MetaTemplate[] = [];

	let url: string | null =
		`${metaUrl(`${wabaId}/message_templates`)}?fields=id,name,status,category,language,components&limit=100`;

	while (url) {
		const res: Response = await fetch(url, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${accessToken}`,
				"Content-Type": "application/json",
			},
		});

		if (!res.ok) {
			await throwMetaError(res);
		}

		const body = (await res.json()) as {
			data?: MetaTemplate[];
			paging?: {
				cursors?: { after?: string };
				next?: string;
			};
		};

		if (Array.isArray(body.data)) {
			for (const t of body.data) {
				templates.push(t);
			}
		}

		// Follow cursor-based pagination
		url = body.paging?.next ?? null;
	}

	return templates;
}
