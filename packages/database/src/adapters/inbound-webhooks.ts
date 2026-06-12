import {
	createHash,
	createHmac,
	randomBytes,
	timingSafeEqual,
} from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import { nowIso } from "./shared";
import { compileTransactionalTemplateComponents } from "./transactional-template-sends";
import {
	runWebhookWorkflowDryRunInSupabase,
	type WorkflowRunExecutionSummary,
} from "./workflows";

export type InboundWebhookActionType = "transactional_template_send";
export type InboundWebhookRunStatus =
	| "received"
	| "verified"
	| "queued"
	| "completed"
	| "failed"
	| "dry_run"
	| "skipped_duplicate";

export type InboundWebhookMapping = Record<string, string>;

export interface InboundWebhookConfigRow {
	id: string;
	workspace_id: string;
	name: string;
	slug: string;
	secret_hash: string;
	secret_prefix: string;
	is_enabled: boolean;
	action_type: string;
	channel_id: string | null;
	template_name: string | null;
	template_locale: string | null;
	mapping: Json;
	allowed_template_names: string[] | null;
	dry_run: boolean;
	created_by: string | null;
	created_at: string;
	updated_at: string;
	last_triggered_at: string | null;
	workflow_id: string | null;
}

export interface InboundWebhookRunRow {
	id: string;
	workspace_id: string;
	config_id: string;
	status: InboundWebhookRunStatus;
	signature_valid: boolean;
	idempotency_key: string | null;
	request_headers: Json;
	payload: Json;
	mapped_request: Json;
	error_code: string | null;
	error_message: string | null;
	created_at: string;
	processed_at: string | null;
}

export interface InboundWebhookConfig {
	readonly id: string;
	readonly workspaceId: string;
	readonly name: string;
	readonly slug: string;
	readonly secretPrefix: string;
	readonly isEnabled: boolean;
	readonly actionType: InboundWebhookActionType;
	readonly channelId?: string;
	readonly templateName?: string;
	readonly templateLocale?: string;
	readonly mapping: InboundWebhookMapping;
	readonly allowedTemplateNames: readonly string[];
	readonly dryRun: boolean;
	readonly createdBy?: string;
	readonly createdAt: string;
	readonly updatedAt: string;
	readonly lastTriggeredAt?: string;
	readonly workflowId?: string;
}

export interface InboundWebhookConfigCreateResult {
	readonly config: InboundWebhookConfig;
	readonly secret: string;
}

export interface InboundWebhookRun {
	readonly id: string;
	readonly workspaceId: string;
	readonly configId: string;
	readonly status: InboundWebhookRunStatus;
	readonly signatureValid: boolean;
	readonly idempotencyKey?: string;
	readonly requestHeaders: Json;
	readonly payload: Json;
	readonly mappedRequest: Json;
	readonly errorCode?: string;
	readonly errorMessage?: string;
	readonly createdAt: string;
	readonly processedAt?: string;
}

export interface InboundWebhookExecutionResult {
	readonly run: InboundWebhookRun;
	readonly config: InboundWebhookConfig;
	readonly status: InboundWebhookRunStatus;
	readonly workflowRun?: WorkflowRunExecutionSummary;
}

export const INBOUND_WEBHOOK_SIGNATURE_TOLERANCE_SECONDS = 5 * 60;
export const INBOUND_WEBHOOK_SIGNATURE_VERSION = "v1";
const DEFAULT_MAPPING: InboundWebhookMapping = {
	to: "customer.phone",
	templateName: "event.template_name",
	templateLocale: "event.locale",
	parameters: "event.parameters",
	externalId: "event.id",
};
const SENSITIVE_HEADER_RE =
	/(authorization|cookie|secret|signature|token|key)/i;

export const generateInboundWebhookSecret = (): string =>
	`whsec_${randomBytes(32).toString("base64url")}`;

export const hashInboundWebhookSecret = (secret: string): string =>
	createHash("sha256").update(secret).digest("hex");

export type InboundWebhookSignatureFailureReason =
	| "missing_signature"
	| "missing_timestamp"
	| "invalid_timestamp"
	| "expired_timestamp"
	| "invalid_signature";

export type InboundWebhookSignatureVerificationResult =
	| { readonly valid: true }
	| {
			readonly valid: false;
			readonly reason: InboundWebhookSignatureFailureReason;
	  };

