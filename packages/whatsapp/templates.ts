// ---------------------------------------------------------------------------
// Meta Graph API – Template CRUD helpers (BORD-290)
// ---------------------------------------------------------------------------
//
// Thin wrappers around the Meta Graph API for creating, deleting, and listing
// WhatsApp message templates inside a WABA (WhatsApp Business Account).
//
// These functions use native fetch and throw descriptive errors on failure
// so callers can decide how to handle partial or degraded states.
// ---------------------------------------------------------------------------

const META_API_VERSION = "v19.0";
const META_GRAPH_BASE = "https://graph.facebook.com";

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
}

export interface MetaTemplateCreateResult {
	readonly id: string;
	readonly status: string;
}

export interface MetaTemplateDeleteResult {
	readonly success: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const metaUrl = (path: string) =>
	`${META_GRAPH_BASE}/${META_API_VERSION}/${path}`;

const extractMetaError = async (res: Response): Promise<string> => {
	try {
		const body = (await res.json()) as {
			error?: { message?: string; type?: string; code?: number };
		};
		const err = body.error;
		if (err?.message) {
			return `Meta API error (${res.status}${err.code ? ` / code ${err.code}` : ""}): ${err.message}`;
		}
	} catch {
		// fall through to text
	}
	try {
		const text = await res.text();
		return `Meta API error (${res.status}): ${text}`;
	} catch {
		return `Meta API error (${res.status}): unknown error`;
	}
};

// ---------------------------------------------------------------------------
// createMetaTemplate
// ---------------------------------------------------------------------------

/**
 * Creates a new message template in Meta's WhatsApp Business Account.
 *
 * POST https://graph.facebook.com/v19.0/{waba_id}/message_templates
 *
 * Returns the { id, status } of the newly-created template.
 * Throws a descriptive Error on non-2xx responses.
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
		}),
	});

	if (!res.ok) {
		throw new Error(await extractMetaError(res));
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
 * DELETE https://graph.facebook.com/v19.0/{waba_id}/message_templates?name={name}
 *
 * Note: Meta deletes ALL language variants that share the given name.
 * Throws a descriptive Error on non-2xx responses.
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
		throw new Error(await extractMetaError(res));
	}

	return { success: true };
}

// ---------------------------------------------------------------------------
// listMetaTemplates
// ---------------------------------------------------------------------------

/**
 * Fetches all message templates for a WABA from Meta, following pagination.
 *
 * GET https://graph.facebook.com/v19.0/{waba_id}/message_templates
 *       ?fields=id,name,status,category,language,components
 *
 * Throws a descriptive Error on non-2xx responses.
 */
export async function listMetaTemplates(
	accessToken: string,
	wabaId: string,
): Promise<MetaTemplate[]> {
	const templates: MetaTemplate[] = [];

	let url: string | null =
		`${metaUrl(`${wabaId}/message_templates`)}?fields=id,name,status,category,language,components&limit=100`;

	while (url) {
		const res = await fetch(url, {
			method: "GET",
			headers: {
				Authorization: `Bearer ${accessToken}`,
				"Content-Type": "application/json",
			},
		});

		if (!res.ok) {
			throw new Error(await extractMetaError(res));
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
