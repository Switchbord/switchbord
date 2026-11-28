import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * Meta webhook helpers for the ingress Lambda and the worker ingest consumer
 * (ADR Q §3.1). Pure: node:crypto only.
 *
 * extractUnambiguousPhoneNumberId, extractTemplateLifecycleWabaId and
 * extractAccountLevelWabaId keep the exact semantics of the helpers in
 * apps/api/lib/meta-webhook.ts (145-264 at bcc47de7, #1667). That file is not
 * changed (it retires at R2); meta.test.ts runs both on the same fixtures and
 * asserts equal results, and a drift guard there fails when the api's source
 * text of a helper changes.
 */

const SIGNATURE_PREFIX = "sha256=";
const WELL_FORMED_SIGNATURE = /^sha256=[0-9a-f]{64}$/;

/** Lowercase hex SHA-256; strings are hashed as UTF-8 (as the api does). */
export const sha256Hex = (input: Uint8Array | string): string =>
	createHash("sha256").update(input).digest("hex");

/** Meta's exact `X-Hub-Signature-256` shape: `sha256=<64 lowercase hex>`. */
export const isWellFormedMetaSignature = (header: unknown): header is string =>
	typeof header === "string" && WELL_FORMED_SIGNATURE.test(header);

/**
 * HMAC-SHA256 of the exact body bytes with the app secret, compared with
 * timingSafeEqual over two 32-byte digests. Malformed input (header shape,
 * empty secret, non-byte body) is `false`, never an exception: every check
 * runs inside the `try`, so even a Proxy whose traps throw is `false`. The
 * header shape is public, so rejecting it early leaks nothing.
 */
export const verifyMetaSignature = (
	body: Uint8Array,
	header: string,
	secret: string,
): boolean => {
	try {
		if (
			!(body instanceof Uint8Array) ||
			!isWellFormedMetaSignature(header) ||
			typeof secret !== "string" ||
			secret.length === 0
		) {
			return false;
		}
		const expected = createHmac("sha256", secret).update(body).digest();
		const provided = Buffer.from(header.slice(SIGNATURE_PREFIX.length), "hex");
		return (
			provided.length === expected.length && timingSafeEqual(provided, expected)
		);
	} catch {
		return false;
	}
};

type MetaWebhookChange = {
	readonly field?: unknown;
	readonly value?: {
		readonly metadata?: { readonly phone_number_id?: string };
		readonly waba_info?: { readonly waba_id?: unknown };
	};
};

type MetaWebhookEntry = {
	readonly id?: unknown;
	readonly changes?: readonly MetaWebhookChange[];
};

const extractWebhookEntries = (
	payload: unknown,
): readonly MetaWebhookEntry[] => {
	const entries = (payload as { readonly entry?: unknown })?.entry;
	return Array.isArray(entries) ? (entries as MetaWebhookEntry[]) : [];
};

const uniqueStrings = (values: readonly (string | undefined)[]) =>
	Array.from(
		new Set(values.filter((value): value is string => Boolean(value))),
	);

/**
 * BORD-575: the single phone_number_id of the delivery, only when it is
 * unambiguous (Meta can batch entries/changes for several numbers).
 * As in the api, any truthy value passes through unchanged: callers that need
 * a string must check `typeof` (the ingest message requires string | null).
 */
export const extractUnambiguousPhoneNumberId = (
	payload: unknown,
): string | undefined => {
	try {
		const ids = uniqueStrings(
			extractWebhookEntries(payload).flatMap((entry) =>
				(entry.changes ?? []).map(
					(change) => change.value?.metadata?.phone_number_id,
				),
			),
		);
		return ids.length === 1 ? ids[0] : undefined;
	} catch {
		return undefined;
	}
};

const TEMPLATE_LIFECYCLE_FIELDS = new Set([
	"message_template_status_update",
	"message_template_quality_update",
	"message_template_components_update",
	"template_category_update",
	"template_correct_category_detection",
]);

/** WABA id (entry.id) of the first entry carrying a template lifecycle change. */
export const extractTemplateLifecycleWabaId = (
	payload: unknown,
): string | undefined => {
	try {
		for (const entry of extractWebhookEntries(payload)) {
			const changes = Array.isArray(entry.changes) ? entry.changes : [];
			const hasTemplateLifecycleChange = changes.some((change) => {
				if (!change || typeof change !== "object" || Array.isArray(change)) {
					return false;
				}
				return TEMPLATE_LIFECYCLE_FIELDS.has(
					String((change as { field?: unknown }).field ?? ""),
				);
			});
			const wabaId = typeof entry.id === "string" ? entry.id : undefined;
			if (hasTemplateLifecycleChange && wabaId) {
				return wabaId;
			}
		}
	} catch {
		return undefined;
	}
	return undefined;
};

// Account-level fields (#1667) carry neither metadata.phone_number_id nor a
// template lifecycle change. Meta puts their WABA id in entry.id, and in
// value.waba_info.waba_id where present: on account_update
// MM_LITE_TERMS_SIGNED, entry.id is a business portfolio id, so waba_info wins.
// Only one numeric WABA across the whole delivery routes; callers apply it
// only when the delivery has no phone number id (a messages batch keeps
// routing by its phone).
export const ACCOUNT_LEVEL_FIELDS = new Set([
	"account_update",
	"account_alerts",
	"account_review_update",
	"business_capability_update",
	"phone_number_name_update",
	"phone_number_quality_update",
]);

const accountLevelChangeWabaIds = (
	payload: unknown,
): (string | undefined)[] => {
	const ids: (string | undefined)[] = [];
	for (const entry of extractWebhookEntries(payload)) {
		const changes = Array.isArray(entry.changes) ? entry.changes : [];
		for (const change of changes) {
			if (!change || typeof change !== "object" || Array.isArray(change)) {
				continue;
			}
			if (!ACCOUNT_LEVEL_FIELDS.has(String(change.field ?? ""))) continue;
			const fromInfo = change.value?.waba_info?.waba_id;
			const id =
				typeof fromInfo === "string" && fromInfo
					? fromInfo
					: typeof entry.id === "string"
						? entry.id
						: undefined;
			ids.push(id);
		}
	}
	return ids;
};

export const extractAccountLevelWabaId = (
	payload: unknown,
): string | undefined => {
	try {
		const ids = accountLevelChangeWabaIds(payload);
		if (ids.length === 0 || ids.some((id) => !id || !/^\d+$/.test(id))) {
			return undefined;
		}
		const unique = uniqueStrings(ids);
		return unique.length === 1 ? unique[0] : undefined;
	} catch {
		return undefined;
	}
};

/**
 * The WABA id an account-level change names in `value.waba_info.waba_id`
 * (the `fromInfo` pick of accountLevelChangeWabaIds), or undefined when the
 * change routes by its entry.id instead. The worker ingest's tenant check
 * (D-7) uses it so a business portfolio entry.id is never looked up as a WABA.
 */
export const accountLevelInfoWabaId = (change: unknown): string | undefined => {
	try {
		if (!change || typeof change !== "object" || Array.isArray(change)) {
			return undefined;
		}
		const { field, value } = change as MetaWebhookChange;
		if (!ACCOUNT_LEVEL_FIELDS.has(String(field ?? ""))) return undefined;
		const fromInfo = value?.waba_info?.waba_id;
		return typeof fromInfo === "string" && fromInfo ? fromInfo : undefined;
	} catch {
		return undefined;
	}
};