const signaturePayload = (timestamp: number, rawBody: string): string =>
	`${timestamp}.${rawBody}`;

const hmacWithSecretHash = (
	secretHash: string,
	rawBody: string,
	timestamp: number,
): string =>
	createHmac("sha256", secretHash)
		.update(signaturePayload(timestamp, rawBody))
		.digest("hex");

export const signInboundWebhookPayload = (
	secret: string,
	rawBody: string,
	timestamp = Math.floor(Date.now() / 1000),
): string =>
	`t=${timestamp},${INBOUND_WEBHOOK_SIGNATURE_VERSION}=${hmacWithSecretHash(
		hashInboundWebhookSecret(secret),
		rawBody,
		timestamp,
	)}`;

const parseSignatureHeader = (
	signatureHeader: string | null | undefined,
): { readonly timestamps: number[]; readonly digests: string[] } | null => {
	if (!signatureHeader) {
		return null;
	}

	const timestamps: number[] = [];
	const digests: string[] = [];
	for (const part of signatureHeader.split(",")) {
		const [rawKey, ...rawValueParts] = part.trim().split("=");
		const value = rawValueParts.join("=").trim();
		if (!rawKey || !value) {
			continue;
		}

		const key = rawKey.trim();
		if (key === "t") {
			const timestamp = Number(value);
			if (Number.isSafeInteger(timestamp) && timestamp > 0) {
				timestamps.push(timestamp);
			}
		} else if (key === INBOUND_WEBHOOK_SIGNATURE_VERSION) {
			digests.push(value);
		}
	}

	return { timestamps, digests };
};

export const verifyInboundWebhookSignatureWithHash = (
	secretHash: string,
	rawBody: string,
	signatureHeader: string | null | undefined,
	options: {
		readonly now?: number;
		readonly toleranceSeconds?: number;
	} = {},
): InboundWebhookSignatureVerificationResult => {
	const parsed = parseSignatureHeader(signatureHeader);
	if (!parsed) {
		return { valid: false, reason: "missing_signature" };
	}
	if (parsed.timestamps.length === 0) {
		return { valid: false, reason: "missing_timestamp" };
	}
	if (parsed.digests.length === 0) {
		return { valid: false, reason: "invalid_signature" };
	}

	const nowSeconds = Math.floor((options.now ?? Date.now()) / 1000);
	const toleranceSeconds =
		options.toleranceSeconds ?? INBOUND_WEBHOOK_SIGNATURE_TOLERANCE_SECONDS;
	const validTimestamps = parsed.timestamps.filter(
		(timestamp) => Math.abs(nowSeconds - timestamp) <= toleranceSeconds,
	);
	if (validTimestamps.length === 0) {
		return { valid: false, reason: "expired_timestamp" };
	}

	const validHexDigestRe = /^[a-f0-9]{64}$/i;
	for (const timestamp of validTimestamps) {
		const expected = Buffer.from(
			hmacWithSecretHash(secretHash, rawBody, timestamp),
			"hex",
		);
		for (const digest of parsed.digests) {
			if (!validHexDigestRe.test(digest)) {
				continue;
			}
			const candidate = Buffer.from(digest, "hex");
			if (
				expected.length === candidate.length &&
				timingSafeEqual(expected, candidate)
			) {
				return { valid: true };
			}
		}
	}

	return { valid: false, reason: "invalid_signature" };
};

export const verifyInboundWebhookSignature = (
	secret: string,
	rawBody: string,
	signatureHeader: string | null | undefined,
	options?: {
		readonly now?: number;
		readonly toleranceSeconds?: number;
	},
): InboundWebhookSignatureVerificationResult =>
	verifyInboundWebhookSignatureWithHash(
		hashInboundWebhookSecret(secret),
		rawBody,
		signatureHeader,
		options,
	);

export const verifyInboundWebhookSecretHash = (
	secret: string,
	secretHash: string,
): boolean => {
	const actual = Buffer.from(hashInboundWebhookSecret(secret), "utf8");
	const expected = Buffer.from(secretHash, "utf8");
	return actual.length === expected.length && timingSafeEqual(actual, expected);
};

const slugify = (value: string): string => {
	const slug = value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48);
	return slug.length >= 3 ? slug : `hook-${randomBytes(3).toString("hex")}`;
};

const normalizeMapping = (mapping: unknown): InboundWebhookMapping => {
	if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) {
		return { ...DEFAULT_MAPPING };
	}

	const entries = Object.entries(mapping as Record<string, unknown>).filter(
		(entry): entry is [string, string] =>
			typeof entry[0] === "string" && typeof entry[1] === "string",
	);
	return entries.length > 0
		? Object.fromEntries(entries)
		: { ...DEFAULT_MAPPING };
};

const asJson = (value: unknown): Json => value as Json;

export const mapInboundWebhookConfigRow = (
	row: InboundWebhookConfigRow,
): InboundWebhookConfig => ({
	id: row.id,
	workspaceId: row.workspace_id,
	name: row.name,
	slug: row.slug,
	secretPrefix: row.secret_prefix,
	isEnabled: row.is_enabled,
	actionType: row.action_type as InboundWebhookActionType,
	channelId: row.channel_id ?? undefined,
	templateName: row.template_name ?? undefined,
	templateLocale: row.template_locale ?? undefined,
	mapping: normalizeMapping(row.mapping),
	allowedTemplateNames: row.allowed_template_names ?? [],
	createdBy: row.created_by ?? undefined,
	createdAt: row.created_at,
	updatedAt: row.updated_at,
	lastTriggeredAt: row.last_triggered_at ?? undefined,
	workflowId: row.workflow_id ?? undefined,
	dryRun: row.dry_run,
});

export const mapInboundWebhookRunRow = (
	row: InboundWebhookRunRow,
): InboundWebhookRun => ({
	id: row.id,
	workspaceId: row.workspace_id,
	configId: row.config_id,
	status: row.status,
	signatureValid: row.signature_valid,
	idempotencyKey: row.idempotency_key ?? undefined,
	requestHeaders: row.request_headers,
	payload: row.payload,
	mappedRequest: row.mapped_request,
	errorCode: row.error_code ?? undefined,
	errorMessage: row.error_message ?? undefined,
	createdAt: row.created_at,
	processedAt: row.processed_at ?? undefined,
});

const inboundWebhookConfigsTable = (admin: SupabaseClient<Database>) => {
	// biome-ignore lint/suspicious/noExplicitAny: generated DB types lag this migration; keep cast local to this adapter.
	return (admin as any).from("inbound_webhook_configs");
};

const inboundWebhookRunsTable = (admin: SupabaseClient<Database>) => {
	// biome-ignore lint/suspicious/noExplicitAny: generated DB types lag this migration; keep cast local to this adapter.
	return (admin as any).from("inbound_webhook_runs");
};

export const createInboundWebhookConfigInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly name: string;
		readonly createdBy: string;
		readonly slug?: string;
		readonly channelId?: string | null;
		readonly templateName?: string | null;
		readonly templateLocale?: string | null;
		readonly mapping?: InboundWebhookMapping;
		readonly allowedTemplateNames?: readonly string[];
		readonly dryRun?: boolean;
		readonly isEnabled?: boolean;
		readonly workflowId?: string | null;
	},
): Promise<InboundWebhookConfigCreateResult> => {
	validateMappingTargets(input.mapping ?? DEFAULT_MAPPING);
	const secret = generateInboundWebhookSecret();
	const slug = `${slugify(input.slug ?? input.name)}-${randomBytes(3).toString("hex")}`;
	const { data, error } = await inboundWebhookConfigsTable(admin)
		.insert({
			workspace_id: input.workspaceId,
			name: input.name,
			slug,
			secret_hash: hashInboundWebhookSecret(secret),
			secret_prefix: secret.slice(0, 12),
			is_enabled: input.isEnabled ?? false,
			action_type: "transactional_template_send",
			channel_id: input.channelId ?? null,
			template_name: input.templateName ?? null,
			template_locale: input.templateLocale ?? null,
			mapping: asJson(input.mapping ?? DEFAULT_MAPPING),
			allowed_template_names: [...(input.allowedTemplateNames ?? [])],
			dry_run: input.dryRun ?? true,
			created_by: input.createdBy,
			workflow_id: input.workflowId ?? null,
		})
		.select()
		.single();

	if (error || !data) {
		throw new Error(
			`Failed to create inbound webhook config: ${(error as Error | null)?.message ?? "unknown"}`,
		);
	}

	return {
		config: mapInboundWebhookConfigRow(data as InboundWebhookConfigRow),
		secret,
	};
};

export const listInboundWebhookConfigsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<InboundWebhookConfig[]> => {
	const { data, error } = await inboundWebhookConfigsTable(admin)
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: false });

	if (error) {
		throw new Error(`Failed to list inbound webhook configs: ${error.message}`);
	}

	return ((data ?? []) as InboundWebhookConfigRow[]).map(
		mapInboundWebhookConfigRow,
	);
};

export const updateInboundWebhookConfigInSupabase = async (
	admin: SupabaseClient<Database>,
	configId: string,
	workspaceId: string,
	patch: {
		readonly name?: string;
		readonly isEnabled?: boolean;
		readonly channelId?: string | null;
		readonly templateName?: string | null;
		readonly templateLocale?: string | null;
		readonly mapping?: InboundWebhookMapping;
		readonly allowedTemplateNames?: readonly string[];
		readonly dryRun?: boolean;
		readonly workflowId?: string | null;
	},
): Promise<InboundWebhookConfig> => {
	const update: Record<string, unknown> = {};
	if (patch.name !== undefined) update.name = patch.name;
	if (patch.isEnabled !== undefined) update.is_enabled = patch.isEnabled;
	if (patch.channelId !== undefined) update.channel_id = patch.channelId;
	if (patch.templateName !== undefined)
		update.template_name = patch.templateName;
	if (patch.templateLocale !== undefined) {
		update.template_locale = patch.templateLocale;
	}
	if (patch.mapping !== undefined) {
		validateMappingTargets(patch.mapping);
		update.mapping = patch.mapping;
	}
	if (patch.allowedTemplateNames !== undefined) {
		update.allowed_template_names = [...patch.allowedTemplateNames];
	}
	if (patch.dryRun !== undefined) update.dry_run = patch.dryRun;
	if (patch.workflowId !== undefined) update.workflow_id = patch.workflowId;

	const { data, error } = await inboundWebhookConfigsTable(admin)
		.update(update)
		.eq("id", configId)
		.eq("workspace_id", workspaceId)
		.select()
		.single();

	if (error || !data) {
		throw new Error(
			`Failed to update inbound webhook config: ${(error as Error | null)?.message ?? "not found"}`,
		);
	}

	return mapInboundWebhookConfigRow(data as InboundWebhookConfigRow);
};

export const deleteInboundWebhookConfigFromSupabase = async (
	admin: SupabaseClient<Database>,
	configId: string,
	workspaceId: string,
): Promise<void> => {
	const { error } = await inboundWebhookConfigsTable(admin)
		.delete()
		.eq("id", configId)
		.eq("workspace_id", workspaceId);

	if (error) {
		throw new Error(
			`Failed to delete inbound webhook config: ${error.message}`,
		);
	}
};

export const getInboundWebhookConfigBySlugFromSupabase = async (
	admin: SupabaseClient<Database>,
	slug: string,
): Promise<InboundWebhookConfigRow | null> => {
	const { data, error } = await inboundWebhookConfigsTable(admin)
		.select("*")
		.eq("slug", slug)
		.maybeSingle();

	if (error) {
		throw new Error(
			`Failed to resolve inbound webhook config: ${error.message}`,
		);
	}

	return (data as InboundWebhookConfigRow | null) ?? null;
};

export const listInboundWebhookRunsFromSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly configId?: string;
		readonly limit?: number;
	},
): Promise<InboundWebhookRun[]> => {
	let query = inboundWebhookRunsTable(admin)
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.order("created_at", { ascending: false })
		.limit(Math.min(Math.max(input.limit ?? 20, 1), 100));

	if (input.configId) {
		query = query.eq("config_id", input.configId);
	}

	const { data, error } = await query;
	if (error) {
		throw new Error(`Failed to list inbound webhook runs: ${error.message}`);
	}

	return ((data ?? []) as InboundWebhookRunRow[]).map(mapInboundWebhookRunRow);
};

const redactHeaders = (headers: Headers): Record<string, string> => {
	const redacted: Record<string, string> = {};
	for (const [key, value] of headers.entries()) {
		redacted[key.toLowerCase()] = SENSITIVE_HEADER_RE.test(key)
			? "[redacted]"
			: value.slice(0, 512);
	}
	return redacted;
};

const summarizePayloadForRunLog = (value: unknown): Json => {
	if (!value || typeof value !== "object") {
		return asJson({ type: typeof value });
	}
	if (Array.isArray(value)) {
		return asJson({ type: "array", itemCount: value.length });
	}
	return asJson({
		type: "object",
		keys: Object.keys(value as Record<string, unknown>).slice(0, 50),
	});
};

const sanitizeMappedRequestForRunLog = (value: Record<string, unknown>): Json =>
	asJson({
		actionType: value.actionType,
		templateName: value.templateName,
		templateLocale: value.templateLocale,
		dryRun: value.dryRun,
		mappedKeys:
			value.mapped &&
			typeof value.mapped === "object" &&
			!Array.isArray(value.mapped)
				? Object.keys(value.mapped as Record<string, unknown>)
				: [],
		...(typeof value.workflowId === "string"
			? { workflowId: value.workflowId }
			: {}),
		...(typeof value.workflowRunId === "string"
			? { workflowRunId: value.workflowRunId }
			: {}),
		...(typeof value.stepCount === "number"
			? { stepCount: value.stepCount }
			: {}),
		...(typeof value.messageId === "string"
			? { messageId: value.messageId }
			: {}),
		...(typeof value.conversationId === "string"
			? { conversationId: value.conversationId }
			: {}),
	});

const PATH_PREFIX = "path:";
const LITERAL_PREFIX = "literal:";
const JSON_PREFIX = "json:";
const UNSAFE_PATH_SEGMENTS = new Set(["__proto__", "prototype", "constructor"]);

const isSafeMappingTarget = (target: string): boolean =>
	target
		.split(".")
		.filter(Boolean)
		.every((segment) => !UNSAFE_PATH_SEGMENTS.has(segment));

const validateMappingTargets = (mapping: InboundWebhookMapping) => {
	for (const target of Object.keys(mapping)) {
		if (!isSafeMappingTarget(target)) {
			throw new Error(
				"Inbound webhook mapping targets may not contain __proto__, prototype, or constructor segments.",
			);
		}
	}
};

const getByDotPath = (input: unknown, path: string): unknown => {
	if (!path) return undefined;
	return path.split(".").reduce<unknown>((current, segment) => {
		if (current === null || current === undefined) return undefined;
		if (Array.isArray(current) && /^\d+$/.test(segment)) {
			return current[Number(segment)];
		}
		if (typeof current === "object") {
			return (current as Record<string, unknown>)[segment];
		}
		return undefined;
	}, input);
};

const resolveMappingValue = (payload: unknown, expression: string): unknown => {
	if (expression.startsWith(PATH_PREFIX)) {
		return getByDotPath(payload, expression.slice(PATH_PREFIX.length).trim());
	}
	if (expression.startsWith(LITERAL_PREFIX)) {
		return expression.slice(LITERAL_PREFIX.length);
	}
	if (expression.startsWith(JSON_PREFIX)) {
		try {
			return JSON.parse(expression.slice(JSON_PREFIX.length));
		} catch {
			return undefined;
		}
	}
	return getByDotPath(payload, expression);
};

const shouldCreateArrayForChild = (segment: string, nextSegment: string) =>
	segment === "url" && /^\d+$/.test(nextSegment);

const setByDotPath = (
	target: Record<string, unknown>,
	path: string,
	value: unknown,
) => {
	const segments = path.split(".").filter(Boolean);
	if (segments.length === 0) return;
	if (segments.some((segment) => UNSAFE_PATH_SEGMENTS.has(segment))) {
		throw new Error("unsafe_mapping_target");
	}
	let current: Record<string, unknown> | unknown[] = target;
	segments.forEach((segment, index) => {
		const isLast = index === segments.length - 1;
		if (isLast) {
			if (Array.isArray(current) && /^\d+$/.test(segment)) {
				current[Number(segment)] = value;
			} else {
				(current as Record<string, unknown>)[segment] = value;
			}
			return;
		}

		const nextSegment = segments[index + 1] ?? "";
		const nextContainer = shouldCreateArrayForChild(segment, nextSegment)
			? []
			: {};
		if (Array.isArray(current) && /^\d+$/.test(segment)) {
			const numericSegment = Number(segment);
			if (!current[numericSegment]) {
				current[numericSegment] = nextContainer;
			}
			current = current[numericSegment] as Record<string, unknown> | unknown[];
			return;
		}

		const record = current as Record<string, unknown>;
		if (!record[segment]) {
			record[segment] = nextContainer;
		}
		current = record[segment] as Record<string, unknown> | unknown[];
	});
};

export const mapInboundWebhookPayload = (
	payload: unknown,
	mapping: InboundWebhookMapping,
): Record<string, unknown> => {
	const mapped: Record<string, unknown> = {};
	for (const [target, expression] of Object.entries(mapping)) {
		const value = resolveMappingValue(payload, expression);
		if (value !== undefined) {
			setByDotPath(mapped, target, value);
		}
	}
	return mapped;
};

const buildMappedTransactionalRequest = (
	config: InboundWebhookConfig,
	payload: unknown,
	idempotencyKey?: string,
): Record<string, unknown> => {
	const mapped = mapInboundWebhookPayload(payload, config.mapping);
	const templateName =
		config.templateName ??
		(typeof mapped.templateName === "string" ? mapped.templateName : undefined);
	const templateLocale =
		config.templateLocale ??
		(typeof mapped.templateLocale === "string"
			? mapped.templateLocale
			: undefined);

	return {
		actionType: "transactional_template_send",
		workspaceId: config.workspaceId,
		channelId: config.channelId,
		templateName,
		templateLocale,
		to: mapped.to,
		parameters: mapped.parameters ?? {},
		externalId: mapped.externalId ?? idempotencyKey,
		idempotencyKey,
		dryRun: config.dryRun,
		mapped,
	};
};

const validateMappedRequest = (
	config: InboundWebhookConfig,
	mappedRequest: Record<string, unknown>,
): { ok: true } | { ok: false; code: string; message: string } => {
	if (mappedRequest.actionType !== "transactional_template_send") {
		return {
			ok: false,
			code: "invalid_action_type",
			message: "Inbound webhooks may only send transactional templates.",
		};
	}

	if (
		typeof mappedRequest.templateName !== "string" ||
		mappedRequest.templateName.trim().length === 0
	) {
		return {
			ok: false,
			code: "missing_template_name",
			message: "Mapping must resolve a transactional template name.",
		};
	}

	if (
		config.allowedTemplateNames.length > 0 &&
		!config.allowedTemplateNames.includes(mappedRequest.templateName)
	) {
		return {
			ok: false,
			code: "template_not_allowed",
			message: "Mapped template is not in the allowed template list.",
		};
	}

	if (
		typeof mappedRequest.to !== "string" ||
		mappedRequest.to.trim().length === 0
	) {
		return {
			ok: false,
			code: "missing_recipient",
			message: "Mapping must resolve a recipient phone number.",
		};
	}

	if (
		mappedRequest.parameters &&
		typeof mappedRequest.parameters === "object" &&
		!Array.isArray(mappedRequest.parameters)
	) {
		try {
			compileTransactionalTemplateComponents(
				mappedRequest.parameters as Parameters<
					typeof compileTransactionalTemplateComponents
				>[0],
			);
		} catch (error) {
			const code =
				error &&
				typeof error === "object" &&
				"code" in error &&
				typeof error.code === "string"
					? error.code
					: "invalid_template_parameters";
			return {
				ok: false,
				code,
				message:
					error instanceof Error
						? error.message
						: "Template parameters are invalid.",
			};
		}
	}

	return { ok: true };
};

const insertRun = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly config: InboundWebhookConfig;
		readonly status: InboundWebhookRunStatus;
		readonly signatureValid: boolean;
		readonly idempotencyKey?: string;
		readonly headers: Headers;
		readonly payload: unknown;
		readonly mappedRequest?: Record<string, unknown>;
		readonly errorCode?: string;
		readonly errorMessage?: string;
		readonly processed?: boolean;
	},
): Promise<InboundWebhookRun> => {
	const { data, error } = await inboundWebhookRunsTable(admin)
		.insert({
			workspace_id: input.config.workspaceId,
			config_id: input.config.id,
			status: input.status,
			signature_valid: input.signatureValid,
			idempotency_key: input.idempotencyKey ?? null,
			request_headers: asJson(redactHeaders(input.headers)),
			payload: summarizePayloadForRunLog(input.payload),
			mapped_request: input.mappedRequest
				? sanitizeMappedRequestForRunLog(input.mappedRequest)
				: asJson({}),
			error_code: input.errorCode ?? null,
			error_message: input.errorMessage ?? null,
			processed_at: input.processed ? nowIso() : null,
		})
		.select()
		.single();

	if (error || !data) {
		const duplicate = (error as Error | null)?.message?.includes("duplicate");
		if (duplicate && input.idempotencyKey && input.signatureValid) {
			const fallback = await inboundWebhookRunsTable(admin)
				.select("*")
				.eq("config_id", input.config.id)
				.eq("idempotency_key", input.idempotencyKey)
				.eq("signature_valid", true)
				.single();
			if (fallback.data) {
				return mapInboundWebhookRunRow({
					...(fallback.data as InboundWebhookRunRow),
					status: "skipped_duplicate",
				});
			}
		}
		throw new Error(
			`Failed to record inbound webhook run: ${(error as Error | null)?.message ?? "unknown"}`,
		);
	}

	return mapInboundWebhookRunRow(data as InboundWebhookRunRow);
};

const updateRun = async (
	admin: SupabaseClient<Database>,
	runId: string,
	workspaceId: string,
	patch: {
		readonly status: InboundWebhookRunStatus;
		readonly mappedRequest?: Record<string, unknown>;
		readonly errorCode?: string;
		readonly errorMessage?: string;
		readonly processed?: boolean;
	},
): Promise<InboundWebhookRun> => {
	const { data, error } = await inboundWebhookRunsTable(admin)
		.update({
			status: patch.status,
			mapped_request: patch.mappedRequest
				? sanitizeMappedRequestForRunLog(patch.mappedRequest)
				: asJson({}),
			error_code: patch.errorCode ?? null,
			error_message: patch.errorMessage ?? null,
			processed_at: patch.processed ? nowIso() : null,
		})
		.eq("id", runId)
		.eq("workspace_id", workspaceId)
		.select()
		.single();

	if (error || !data) {
		throw new Error(
			`Failed to update inbound webhook run: ${(error as Error | null)?.message ?? "unknown"}`,
		);
	}

	return mapInboundWebhookRunRow(data as InboundWebhookRunRow);
};

export const processInboundWebhookInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly slug: string;
		readonly rawBody: string;
		readonly headers: Headers;
		readonly idempotencyKey?: string;
	},
): Promise<InboundWebhookExecutionResult | null> => {
	const row = await getInboundWebhookConfigBySlugFromSupabase(
		admin,
		input.slug,
	);
	if (!row) {
		return null;
	}

	const config = mapInboundWebhookConfigRow(row);
	if (!config.isEnabled) {
		return null;
	}

	const signatureVerification = verifyInboundWebhookSignatureWithHash(
		row.secret_hash,
		input.rawBody,
		input.headers.get("x-switchbord-signature"),
	);
	const signatureValid = signatureVerification.valid;

	let payload: unknown = {};
	try {
		payload = input.rawBody ? JSON.parse(input.rawBody) : {};
	} catch {
		payload = { _invalidJson: true };
	}

	if (!signatureValid) {
		const run = await insertRun(admin, {
			config,
			status: "failed",
			signatureValid: false,
			idempotencyKey: input.idempotencyKey,
			headers: input.headers,
			payload,
			errorCode: signatureVerification.reason,
			errorMessage:
				signatureVerification.reason === "expired_timestamp"
					? "Webhook signature timestamp is outside the replay window."
					: signatureVerification.reason === "missing_timestamp"
						? "Webhook signature timestamp is required."
						: "Webhook signature verification failed.",
			processed: true,
		});
		return { run, config, status: "failed" };
	}

	let run = await insertRun(admin, {
		config,
		status: "verified",
		signatureValid: true,
		idempotencyKey: input.idempotencyKey,
		headers: input.headers,
		payload,
	});

	if (run.status === "skipped_duplicate") {
		return { run, config, status: "skipped_duplicate" };
	}

	if (config.workflowId) {
		let workflowRun: WorkflowRunExecutionSummary;
		try {
			workflowRun = await runWebhookWorkflowDryRunInSupabase(admin, {
				workflowId: config.workflowId,
				workspaceId: config.workspaceId,
				webhookConfigId: config.id,
				inboundRunId: run.id,
				payload,
				idempotencyKey: input.idempotencyKey,
			});
		} catch {
			run = await updateRun(admin, run.id, config.workspaceId, {
				status: "failed",
				mappedRequest: {
					actionType: "workflow_dry_run",
					workflowId: config.workflowId,
					dryRun: true,
				},
				errorCode: "workflow_dry_run_failed",
				errorMessage: "Workflow dry-run failed.",
				processed: true,
			});
			return { run, config, status: "failed" };
		}

		const mappedRequest = {
			actionType: "workflow_dry_run",
			workspaceId: config.workspaceId,
			workflowId: config.workflowId,
			workflowRunId: workflowRun.id,
			stepCount: workflowRun.stepCount,
			dryRun: true,
		};
		run = await updateRun(admin, run.id, config.workspaceId, {
			status: workflowRun.status === "failed" ? "failed" : "dry_run",
			mappedRequest,
			errorCode:
				workflowRun.status === "failed" ? "workflow_dry_run_failed" : undefined,
			errorMessage:
				workflowRun.status === "failed"
					? "Workflow dry-run failed."
					: undefined,
			processed: true,
		});
		await inboundWebhookConfigsTable(admin)
			.update({ last_triggered_at: nowIso() })
			.eq("id", config.id)
			.eq("workspace_id", config.workspaceId);
		return {
			run,
			config,
			status: run.status,
			workflowRun,
		};
	}

	const mappedRequest = buildMappedTransactionalRequest(
		config,
		payload,
		input.idempotencyKey,
	);
	const validation = validateMappedRequest(config, mappedRequest);
	if (!validation.ok) {
		run = await updateRun(admin, run.id, config.workspaceId, {
			status: "failed",
			mappedRequest,
			errorCode: validation.code,
			errorMessage: validation.message,
			processed: true,
		});
		return { run, config, status: "failed" };
	}

	if (config.dryRun) {
		run = await updateRun(admin, run.id, config.workspaceId, {
			status: "dry_run",
			mappedRequest,
			processed: true,
		});
		await inboundWebhookConfigsTable(admin)
			.update({ last_triggered_at: nowIso() })
			.eq("id", config.id);
		return { run, config, status: "dry_run" };
	}

	try {
		const { sendTransactionalTemplateInSupabase } = await import(
			"./transactional-template-sends"
		);
		const sent = await sendTransactionalTemplateInSupabase(admin, {
			workspaceId: config.workspaceId,
			channelId: config.channelId,
			templateName: String(mappedRequest.templateName),
			templateLocale:
				typeof mappedRequest.templateLocale === "string"
					? mappedRequest.templateLocale
					: undefined,
			recipient: {
				phoneE164: String(mappedRequest.to),
				externalId:
					typeof mappedRequest.externalId === "string"
						? mappedRequest.externalId
						: undefined,
			},
			variables:
				typeof mappedRequest.parameters === "object" &&
				mappedRequest.parameters !== null
					? (mappedRequest.parameters as Record<string, unknown>)
					: undefined,
			idempotencyKey: input.idempotencyKey,
			metadata: {
				source: "inbound_webhook",
				configId: config.id,
				runId: run.id,
			},
			source: "inbound_webhook",
		});
		mappedRequest.messageId = sent.messageId;
		mappedRequest.conversationId = sent.conversationId;
	} catch {
		run = await updateRun(admin, run.id, config.workspaceId, {
			status: "failed",
			mappedRequest,
			errorCode: "transactional_send_failed",
			errorMessage: "Transactional template send failed.",
			processed: true,
		});
		return { run, config, status: "failed" };
	}

	run = await updateRun(admin, run.id, config.workspaceId, {
		status: "queued",
		mappedRequest,
		processed: true,
	});
	await inboundWebhookConfigsTable(admin)
		.update({ last_triggered_at: nowIso() })
		.eq("id", config.id);
	return { run, config, status: "queued" };
};
