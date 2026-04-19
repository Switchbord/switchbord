import { randomUUID } from "node:crypto";
import type {
	AccountAlert,
	AccountAlertSeverity,
	AccountAlertStatus,
	AuditLogEntry,
	BillingSettings,
	Campaign,
	ChannelSettingsSummary,
	Contact,
	Conversation,
	CredentialSource,
	CredentialStatus,
	CredentialValidationStatus,
	CustomerDataSettings,
	DeveloperEndpoint,
	IntegrationInstall,
	Journey,
	Message,
	OnboardingStatus,
	OperationsSnapshot,
	Operator,
	OperatorAccessState,
	OutboxJob,
	RuntimeStatus,
	SettingsOverview,
	Tag,
	Template,
	WebhookDelivery,
	WorkspaceAccessSettings,
	WorkspaceContext,
	WorkspaceInviteStatus,
	WorkspaceInviteSummary,
	WorkspaceMemberRole,
	WorkspaceMemberSummary,
	WorkspaceSecretKind,
} from "@repo/domain";
import {
	buildMetaSendPayload,
	detectConsentKeyword,
	extractMetaWebhookSignals,
	fetchMetaTemplates,
	type NormalizedWebhookAccountAlert,
	parseMetaSendResponse,
	providerConstraints,
	resolveProviderApiVersion,
	validateSendEligibility,
	validateTemplateSend,
	webhookEnvelopeSchema,
} from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
	keys,
	resolveSupabasePublicKey,
	resolveSupabaseServerKey,
} from "../keys";
import type {
	Database,
	Json,
	RecordWebhookEventInput,
	Row,
	TablesInsert,
	TablesUpdate,
} from "../types";
import {
	listWorkspaceSecretBindings,
	readWorkspaceSecret,
	storeWorkspaceSecret,
	updateWorkspaceSecretValidation,
} from "./vault-store";

const nowIso = () => new Date().toISOString();
const addHours = (timestamp: string, hours: number) =>
	new Date(Date.parse(timestamp) + hours * 60 * 60 * 1000).toISOString();
const CAMPAIGN_DISPATCH_BATCH_SIZE = 200;
const normalizeEmail = (value: string) => value.trim().toLowerCase();
const resolvePublicUrl = (value: string | undefined, fallback: string) => {
	const normalized = value?.trim();
	return normalized && normalized.length > 0 ? normalized : fallback;
};
const _splitEmailList = (value: string | undefined) =>
	(value ?? "")
		.split(/[,\n;]+/)
		.map((candidate) => normalizeEmail(candidate))
		.filter(Boolean);

const summarizePayload = (
	payload: Record<string, unknown> | null | undefined,
): WebhookDelivery["payloadSummary"] => ({
	object:
		typeof payload?.object === "string" ? payload.object : "unknown_payload",
	entryCount: Array.isArray(payload?.entry) ? payload.entry.length : 0,
});

const summarizeJobPayload = (payload: Json | undefined) => {
	if (payload == null) {
		return "No payload";
	}

	if (typeof payload === "string") {
		return payload;
	}

	return JSON.stringify(payload).slice(0, 180);
};

const extractPayloadRecord = (payload: Json): Record<string, unknown> | null =>
	payload && typeof payload === "object" && !Array.isArray(payload)
		? (payload as Record<string, unknown>)
		: null;

const toJson = (value: unknown): Json =>
	JSON.parse(JSON.stringify(value ?? null)) as Json;

const resolveEffectiveProviderApiVersion = (env = keys()) => {
	const resolved = resolveProviderApiVersion(env);
	const legacyVersion = env.WHATSAPP_PROVIDER_API_VERSION?.trim();
	const primaryVersion = env.WHATSAPP_META_API_VERSION?.trim();

	if (legacyVersion && primaryVersion && legacyVersion !== primaryVersion) {
		console.warn(
			`WHATSAPP_PROVIDER_API_VERSION (${legacyVersion}) is deprecated and ignored because WHATSAPP_META_API_VERSION (${primaryVersion}) is set.`,
		);
	}

	return resolved;
};

const formatWorkspaceNameFromSlug = (slug: string) =>
	slug
		.split(/[-_\s]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");

const defaultCustomerDataSettings = (
	workspace: Pick<WorkspaceContext, "slug">,
): CustomerDataSettings => ({
	retentionWindowDays: 365,
	exportCadence: "weekly",
	deletionRequestEmail: `privacy@${workspace.slug}.local`,
	piiAccess: "standard",
	allowCsvExports: true,
});

const defaultBillingSettings = (
	workspace: Pick<WorkspaceContext, "slug" | "name">,
): BillingSettings => ({
	planName: "Internal migration",
	billingEmail: `finance@${workspace.slug}.local`,
	billingInterval: "monthly",
	invoiceReference: workspace.slug.toUpperCase(),
	purchaseOrderNumber: "",
	taxId: "",
});

const defaultDeveloperIntegrations = (): readonly IntegrationInstall[] => [
	{
		id: "meta-whatsapp",
		name: "Meta WhatsApp Cloud",
		category: "provider",
		status: "configured",
		enabled: true,
		endpointUrl: "https://graph.facebook.com",
		notes: "Primary provider for inbound and outbound traffic.",
	},
	{
		id: "twenty-crm",
		name: "Twenty CRM",
		category: "crm",
		status: "configured",
		enabled: true,
		endpointUrl: "",
		notes: "Custom CRM integration for contact and event sync.",
	},
	{
		id: "emarsys",
		name: "Emarsys",
		category: "marketing",
		status: "planned",
		enabled: false,
		endpointUrl: "",
		notes: "Partner marketing and event ingestion connector.",
	},
	{
		id: "zendesk",
		name: "Zendesk",
		category: "support",
		status: "attention",
		enabled: false,
		endpointUrl: "",
		notes: "Support handoff and ticketing connector.",
	},
];

const workspaceSecretDescriptors: ReadonlyArray<{
	readonly fallbackEnvKey:
		| "META_WEBHOOK_VERIFY_TOKEN"
		| "WEBHOOK_SIGNATURE_SECRET"
		| "WHATSAPP_META_ACCESS_TOKEN"
		| "OPENAI_API_KEY"
		| "ANTHROPIC_API_KEY"
		| "OPENROUTER_API_KEY";
	readonly id: WorkspaceSecretKind;
	readonly label: string;
	readonly description: string;
}> = [
	{
		id: "meta-access-token",
		label: "Meta access token",
		description: "Outbound provider dispatch token.",
		fallbackEnvKey: "WHATSAPP_META_ACCESS_TOKEN",
	},
	{
		id: "webhook-signing-secret",
		label: "Webhook signing secret",
		description: "Inbound webhook signature validation secret.",
		fallbackEnvKey: "WEBHOOK_SIGNATURE_SECRET",
	},
	{
		id: "meta-verify-token",
		label: "Meta verify token",
		description: "Webhook verification challenge token.",
		fallbackEnvKey: "META_WEBHOOK_VERIFY_TOKEN",
	},
	{
		id: "openai-api-key",
		label: "OpenAI API key",
		description: "Workspace-scoped API key for OpenAI models.",
		fallbackEnvKey: "OPENAI_API_KEY",
	},
	{
		id: "anthropic-api-key",
		label: "Anthropic API key",
		description: "Workspace-scoped API key for Anthropic models.",
		fallbackEnvKey: "ANTHROPIC_API_KEY",
	},
	{
		id: "openrouter-api-key",
		label: "OpenRouter API key",
		description: "Workspace-scoped API key for OpenRouter models.",
		fallbackEnvKey: "OPENROUTER_API_KEY",
	},
] as const;

const ACCOUNT_ALERT_SEVERITIES = [
	"critical",
	"high",
	"medium",
	"low",
	"info",
] as const;

const ACCOUNT_ALERT_STATUSES = ["open", "acknowledged", "resolved"] as const;

const inferSeverityFromAuditAction = (
	action: string,
	summary: string,
): AccountAlertSeverity => {
	const normalized = `${action} ${summary}`.toLowerCase();
	if (
		normalized.includes("failed") ||
		normalized.includes("dead_letter") ||
		normalized.includes("invalid") ||
		normalized.includes("error")
	) {
		return "critical";
	}
	if (
		normalized.includes("replay") ||
		normalized.includes("blocked") ||
		normalized.includes("revoke")
	) {
		return "high";
	}
	if (
		normalized.includes("warning") ||
		normalized.includes("pending") ||
		normalized.includes("attention")
	) {
		return "medium";
	}
	if (
		normalized.includes("created") ||
		normalized.includes("updated") ||
		normalized.includes("queued")
	) {
		return "low";
	}
	return "info";
};

const inferStatusFromAuditAction = (
	action: string,
	summary: string,
): AccountAlertStatus => {
	const normalized = `${action} ${summary}`.toLowerCase();
	if (
		normalized.includes("resolved") ||
		normalized.includes("completed") ||
		normalized.includes("processed") ||
		normalized.includes("dispatched")
	) {
		return "resolved";
	}
	if (normalized.includes("ack") || normalized.includes("replay")) {
		return "acknowledged";
	}
	return "open";
};

const toAccountAlertSeverity = (
	value: string | undefined,
	fallback: AccountAlertSeverity,
): AccountAlertSeverity => {
	if (
		typeof value === "string" &&
		(ACCOUNT_ALERT_SEVERITIES as readonly string[]).includes(value)
	) {
		return value as AccountAlertSeverity;
	}
	return fallback;
};

const toAccountAlertStatus = (
	value: string | undefined,
	fallback: AccountAlertStatus,
): AccountAlertStatus => {
	if (
		typeof value === "string" &&
		(ACCOUNT_ALERT_STATUSES as readonly string[]).includes(value)
	) {
		return value as AccountAlertStatus;
	}
	return fallback;
};

const mapAuditRowToAccountAlert = (row: Row<"audit_logs">): AccountAlert => {
	const metadata = extractPayloadRecord(row.metadata);
	const summary =
		typeof metadata?.summary === "string"
			? metadata.summary
			: `${row.action} ${row.entity_type}`;
	const inferredSeverity = inferSeverityFromAuditAction(row.action, summary);
	const inferredStatus = inferStatusFromAuditAction(row.action, summary);
	const severity = toAccountAlertSeverity(
		typeof metadata?.severity === "string" ? metadata.severity : undefined,
		inferredSeverity,
	);
	const status = toAccountAlertStatus(
		typeof metadata?.status === "string" ? metadata.status : undefined,
		inferredStatus,
	);
	const type =
		typeof metadata?.type === "string" && metadata.type.length > 0
			? metadata.type
			: row.action;
	const description =
		typeof metadata?.description === "string" && metadata.description.length > 0
			? metadata.description
			: summary;

	return {
		id: `audit-${row.id}`,
		workspaceId: row.workspace_id,
		severity,
		status,
		type,
		description,
		createdAt: row.created_at,
	};
};

const mapWebhookRowToAccountAlert = (
	row: Row<"webhook_events">,
): AccountAlert => {
	const payload = extractPayloadRecord(row.payload);
	const summaryBits = [
		row.topic ?? "webhook.event",
		`status=${row.processing_status}`,
		row.last_error ? `error=${row.last_error}` : undefined,
		`signature=${row.signature_valid ? "valid" : "invalid"}`,
	];
	const description = summaryBits.filter(Boolean).join(" · ");
	const severity: AccountAlertSeverity = row.last_error
		? "critical"
		: row.processing_status === "dead_letter" ||
				row.processing_status === "failed"
			? "high"
			: row.signature_valid
				? "low"
				: "high";
	const status: AccountAlertStatus =
		row.processing_status === "processed"
			? "resolved"
			: row.processing_status === "queued" ||
					row.processing_status === "validated"
				? "acknowledged"
				: "open";
	const type =
		typeof payload?.object === "string" && payload.object.length > 0
			? payload.object
			: (row.topic ?? "webhook");

	return {
		id: `webhook-${row.id}`,
		workspaceId: row.workspace_id as string,
		severity,
		status,
		type,
		description,
		createdAt: row.received_at,
	};
};

const mapOutboxRowToAccountAlert = (row: Row<"outbox_jobs">): AccountAlert => {
	const description = row.last_error
		? `Outbox ${row.job_type} failed: ${row.last_error}`
		: `Outbox ${row.job_type} is ${row.status}`;
	const severity: AccountAlertSeverity = row.last_error
		? "critical"
		: row.status === "failed"
			? "high"
			: row.status === "running" || row.status === "pending"
				? "medium"
				: "low";
	const status: AccountAlertStatus =
		row.status === "completed" || row.status === "cancelled"
			? "resolved"
			: row.status === "running"
				? "acknowledged"
				: "open";

	return {
		id: `outbox-${row.id}`,
		workspaceId: row.workspace_id,
		severity,
		status,
		type: row.job_type,
		description,
		createdAt: row.created_at,
	};
};

const resolveDeveloperEndpoints = (
	workspaceId?: string,
): readonly DeveloperEndpoint[] => {
	const appUrl = resolvePublicUrl(
		process.env.NEXT_PUBLIC_APP_URL,
		"http://localhost:3000",
	);
	const apiUrl = resolvePublicUrl(
		process.env.NEXT_PUBLIC_API_URL,
		"http://localhost:3002",
	);
	const docsUrl = resolvePublicUrl(
		process.env.NEXT_PUBLIC_DOCS_URL,
		"http://localhost:3004",
	);

	// Include workspace ID in the webhook callback URL for multi-tenant routing.
	// This lets the GET handler resolve the correct verify token in O(1).
	const webhookUrl = workspaceId
		? `${apiUrl}/webhooks/meta?w=${workspaceId}`
		: `${apiUrl}/webhooks/meta`;

	return [
		{
			id: "app",
			label: "Operator app",
			kind: "app",
			purpose: "Primary operator surface for inbox, runtime, and settings.",
			url: appUrl,
		},
		{
			id: "api",
			label: "Control plane API",
			kind: "api",
			purpose: "Management and compatibility ingress surface.",
			url: apiUrl,
		},
		{
			id: "meta-webhook",
			label: "Meta webhook",
			kind: "webhook",
			purpose: "Inbound provider verification, status, and message events.",
			url: webhookUrl,
		},
		{
			id: "compat-contact",
			label: "Contact compatibility",
			kind: "api",
			purpose: "Charles-style contact sync ingress for external systems.",
			url: `${apiUrl}/api/v1beta/contact`,
		},
		{
			id: "docs",
			label: "Docs",
			kind: "docs",
			purpose: "Mintlify documentation for platform and operational setup.",
			url: docsUrl,
		},
	];
};

const buildCredentialStatus = (input: {
	readonly configured: boolean;
	readonly description: string;
	readonly id: CredentialStatus["id"];
	readonly label: string;
	readonly managedBy: CredentialStatus["managedBy"];
	readonly source: CredentialSource;
	readonly validationStatus: CredentialValidationStatus;
	readonly maskedValue?: string;
	readonly lastValidatedAt?: string;
	readonly lastErrorCode?: string;
	readonly errorMessage?: string;
	readonly validationDetails?: CredentialStatus["validationDetails"];
}): CredentialStatus => ({
	id: input.id,
	label: input.label,
	description: input.description,
	configured: input.configured,
	source: input.source,
	managedBy: input.managedBy,
	maskedValue: input.maskedValue,
	lastValidatedAt: input.lastValidatedAt,
	validationStatus: input.validationStatus,
	lastErrorCode: input.lastErrorCode,
	errorMessage: input.errorMessage,
	validationDetails: input.validationDetails,
});

const resolvePlatformCredentialStatuses = (): readonly CredentialStatus[] => {
	const env = keys();

	return [
		buildCredentialStatus({
			id: "supabase-publishable",
			label: "Supabase publishable key",
			description: "Browser-safe auth bootstrap key.",
			configured: Boolean(resolveSupabasePublicKey(env)),
			source: "environment",
			managedBy: "platform",
			validationStatus: "valid",
		}),
		buildCredentialStatus({
			id: "supabase-server",
			label: "Supabase server key",
			description: "Privileged server-side access for app and workers.",
			configured: Boolean(resolveSupabaseServerKey(env)),
			source: "environment",
			managedBy: "platform",
			validationStatus: "valid",
		}),
		buildCredentialStatus({
			id: "supabase-db-url",
			label: "Supabase DB URL",
			description:
				"Required for workspace-managed Vault secret writes from setup/settings APIs.",
			configured: Boolean(env.SUPABASE_DB_URL?.trim()),
			source: "environment",
			managedBy: "platform",
			validationStatus: env.SUPABASE_DB_URL?.trim() ? "valid" : "invalid",
			lastErrorCode: env.SUPABASE_DB_URL?.trim()
				? undefined
				: "workspace_secret_store_unavailable",
		}),
	];
};

const resolveWorkspaceCredentialStatuses = async (
	workspaceId: string,
): Promise<readonly CredentialStatus[]> => {
	const bindings = await listWorkspaceSecretBindings(workspaceId);
	const bindingMap = new Map(
		bindings.map((binding) => [binding.kind, binding]),
	);

	return workspaceSecretDescriptors.map((descriptor) => {
		const binding = bindingMap.get(descriptor.id);
		// SECURITY: Env-var fallback is dev-only. In production, every
		// workspace MUST provide its own vault-bound secret — reading a
		// global process env var for per-workspace customer credentials
		// would leak one tenant's token to another. See BORD-152.
		const allowEnvFallback = process.env.NODE_ENV !== "production";
		const fallbackValue = allowEnvFallback
			? process.env[descriptor.fallbackEnvKey]?.trim()
			: undefined;
		const source: CredentialSource = binding
			? "vault"
			: fallbackValue
				? "environment"
				: "missing";

		return buildCredentialStatus({
			id: descriptor.id,
			label: descriptor.label,
			description: descriptor.description,
			configured: Boolean(binding ?? fallbackValue),
			source,
			managedBy: "workspace",
			maskedValue:
				binding?.maskedHint ??
				(source === "environment" ? "Environment-managed (dev)" : undefined),
			lastValidatedAt: binding?.lastValidatedAt,
			validationStatus: binding?.validationStatus ?? "unknown",
			lastErrorCode: binding?.lastErrorCode,
			errorMessage: binding?.errorMessage,
			validationDetails: binding?.validationDetails,
		});
	});
};

const resolveOnboardingStatus = (input: {
	readonly channel: ChannelSettingsSummary;
	readonly credentials: readonly CredentialStatus[];
	readonly workspace: WorkspaceContext;
}): OnboardingStatus => {
	const credentialMap = new Map(
		input.credentials.map((credential) => [credential.id, credential]),
	);
	const checklist = [
		{
			id: "workspace-profile",
			label: "Workspace profile",
			description: "Workspace name, locale, and timezone are set.",
			complete: Boolean(
				input.workspace.name.trim() &&
					input.workspace.locale.trim() &&
					input.workspace.timezone.trim(),
			),
			actionLabel: "Review general settings",
		},
		{
			id: "channel-identity",
			label: "Channel identity",
			description: "A WhatsApp number is attached to this workspace.",
			complete: Boolean(
				input.channel.phoneNumberE164.trim() &&
					input.channel.displayName.trim(),
			),
			actionLabel: "Review general settings",
		},
		{
			id: "meta-access-token",
			label: "Meta access token",
			description:
				"A workspace-managed provider token is stored for outbound sends.",
			complete: Boolean(credentialMap.get("meta-access-token")?.configured),
			actionLabel: "Add token",
		},
		{
			id: "webhook-signing-secret",
			label: "Webhook signing secret",
			description: "Inbound webhook signature validation is configured.",
			complete: Boolean(
				credentialMap.get("webhook-signing-secret")?.configured,
			),
			actionLabel: "Add secret",
		},
		{
			id: "meta-verify-token",
			label: "Meta verify token",
			description: "The Meta challenge response token is configured.",
			complete: Boolean(credentialMap.get("meta-verify-token")?.configured),
			actionLabel: "Add token",
		},
		{
			id: "channel-configured",
			label: "Channel IDs configured",
			description: "Phone Number ID and WABA ID are real Meta values",
			complete: (() => {
				const PLACEHOLDER_IDS = new Set([
					"12345",
					"123456123",
					"default-phone",
					"pnid-live-1",
					"waba-default",
					"waba-1",
					"waba-test-live",
					"0",
					"",
				]);
				return (
					!PLACEHOLDER_IDS.has(input.channel.phoneNumberId ?? "") &&
					!PLACEHOLDER_IDS.has(input.channel.wabaId ?? "")
				);
			})(),
			actionLabel: "Set channel IDs",
		},
	] satisfies OnboardingStatus["checklist"];

	const completedCount = checklist.filter((item) => item.complete).length;
	const totalCount = checklist.length;
	const metaTokenStatus = credentialMap.get("meta-access-token");

	return {
		complete:
			completedCount === totalCount &&
			metaTokenStatus?.validationStatus === "valid",
		completedCount,
		totalCount,
		nextStep:
			completedCount === totalCount &&
			metaTokenStatus?.validationStatus === "valid"
				? "Open the inbox and run a live send validation."
				: "Finish the remaining setup items and get a valid Meta token check before routing production traffic.",
		checklist,
	};
};

const parsePositiveNumber = (value: unknown, fallback: number) =>
	typeof value === "number" && Number.isFinite(value) && value > 0
		? value
		: fallback;

const parseString = (value: unknown, fallback: string) =>
	typeof value === "string" && value.trim().length > 0 ? value : fallback;

const parseBoolean = (value: unknown, fallback: boolean) =>
	typeof value === "boolean" ? value : fallback;

const parseIntegrationCategory = (
	value: unknown,
	fallback: IntegrationInstall["category"],
): IntegrationInstall["category"] => {
	switch (value) {
		case "crm":
		case "provider":
		case "marketing":
		case "support":
			return value;
		default:
			return fallback;
	}
};

const parseIntegrationStatus = (
	value: unknown,
	fallback: IntegrationInstall["status"],
): IntegrationInstall["status"] => {
	switch (value) {
		case "configured":
		case "attention":
		case "planned":
			return value;
		default:
			return fallback;
	}
};

const readSettingsMetadata = async (
	workspace: WorkspaceContext,
	metadata: Json,
): Promise<
	Pick<SettingsOverview, "billing" | "customerData" | "developer">
> => {
	const metadataRecord = extractPayloadRecord(metadata) ?? {};
	const customerDataRecord =
		extractPayloadRecord((metadataRecord.customerData as Json) ?? null) ?? {};
	const billingRecord =
		extractPayloadRecord((metadataRecord.billing as Json) ?? null) ?? {};
	const integrationsArray = Array.isArray(metadataRecord.integrations)
		? metadataRecord.integrations
		: [];
	const defaultCustomerData = defaultCustomerDataSettings(workspace);
	const defaultBilling = defaultBillingSettings(workspace);
	const defaultIntegrations = defaultDeveloperIntegrations();
	const credentials = [
		...resolvePlatformCredentialStatuses(),
		...(await resolveWorkspaceCredentialStatuses(workspace.id)),
	];

	return {
		customerData: {
			retentionWindowDays: parsePositiveNumber(
				customerDataRecord.retentionWindowDays,
				defaultCustomerData.retentionWindowDays,
			),
			exportCadence:
				customerDataRecord.exportCadence === "daily" ||
				customerDataRecord.exportCadence === "monthly"
					? customerDataRecord.exportCadence
					: defaultCustomerData.exportCadence,
			deletionRequestEmail: parseString(
				customerDataRecord.deletionRequestEmail,
				defaultCustomerData.deletionRequestEmail,
			),
			piiAccess:
				customerDataRecord.piiAccess === "restricted"
					? "restricted"
					: defaultCustomerData.piiAccess,
			allowCsvExports: parseBoolean(
				customerDataRecord.allowCsvExports,
				defaultCustomerData.allowCsvExports,
			),
		},
		billing: {
			planName: parseString(billingRecord.planName, defaultBilling.planName),
			billingEmail: parseString(
				billingRecord.billingEmail,
				defaultBilling.billingEmail,
			),
			billingInterval:
				billingRecord.billingInterval === "annual"
					? "annual"
					: defaultBilling.billingInterval,
			invoiceReference: parseString(
				billingRecord.invoiceReference,
				defaultBilling.invoiceReference,
			),
			purchaseOrderNumber:
				typeof billingRecord.purchaseOrderNumber === "string"
					? billingRecord.purchaseOrderNumber
					: defaultBilling.purchaseOrderNumber,
			taxId:
				typeof billingRecord.taxId === "string"
					? billingRecord.taxId
					: defaultBilling.taxId,
		},
		developer: {
			endpoints: resolveDeveloperEndpoints(workspace.id),
			credentials,
			integrations:
				integrationsArray.length > 0
					? integrationsArray.map((candidate, index) => {
							const record = extractPayloadRecord(candidate as Json) ?? {};
							const fallback =
								defaultIntegrations[index] ??
								defaultIntegrations[defaultIntegrations.length - 1];

							return {
								id: parseString(record.id, fallback.id),
								name: parseString(record.name, fallback.name),
								category: parseIntegrationCategory(
									record.category,
									fallback.category,
								),
								status: parseIntegrationStatus(record.status, fallback.status),
								enabled: parseBoolean(record.enabled, fallback.enabled),
								endpointUrl:
									typeof record.endpointUrl === "string"
										? record.endpointUrl
										: fallback.endpointUrl,
								notes:
									typeof record.notes === "string"
										? record.notes
										: fallback.notes,
							};
						})
					: defaultIntegrations,
		},
	};
};

const mergeWorkspaceMetadata = (
	existingMetadata: Json,
	update: Partial<Pick<SettingsOverview, "billing" | "customerData">> & {
		readonly integrations?: readonly IntegrationInstall[];
		readonly activeChannelId?: string;
	},
): Json => {
	const metadataRecord = extractPayloadRecord(existingMetadata) ?? {};

	return toJson({
		...metadataRecord,
		...(update.customerData ? { customerData: update.customerData } : {}),
		...(update.billing ? { billing: update.billing } : {}),
		...(update.integrations ? { integrations: update.integrations } : {}),
		...(update.activeChannelId
			? { activeChannelId: update.activeChannelId }
			: {}),
	});
};

const mapSubscriberStatus = (
	status: Row<"contacts">["subscriber_status"],
): Contact["subscriberStatus"] => {
	switch (status) {
		case "subscribed":
			return "subscribed";
		case "unsubscribed":
			return "unsubscribed";
		case "pending":
			return "pending";
		default:
			return "unsubscribed";
	}
};

const mapTemplateStatus = (
	status: Row<"templates">["status"],
): Template["status"] => {
	switch (status) {
		case "approved":
			return "approved";
		case "rejected":
			return "rejected";
		case "paused":
		case "disabled":
			return "paused";
		default:
			return "pending";
	}
};

const mapJourneyStatus = (
	status: Row<"journeys">["status"],
): Journey["status"] => {
	switch (status) {
		case "active":
			return "active";
		case "paused":
			return "paused";
		default:
			return "draft";
	}
};

const mapCampaignStatus = (
	status: Row<"campaigns">["status"],
): Campaign["status"] => {
	switch (status) {
		case "scheduled":
			return "scheduled";
		case "running":
			return "running";
		case "paused":
			return "paused";
		case "completed":
		case "cancelled":
		case "failed":
		case "archived":
			return "completed";
		default:
			return "draft";
	}
};

const mapMessageDirection = (
	direction: Row<"messages">["direction"],
): Message["direction"] => (direction === "system" ? "internal" : direction);

const mapConversationStatus = (
	row: Row<"conversations">,
): Conversation["status"] => {
	if (row.status === "resolved" || row.status === "archived") {
		return "resolved";
	}

	if (row.service_window_state === "template_only") {
		return "needs_template";
	}

	if (row.status === "waiting") {
		return "pending";
	}

	return "open";
};

const resolveServiceWindowClosesAt = (row: Row<"conversations">): string => {
	if (row.service_window_closes_at) {
		return row.service_window_closes_at;
	}

	return new Date(
		Date.parse(row.last_message_at) + 24 * 60 * 60 * 1000,
	).toISOString();
};

const mapTagRow = (row: Row<"tags">): Tag => ({
	id: row.id,
	label: row.label,
	tone: row.tone,
});

const mapContactRow = (
	row: Row<"contacts">,
	tags: readonly Tag[],
): Contact => ({
	id: row.id,
	externalReferenceId: row.external_reference_id ?? row.phone_e164,
	name: row.name ?? row.phone_e164,
	phoneNumber: row.phone_e164,
	email: row.email ?? undefined,
	locale: row.locale,
	subscriberStatus: mapSubscriberStatus(row.subscriber_status),
	totalOrders: row.total_orders,
	lifetimeValue: row.lifetime_value_cents / 100,
	lastInboundAt: row.last_inbound_at ?? undefined,
	lastOutboundAt: row.last_outbound_at ?? undefined,
	notes: [],
	tags,
});

const mapMessageRow = (row: Row<"messages">): Message => {
	const payload = extractPayloadRecord(row.payload);
	const sendMode =
		row.send_mode === "freeform" ||
		row.send_mode === "template" ||
		row.send_mode === "interactive" ||
		row.send_mode === "media"
			? row.send_mode
			: undefined;

	return {
		id: row.id,
		direction: mapMessageDirection(row.direction),
		deliveryStatus: row.status,
		sendMode,
		authorLabel: row.author_label,
		body: row.body,
		createdAt: row.created_at,
		providerMessageId: row.provider_message_id ?? undefined,
		templateName: row.template_name ?? undefined,
		meta: {
			errorCode: row.error_code ?? undefined,
			interactiveReplyId:
				typeof payload?.interactiveReplyId === "string"
					? payload.interactiveReplyId
					: undefined,
			mediaType:
				typeof payload?.mediaType === "string" ? payload.mediaType : undefined,
		},
	};
};

const mapWebhookRow = (row: Row<"webhook_events">): WebhookDelivery => ({
	id: row.id,
	source: row.source,
	direction: row.direction,
	topic: row.topic ?? undefined,
	deliveryId: row.delivery_id ?? undefined,
	dedupeKey: row.dedupe_key ?? undefined,
	signatureValid: row.signature_valid,
	processingStatus: row.processing_status,
	attemptCount: row.attempt_count,
	lastError: row.last_error ?? undefined,
	receivedAt: row.received_at,
	processedAt: row.processed_at ?? undefined,
	payloadSummary: summarizePayload(extractPayloadRecord(row.payload)),
});

const mapOutboxRow = (row: Row<"outbox_jobs">): OutboxJob => ({
	id: row.id,
	workspaceId: row.workspace_id,
	jobType: row.job_type,
	status: row.status,
	priority: row.priority,
	scheduledAt: row.scheduled_at,
	startedAt: row.started_at ?? undefined,
	finishedAt: row.finished_at ?? undefined,
	attemptCount: row.attempt_count,
	maxAttempts: row.max_attempts,
	dedupeKey: row.dedupe_key ?? undefined,
	lastError: row.last_error ?? undefined,
	payloadSummary: summarizeJobPayload(row.payload),
});

const mapAuditRow = (row: Row<"audit_logs">): AuditLogEntry => {
	const metadata = extractPayloadRecord(row.metadata);
	const summary =
		typeof metadata?.summary === "string"
			? metadata.summary
			: `${row.action} ${row.entity_type}`;

	return {
		id: String(row.id),
		actorType:
			row.actor_type === "operator" ||
			row.actor_type === "integration" ||
			row.actor_type === "system"
				? row.actor_type
				: "system",
		action: row.action,
		entityType: row.entity_type,
		entityId: row.entity_id ?? undefined,
		createdAt: row.created_at,
		summary,
	};
};

const expectData = <T>(
	data: T | null,
	error: { message: string } | null,
	context: string,
): T => {
	if (error) {
		throw new Error(`${context}: ${error.message}`);
	}

	if (data == null) {
		throw new Error(`${context}: missing data`);
	}

	return data;
};

const countRows = async (
	admin: SupabaseClient<Database>,
	table:
		| "campaigns"
		| "contacts"
		| "outbox_jobs"
		| "webhook_events"
		| "audit_logs"
		| "templates"
		| "conversations",
	// biome-ignore lint/suspicious/noExplicitAny: generic query builder callback across multiple table types
	builder: (query: any) => any,
) => {
	const query = builder(
		admin.from(table).select("*", {
			count: "exact",
			head: true,
		}),
	);
	const { count, error } = await query;

	if (error) {
		throw new Error(`count ${table}: ${error.message}`);
	}

	return count ?? 0;
};

/**
 * MULTI-TENANT SAFE workspace resolver.
 * Resolves the workspace from the authenticated caller's user ID.
 * Never reads from environment variables.
 * Replaces readSingleWorkspace() for all request-scoped operations.
 * See BORD-152.
 */
export async function resolveCallerWorkspaceFromSupabase(
	admin: SupabaseClient<Database>,
	userId: string,
): Promise<{ id: string; slug: string; name: string }> {
	const { data, error } = await admin
		.from("workspace_members")
		.select("workspace_id, workspaces!inner(id, slug, name)")
		.eq("user_id", userId)
		.limit(1)
		.maybeSingle();

	if (error) throw new Error(`Workspace resolution failed: ${error.message}`);
	if (!data) throw new Error("no_workspace_access");

	const ws = data.workspaces as unknown as {
		id: string;
		slug: string;
		name: string;
	};
	return { id: ws.id, slug: ws.slug, name: ws.name };
}

const _readWorkspaceMembership = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly userId: string;
	},
) => {
	const existingMember = await admin
		.from("workspace_members")
		.select("role, created_at")
		.eq("workspace_id", input.workspaceId)
		.eq("user_id", input.userId)
		.maybeSingle();

	if (existingMember.error) {
		throw existingMember.error;
	}

	return existingMember.data;
};

const resolveUserEmailById = async (
	admin: SupabaseClient<Database>,
	userId: string,
): Promise<string> => {
	const response = await admin.auth.admin.getUserById(userId);

	if (response.error) {
		return userId;
	}

	return response.data.user.email ?? userId;
};

const upsertWorkspaceMembership = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly userId: string;
		readonly role: WorkspaceMemberRole;
	},
) => {
	const memberCountResult = await admin
		.from("workspace_members")
		.select("user_id", {
			count: "exact",
			head: true,
		})
		.eq("workspace_id", input.workspaceId);

	if (memberCountResult.error) {
		throw memberCountResult.error;
	}

	const upsert = await admin.from("workspace_members").upsert(
		{
			workspace_id: input.workspaceId,
			user_id: input.userId,
			role: input.role as Database["public"]["Enums"]["member_role"],
		},
		{
			onConflict: "workspace_id,user_id",
			ignoreDuplicates: true,
		},
	);

	if (upsert.error) {
		throw upsert.error;
	}

	return {
		isFirstMember: (memberCountResult.count ?? 0) === 0,
		role: input.role,
	};
};

const listWorkspaceMembersInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<readonly WorkspaceMemberSummary[]> => {
	const result = await admin
		.from("workspace_members")
		.select("user_id, role, created_at")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: true });

	const rows = expectData(result.data, result.error, "list workspace members");
	const members = await Promise.all(
		rows.map(async (row) => ({
			userId: row.user_id,
			email: await resolveUserEmailById(admin, row.user_id),
			role: row.role as WorkspaceMemberRole,
			joinedAt: row.created_at,
		})),
	);

	return members;
};

const ensureWorkspaceRoleCanMutateMembers = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly actorUserId: string;
	},
): Promise<void> => {
	const actorMembershipResult = await admin
		.from("workspace_members")
		.select("role")
		.eq("workspace_id", input.workspaceId)
		.eq("user_id", input.actorUserId)
		.maybeSingle();
	if (actorMembershipResult.error) {
		throw new Error(
			`load actor workspace membership: ${actorMembershipResult.error.message}`,
		);
	}
	if (!actorMembershipResult.data) {
		throw new Error("forbidden");
	}
	const actorRole = actorMembershipResult.data.role;
	if (actorRole !== "owner" && actorRole !== "admin") {
		throw new Error("forbidden");
	}
};

const loadWorkspaceMemberRole = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly userId: string;
		readonly actionLabel: string;
	},
): Promise<WorkspaceMemberRole> => {
	const membershipResult = await admin
		.from("workspace_members")
		.select("role")
		.eq("workspace_id", input.workspaceId)
		.eq("user_id", input.userId)
		.maybeSingle();
	if (membershipResult.error) {
		throw new Error(
			`load workspace member for ${input.actionLabel}: ${membershipResult.error.message}`,
		);
	}
	if (!membershipResult.data) {
		throw new Error("workspace_member_not_found");
	}
	return membershipResult.data.role as WorkspaceMemberRole;
};

const ensureOwnerDemotionSafe = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly targetRole: WorkspaceMemberRole;
	},
): Promise<void> => {
	if (input.targetRole !== "owner") {
		return;
	}
	const ownerCountResult = await admin
		.from("workspace_members")
		.select("user_id", { count: "exact", head: true })
		.eq("workspace_id", input.workspaceId)
		.eq("role", "owner");
	if (ownerCountResult.error) {
		throw new Error(
			`count workspace owners: ${ownerCountResult.error.message}`,
		);
	}
	if ((ownerCountResult.count ?? 0) <= 1) {
		throw new Error("workspace_owner_last_member");
	}
};

const _countWorkspaceMembersInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
) => {
	const result = await admin
		.from("workspace_members")
		.select("user_id", {
			count: "exact",
			head: true,
		})
		.eq("workspace_id", workspaceId);

	if (result.error) {
		throw result.error;
	}

	return result.count ?? 0;
};

const mapWorkspaceInviteRow = (
	row: Row<"workspace_invites">,
): WorkspaceInviteSummary => ({
	id: row.id,
	email: row.email,
	role: row.role as WorkspaceMemberRole,
	status: row.status as WorkspaceInviteStatus,
	createdAt: row.created_at,
	expiresAt: row.expires_at ?? undefined,
});

const listWorkspaceInvitesInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<readonly WorkspaceInviteSummary[]> => {
	const result = await admin
		.from("workspace_invites")
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: false });

	const rows = expectData(result.data, result.error, "list workspace invites");
	return rows.map(mapWorkspaceInviteRow);
};

export const getWorkspaceAccessSettingsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<WorkspaceAccessSettings> => {
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", workspaceId)
			.single()
	).data!;
	const [members, invites] = await Promise.all([
		listWorkspaceMembersInSupabase(admin, workspace.id),
		listWorkspaceInvitesInSupabase(admin, workspace.id),
	]);

	return {
		provisioningMode: "invite_only",
		members,
		invites,
	};
};

export const createWorkspaceInviteInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly actorUserId: string;
		readonly email: string;
		readonly role: Exclude<WorkspaceMemberRole, "owner">;
		readonly expiresInDays?: number;
	},
	workspaceId: string,
): Promise<WorkspaceAccessSettings> => {
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", workspaceId)
			.single()
	).data!;
	const email = normalizeEmail(input.email);
	const existingMembers = await listWorkspaceMembersInSupabase(
		admin,
		workspace.id,
	);

	if (
		existingMembers.some((member) => normalizeEmail(member.email) === email)
	) {
		throw new Error("workspace_member_already_exists");
	}

	const expiresAt =
		typeof input.expiresInDays === "number" && input.expiresInDays > 0
			? addHours(nowIso(), input.expiresInDays * 24)
			: addHours(nowIso(), 24 * 14);
	const existing = await admin
		.from("workspace_invites")
		.select("id")
		.eq("workspace_id", workspace.id)
		.eq("email", email)
		.eq("status", "pending")
		.maybeSingle();

	if (existing.error) {
		throw new Error(`load workspace invite: ${existing.error.message}`);
	}

	if (existing.data) {
		const update = await admin
			.from("workspace_invites")
			.update({
				role: input.role as Database["public"]["Enums"]["member_role"],
				invited_by_user_id: input.actorUserId,
				expires_at: expiresAt,
				updated_at: nowIso(),
			})
			.eq("id", existing.data.id);

		if (update.error) {
			throw new Error(`update workspace invite: ${update.error.message}`);
		}
	} else {
		const insert = await admin.from("workspace_invites").insert({
			workspace_id: workspace.id,
			email,
			role: input.role as Database["public"]["Enums"]["member_role"],
			status: "pending",
			invited_by_user_id: input.actorUserId,
			expires_at: expiresAt,
			accepted_by_user_id: null,
			accepted_at: null,
			revoked_at: null,
		});

		if (insert.error) {
			throw new Error(`create workspace invite: ${insert.error.message}`);
		}
	}

	await insertAuditLog(admin, {
		workspaceId: workspace.id,
		actorType: "operator",
		action: "workspace.invite.created",
		entityType: "workspace_invite",
		summary: `Created ${input.role} invite for ${email}.`,
	});

	return getWorkspaceAccessSettingsFromSupabase(admin, workspace.id);
};

export const revokeWorkspaceInviteInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly actorUserId: string;
		readonly inviteId: string;
	},
	workspaceId: string,
): Promise<WorkspaceAccessSettings> => {
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", workspaceId)
			.single()
	).data!;
	const revoke = await admin
		.from("workspace_invites")
		.update({
			status: "revoked",
			revoked_at: nowIso(),
			updated_at: nowIso(),
		})
		.eq("workspace_id", workspace.id)
		.eq("id", input.inviteId)
		.eq("status", "pending");

	if (revoke.error) {
		throw new Error(`revoke workspace invite: ${revoke.error.message}`);
	}

	await insertAuditLog(admin, {
		workspaceId: workspace.id,
		actorType: "operator",
		action: "workspace.invite.revoked",
		entityType: "workspace_invite",
		entityId: input.inviteId,
		summary: `Revoked workspace invite ${input.inviteId}.`,
	});

	return getWorkspaceAccessSettingsFromSupabase(admin, workspace.id);
};

/**
 * Remove an active workspace member and immediately invalidate all of their
 * Supabase auth sessions globally.
 *
 * Security rationale: HIPAA §164.312(a)(2)(i) – Unique user identification.
 * Revoking sessions on removal ensures a de-provisioned user cannot continue
 * to access the workspace with a cached token.  The admin client holds the
 * service-role key which is the only credential that can call signOut for
 * another user.
 */
export const removeWorkspaceMemberFromSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly actorUserId: string;
		readonly targetUserId: string;
	},
	workspaceId: string,
): Promise<WorkspaceAccessSettings> => {
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", workspaceId)
			.single()
	).data!;

	// Prevent self-removal via this path (the caller should handle that UX).
	if (input.actorUserId === input.targetUserId) {
		throw new Error("cannot_remove_self");
	}

	await ensureWorkspaceRoleCanMutateMembers(admin, {
		workspaceId: workspace.id,
		actorUserId: input.actorUserId,
	});

	const targetRole = await loadWorkspaceMemberRole(admin, {
		workspaceId: workspace.id,
		userId: input.targetUserId,
		actionLabel: "removal",
	});
	await ensureOwnerDemotionSafe(admin, {
		workspaceId: workspace.id,
		targetRole,
	});

	// Delete the workspace_members row.
	const del = await admin
		.from("workspace_members")
		.delete()
		.eq("workspace_id", workspace.id)
		.eq("user_id", input.targetUserId);

	if (del.error) {
		throw new Error(`remove workspace member: ${del.error.message}`);
	}

	// Invalidate all active sessions for the removed user so they are signed
	// out immediately on the next request, regardless of token expiry.
	const { error: signOutError } = await admin.auth.admin.signOut(
		input.targetUserId,
		"global",
	);
	if (signOutError) {
		// Log but do not throw — the membership row is already gone; the
		// session will expire on its own within the configured timebox.
		console.warn(
			`[removeWorkspaceMember] Failed to invalidate sessions for user ${input.targetUserId}: ${signOutError.message}`,
		);
	}

	await insertAuditLog(admin, {
		workspaceId: workspace.id,
		actorType: "operator",
		action: "workspace.member.removed",
		entityType: "workspace_member",
		entityId: input.targetUserId,
		summary: `Removed workspace member ${input.targetUserId}.`,
	});

	return getWorkspaceAccessSettingsFromSupabase(admin, workspace.id);
};

export const updateWorkspaceMemberRoleInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly actorUserId: string;
		readonly targetUserId: string;
		readonly role: Exclude<WorkspaceMemberRole, "owner">;
	},
	workspaceId: string,
): Promise<WorkspaceAccessSettings> => {
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", workspaceId)
			.single()
	).data!;

	if (input.actorUserId === input.targetUserId) {
		throw new Error("cannot_update_self");
	}

	await ensureWorkspaceRoleCanMutateMembers(admin, {
		workspaceId: workspace.id,
		actorUserId: input.actorUserId,
	});

	const targetRole = await loadWorkspaceMemberRole(admin, {
		workspaceId: workspace.id,
		userId: input.targetUserId,
		actionLabel: "role update",
	});
	await ensureOwnerDemotionSafe(admin, {
		workspaceId: workspace.id,
		targetRole,
	});

	const updateResult = await admin
		.from("workspace_members")
		.update({
			role: input.role as Database["public"]["Enums"]["member_role"],
		})
		.eq("workspace_id", workspace.id)
		.eq("user_id", input.targetUserId)
		.neq("role", input.role as Database["public"]["Enums"]["member_role"]);
	if (updateResult.error) {
		throw new Error(
			`update workspace member role: ${updateResult.error.message}`,
		);
	}

	await insertAuditLog(admin, {
		workspaceId: workspace.id,
		actorType: "operator",
		action: "workspace.member.role.updated",
		entityType: "workspace_member",
		entityId: input.targetUserId,
		summary: `Updated workspace member ${input.targetUserId} role to ${input.role}.`,
	});

	return getWorkspaceAccessSettingsFromSupabase(admin, workspace.id);
};

const acceptMatchingInviteInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly userId: string;
		readonly email: string;
	},
): Promise<WorkspaceMemberRole | null> => {
	const inviteResult = await admin
		.from("workspace_invites")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("email", normalizeEmail(input.email))
		.eq("status", "pending")
		.order("created_at", { ascending: false })
		.limit(1)
		.maybeSingle();

	if (inviteResult.error) {
		throw inviteResult.error;
	}

	const invite = inviteResult.data;

	if (!invite) {
		return null;
	}

	if (invite.expires_at && Date.parse(invite.expires_at) < Date.now()) {
		const expireResult = await admin
			.from("workspace_invites")
			.update({
				status: "expired",
				updated_at: nowIso(),
			})
			.eq("id", invite.id);

		if (expireResult.error) {
			throw expireResult.error;
		}

		return null;
	}

	const acceptResult = await admin.rpc("accept_workspace_invite", {
		target_invite_id: invite.id,
		target_user_id: input.userId,
	});

	if (acceptResult.error) {
		throw acceptResult.error;
	}

	const acceptedRole =
		typeof acceptResult.data === "string"
			? (acceptResult.data as WorkspaceMemberRole)
			: null;

	if (!acceptedRole) {
		return null;
	}

	await insertAuditLog(admin, {
		workspaceId: input.workspaceId,
		actorType: "operator",
		action: "workspace.invite.accepted",
		entityType: "workspace_invite",
		entityId: invite.id,
		summary: `Accepted workspace invite for ${invite.email}.`,
	});

	return acceptedRole;
};

export const getUserWorkspacesFromSupabase = async (
	admin: SupabaseClient<Database>,
	userId: string,
): Promise<
	Array<{ workspace: WorkspaceContext; role: WorkspaceMemberRole }>
> => {
	const result = await admin
		.from("workspace_members")
		.select("role, created_at, workspaces(id, slug, name, locale, timezone)")
		.eq("user_id", userId)
		.order("created_at", { ascending: true });

	if (result.error) throw result.error;

	return (result.data ?? []).map((row) => ({
		workspace: row.workspaces as unknown as WorkspaceContext,
		role: row.role as WorkspaceMemberRole,
	}));
};

export const createWorkspaceInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly name: string;
		readonly slug: string;
		readonly timezone?: string;
		readonly ownerUserId: string;
	},
): Promise<WorkspaceContext> => {
	// 1. Insert workspace
	const wsResult = await admin
		.from("workspaces")
		.insert({
			name: input.name,
			slug: input.slug,
			timezone: input.timezone ?? "UTC",
		})
		.select("id, slug, name, locale, timezone")
		.single();

	if (wsResult.error) throw wsResult.error;
	const workspace = wsResult.data;

	// 2. Create owner membership
	await upsertWorkspaceMembership(admin, {
		workspaceId: workspace.id,
		userId: input.ownerUserId,
		role: "owner",
	});

	// 3. Audit log
	await insertAuditLog(admin, {
		workspaceId: workspace.id,
		actorType: "operator",
		action: "workspace.created",
		entityType: "workspace",
		entityId: workspace.id,
		summary: `Workspace "${input.name}" created by owner.`,
	});

	return {
		id: workspace.id,
		slug: workspace.slug,
		name: workspace.name,
		locale: workspace.locale,
		timezone: workspace.timezone,
	};
};

export const resolveOperatorAccessInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly userId: string;
		readonly email?: string | null;
		readonly emailConfirmed?: boolean;
		readonly preferredWorkspaceId?: string | null;
	},
): Promise<OperatorAccessState> => {
	// 1. Check existing workspace memberships
	const memberships = await getUserWorkspacesFromSupabase(admin, input.userId);

	if (memberships.length > 0) {
		const preferredMembership = input.preferredWorkspaceId
			? memberships.find(
					(membership) =>
						membership.workspace.id === input.preferredWorkspaceId,
				)
			: undefined;
		const selected = preferredMembership ?? memberships[0];
		return {
			status: "active",
			workspace: selected.workspace,
			role: selected.role,
			nextStep: "Continue to workspace setup and operational validation.",
		};
	}

	// 2. Check for pending invite by email (across all workspaces)
	const normalizedEmail = input.email ? normalizeEmail(input.email) : null;

	if (!input.emailConfirmed) {
		return {
			status: "pending_access",
			nextStep:
				"Confirm the account email before workspace provisioning can accept an invite.",
		};
	}

	if (normalizedEmail) {
		const pendingInvite = await admin
			.from("workspace_invites")
			.select(
				"id, workspace_id, role, workspaces(id, slug, name, locale, timezone)",
			)
			.eq("email", normalizedEmail)
			.eq("status", "pending")
			.order("created_at", { ascending: true })
			.limit(1)
			.maybeSingle();

		if (pendingInvite.error) throw pendingInvite.error;

		if (pendingInvite.data) {
			const invite = pendingInvite.data;
			const invitedRole = await acceptMatchingInviteInSupabase(admin, {
				workspaceId: invite.workspace_id,
				userId: input.userId,
				email: normalizedEmail,
			});

			if (invitedRole) {
				const inviteWorkspace =
					invite.workspaces as unknown as WorkspaceContext;
				return {
					status: "active",
					workspace: inviteWorkspace,
					role: invitedRole,
					nextStep: "Your workspace invite has been accepted.",
				};
			}
		}
	}

	// 3. No memberships and no matching invite → user needs to create a workspace
	return {
		status: "no_workspace",
		nextStep: "Create a workspace to get started.",
	};
};

const readPrimaryChannel = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	workspaceMetadata?: Json,
): Promise<ChannelSettingsSummary> => {
	const metadataRecord =
		workspaceMetadata && typeof workspaceMetadata === "object"
			? extractPayloadRecord(workspaceMetadata)
			: null;
	const activeChannelId =
		typeof metadataRecord?.activeChannelId === "string"
			? metadataRecord.activeChannelId
			: null;

	const mapChannel = (channel: {
		readonly id: string;
		readonly provider: string;
		readonly channel_type: string;
		readonly display_name: string | null;
		readonly phone_number_id: string;
		readonly waba_id: string;
		readonly phone_number_e164: string;
		readonly quality_rating: string | null;
		readonly throughput_tier: string | null;
		readonly is_active: boolean;
	}): ChannelSettingsSummary => ({
		id: channel.id,
		provider: channel.provider as "meta_whatsapp_cloud",
		channelType: channel.channel_type === "test" ? "test" : "production",
		displayName: channel.display_name ?? "Unnamed channel",
		phoneNumberId: channel.phone_number_id,
		wabaId: channel.waba_id,
		phoneNumberE164: channel.phone_number_e164,
		qualityRating: channel.quality_rating ?? undefined,
		throughputTier: channel.throughput_tier ?? undefined,
		isActive: channel.is_active,
	});

	if (activeChannelId) {
		const activeResult = await admin
			.from("channels")
			.select(
				"id, provider, channel_type, display_name, phone_number_id, waba_id, phone_number_e164, quality_rating, throughput_tier, is_active",
			)
			.eq("id", activeChannelId)
			.eq("workspace_id", workspaceId)
			.maybeSingle();

		if (activeResult.error) {
			throw new Error(`read active channel: ${activeResult.error.message}`);
		}

		if (activeResult.data) {
			return mapChannel(activeResult.data);
		}
	}

	const latestResult = await admin
		.from("channels")
		.select(
			"id, provider, channel_type, display_name, phone_number_id, waba_id, phone_number_e164, quality_rating, throughput_tier, is_active",
		)
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: false })
		.limit(1)
		.maybeSingle();

	if (latestResult.error) {
		throw new Error(`read latest channel: ${latestResult.error.message}`);
	}

	if (latestResult.data) {
		return mapChannel(latestResult.data);
	}

	const channelId = await ensureDefaultChannel(admin, workspaceId);
	const defaultResult = await admin
		.from("channels")
		.select(
			"id, provider, channel_type, display_name, phone_number_id, waba_id, phone_number_e164, quality_rating, throughput_tier, is_active",
		)
		.eq("id", channelId)
		.eq("workspace_id", workspaceId)
		.single();

	return mapChannel(
		expectData(defaultResult.data, defaultResult.error, "read default channel"),
	);
};

export const getWorkspaceContextFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<WorkspaceContext> => {
	const workspace = await admin
		.from("workspaces")
		.select("id, slug, name, locale, timezone, metadata")
		.eq("id", workspaceId)
		.single()
		.then((r) => {
			if (r.error) throw new Error(`read workspace by id: ${r.error.message}`);
			return r.data!;
		});

	return {
		id: workspace.id,
		slug: workspace.slug,
		name: workspace.name,
		locale: workspace.locale,
		timezone: workspace.timezone,
	};
};

export const getSettingsOverviewFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<SettingsOverview> => {
	// SECURITY (BORD-152): workspaceId is REQUIRED. Never call this without a
	// caller-resolved workspace id (via resolveCallerWorkspaceFromSupabase).
	// The previous behavior fell back to readSingleWorkspace() which picked
	// the first workspace in the DB — a cross-tenant leak vector.
	if (!workspaceId) {
		throw new Error(
			"getSettingsOverviewFromSupabase requires a workspaceId (see BORD-152)",
		);
	}
	const workspace = await admin
		.from("workspaces")
		.select("id, slug, name, locale, timezone, metadata")
		.eq("id", workspaceId)
		.single()
		.then((r) => {
			if (r.error) throw new Error(`read workspace by id: ${r.error.message}`);
			return r.data!;
		});
	const workspaceContext: WorkspaceContext = {
		id: workspace.id,
		slug: workspace.slug,
		name: workspace.name,
		locale: workspace.locale,
		timezone: workspace.timezone,
	};
	const [channel, metadata, access] = await Promise.all([
		readPrimaryChannel(admin, workspace.id, workspace.metadata),
		readSettingsMetadata(workspaceContext, workspace.metadata),
		getWorkspaceAccessSettingsFromSupabase(admin, workspace.id),
	]);
	const onboarding = resolveOnboardingStatus({
		channel,
		credentials: metadata.developer.credentials,
		workspace: workspaceContext,
	});

	return {
		workspace: workspaceContext,
		channel,
		customerData: metadata.customerData,
		billing: metadata.billing,
		developer: metadata.developer,
		onboarding,
		access,
	};
};

const ensureDefaultChannel = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
) => {
	const env = keys();
	const upsert = await admin
		.from("channels")
		.upsert(
			{
				workspace_id: workspaceId,
				waba_id: env.DEFAULT_CHANNEL_WABA_ID,
				phone_number_id:
					env.DEFAULT_CHANNEL_PHONE_NUMBER_ID ?? `${workspaceId}-phone`,
				phone_number_e164: env.DEFAULT_CHANNEL_PHONE_E164 ?? "+10000000000",
				display_name: env.DEFAULT_CHANNEL_DISPLAY_NAME,
				is_active: true,
			},
			{ onConflict: "workspace_id,phone_number_id" },
		)
		.select("id")
		.single();

	return expectData(upsert.data, upsert.error, "ensure default channel").id;
};

const resolveWorkspaceContext = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId?: string;
	},
) => {
	const channelId =
		input.channelId ?? (await ensureDefaultChannel(admin, input.workspaceId));

	return {
		workspaceId: input.workspaceId,
		channelId,
	};
};

export const updateWorkspaceProfileInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly name: string;
		readonly slug: string;
		readonly locale: string;
		readonly timezone: string;
		readonly workspaceId: string;
	},
): Promise<SettingsOverview> => {
	const workspace = await admin
		.from("workspaces")
		.select("id, slug, name, locale, timezone, metadata")
		.eq("id", input.workspaceId)
		.single()
		.then((r) => {
			if (r.error) throw new Error(`read workspace by id: ${r.error.message}`);
			return r.data!;
		});
	const normalizedSlug = input.slug.trim().toLowerCase();
	const currentSlug = workspace.slug.trim().toLowerCase();

	if (normalizedSlug !== currentSlug) {
		const existing = await admin
			.from("workspaces")
			.select("id")
			.eq("slug", normalizedSlug)
			.neq("id", workspace.id)
			.maybeSingle();

		if (existing.error) {
			throw new Error(`check workspace slug: ${existing.error.message}`);
		}

		if (existing.data) {
			throw new Error("workspace_slug_taken");
		}
	}

	const update = await admin
		.from("workspaces")
		.update({
			name: input.name,
			slug: normalizedSlug,
			locale: input.locale,
			timezone: input.timezone,
		})
		.eq("id", workspace.id);

	if (update.error) {
		throw new Error(`update workspace profile: ${update.error.message}`);
	}

	return getSettingsOverviewFromSupabase(admin, workspace.id);
};

export const updateChannelSettingsInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly displayName: string;
		readonly isActive: boolean;
		readonly phoneNumberId: string;
		readonly wabaId: string;
		readonly phoneNumberE164?: string;
		readonly workspaceId: string;
		readonly autoReplyMode?: "off" | "draft" | "auto_send";
		readonly autoReplyAgentId?: string | null;
	},
): Promise<SettingsOverview> => {
	const workspace = await admin
		.from("workspaces")
		.select("id, slug, name, locale, timezone, metadata")
		.eq("id", input.workspaceId)
		.single()
		.then((r) => {
			if (r.error) throw new Error(`read workspace by id: ${r.error.message}`);
			return r.data!;
		});
	const { workspaceId } = await resolveWorkspaceContext(admin, {
		workspaceId: workspace.id,
	});

	// Resolve the target channel: find the workspace's current primary channel
	// (by activeChannelId in metadata, or the latest channel, or create a default).
	// We do NOT look up by the new phone_number_id because it may not exist yet
	// on the first save — the user is filling in their real credentials to replace
	// the placeholder defaults.
	const metadataRecord =
		workspace.metadata && typeof workspace.metadata === "object"
			? extractPayloadRecord(workspace.metadata)
			: null;
	const activeChannelId =
		typeof metadataRecord?.activeChannelId === "string"
			? metadataRecord.activeChannelId
			: null;

	let targetChannelId: string;

	if (activeChannelId) {
		targetChannelId = activeChannelId;
	} else {
		// No active channel set yet — find the latest channel or create a default
		const latestChannel = await admin
			.from("channels")
			.select("id")
			.eq("workspace_id", workspaceId)
			.order("created_at", { ascending: false })
			.limit(1)
			.maybeSingle();

		if (latestChannel.error) {
			throw new Error(`resolve target channel: ${latestChannel.error.message}`);
		}

		if (latestChannel.data) {
			targetChannelId = latestChannel.data.id;
		} else {
			// No channel row at all — ensure a default exists
			const ensuredId = await ensureDefaultChannel(admin, workspaceId);
			targetChannelId = ensuredId;
		}
	}

	// phone_number_e164 is NOT NULL in the DB — if the user didn't provide one,
	// keep the existing value rather than setting it to empty/null.
	const e164 = input.phoneNumberE164?.trim() || undefined;

	const updatePayload: {
		display_name: string;
		is_active: boolean;
		phone_number_id: string;
		waba_id: string;
		phone_number_e164?: string;
		auto_reply_mode?: "off" | "draft" | "auto_send";
		auto_reply_agent_id?: string | null;
	} = {
		display_name: input.displayName,
		is_active: input.isActive,
		phone_number_id: input.phoneNumberId,
		waba_id: input.wabaId,
	};

	// Only update e164 if a non-empty value was provided; otherwise keep the
	// existing DB value so we don't violate the NOT NULL constraint.
	if (e164) {
		updatePayload.phone_number_e164 = e164;
	}

	if (input.autoReplyMode !== undefined) {
		updatePayload.auto_reply_mode = input.autoReplyMode;
	}

	if (input.autoReplyAgentId !== undefined) {
		updatePayload.auto_reply_agent_id = input.autoReplyAgentId;
	}

	const update = await (admin as any)
		.from("channels")
		.update(updatePayload)
		.eq("id", targetChannelId)
		.eq("workspace_id", workspaceId);

	if (update.error) {
		throw new Error(`update channel settings: ${update.error.message}`);
	}

	const metadataUpdate = await admin
		.from("workspaces")
		.update({
			metadata: mergeWorkspaceMetadata(workspace.metadata, {
				activeChannelId: targetChannelId,
			}),
		})
		.eq("id", workspace.id);

	if (metadataUpdate.error) {
		throw new Error(
			`update active channel metadata: ${metadataUpdate.error.message}`,
		);
	}

	// BORD-158: Audit log for channel settings update
	await writeAuditLogInSupabase(admin, {
		workspaceId,
		action: "settings.channel.update",
		resourceType: "channel",
		resourceId: targetChannelId,
		details: {
			displayName: input.displayName,
			isActive: input.isActive,
			phoneNumberId: input.phoneNumberId,
		},
	});

	return getSettingsOverviewFromSupabase(admin, workspace.id);
};

export const updateCustomerDataSettingsInSupabase = async (
	admin: SupabaseClient<Database>,
	input: CustomerDataSettings & { readonly workspaceId: string },
): Promise<SettingsOverview> => {
	const workspace = await admin
		.from("workspaces")
		.select("id, slug, name, locale, timezone, metadata")
		.eq("id", input.workspaceId)
		.single()
		.then((r) => {
			if (r.error) throw new Error(`read workspace by id: ${r.error.message}`);
			return r.data!;
		});
	const update = await admin
		.from("workspaces")
		.update({
			metadata: mergeWorkspaceMetadata(workspace.metadata, {
				customerData: input,
			}),
		})
		.eq("id", workspace.id);

	if (update.error) {
		throw new Error(`update customer data settings: ${update.error.message}`);
	}

	return getSettingsOverviewFromSupabase(admin, workspace.id);
};

export const updateBillingSettingsInSupabase = async (
	admin: SupabaseClient<Database>,
	input: BillingSettings & { readonly workspaceId: string },
): Promise<SettingsOverview> => {
	const workspace = await admin
		.from("workspaces")
		.select("id, slug, name, locale, timezone, metadata")
		.eq("id", input.workspaceId)
		.single()
		.then((r) => {
			if (r.error) throw new Error(`read workspace by id: ${r.error.message}`);
			return r.data!;
		});
	const update = await admin
		.from("workspaces")
		.update({
			metadata: mergeWorkspaceMetadata(workspace.metadata, {
				billing: input,
			}),
		})
		.eq("id", workspace.id);

	if (update.error) {
		throw new Error(`update billing settings: ${update.error.message}`);
	}

	return getSettingsOverviewFromSupabase(admin, workspace.id);
};

export const updateDeveloperIntegrationsInSupabase = async (
	admin: SupabaseClient<Database>,
	input: readonly IntegrationInstall[],
	workspaceId: string,
): Promise<SettingsOverview> => {
	const workspace = await admin
		.from("workspaces")
		.select("id, slug, name, locale, timezone, metadata")
		.eq("id", workspaceId)
		.single()
		.then((r) => {
			if (r.error) throw new Error(`read workspace by id: ${r.error.message}`);
			return r.data!;
		});
	const update = await admin
		.from("workspaces")
		.update({
			metadata: mergeWorkspaceMetadata(workspace.metadata, {
				integrations: input,
			}),
		})
		.eq("id", workspace.id);

	if (update.error) {
		throw new Error(`update developer integrations: ${update.error.message}`);
	}

	return getSettingsOverviewFromSupabase(admin, workspace.id);
};

export const upsertWorkspaceSecretsInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly actorUserId?: string;
		readonly workspaceId: string;
		readonly secrets: ReadonlyArray<{
			readonly kind: WorkspaceSecretKind;
			readonly value: string;
		}>;
	},
): Promise<SettingsOverview> => {
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", input.workspaceId)
			.single()
	).data!;

	for (const secret of input.secrets) {
		await storeWorkspaceSecret({
			workspaceId: workspace.id,
			actorUserId: input.actorUserId,
			kind: secret.kind,
			secret: secret.value,
		});
	}

	return getSettingsOverviewFromSupabase(admin, workspace.id);
};

const readPrimaryChannelIdentifiers = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
) => {
	// Resolve the same way readPrimaryChannel does — by activeChannelId from
	// workspace metadata, falling back to the latest channel by created_at.
	// Do NOT use ensureDefaultChannel — it upserts a placeholder row which
	// creates a duplicate when the user has already saved their real channel data.
	const workspace = await admin
		.from("workspaces")
		.select("id, metadata")
		.eq("id", workspaceId)
		.single();

	if (workspace.error) {
		throw new Error(`read workspace for channel: ${workspace.error.message}`);
	}

	const metadataRecord =
		workspace.data?.metadata && typeof workspace.data.metadata === "object"
			? (workspace.data.metadata as Record<string, unknown>)
			: null;
	const activeChannelId =
		typeof metadataRecord?.activeChannelId === "string"
			? metadataRecord.activeChannelId
			: null;

	let targetId: string;
	if (activeChannelId) {
		targetId = activeChannelId;
	} else {
		// Fall back to latest channel; create default only if none exists
		const latest = await admin
			.from("channels")
			.select("id")
			.eq("workspace_id", workspaceId)
			.order("created_at", { ascending: false })
			.limit(1)
			.maybeSingle();

		if (latest.error) {
			throw new Error(`resolve channel: ${latest.error.message}`);
		}

		targetId = latest.data
			? latest.data.id
			: await ensureDefaultChannel(admin, workspaceId);
	}

	const result = await admin
		.from("channels")
		.select("phone_number_id, waba_id")
		.eq("id", targetId)
		.eq("workspace_id", workspaceId)
		.single();

	return expectData(result.data, result.error, "read channel identifiers");
};

export const validateWorkspaceSecretsInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<SettingsOverview> => {
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", workspaceId)
			.single()
	).data!;
	const [channel, metaAccessToken] = await Promise.all([
		readPrimaryChannelIdentifiers(admin, workspace.id),
		readWorkspaceSecret({
			workspaceId: workspace.id,
			kind: "meta-access-token",
			fallbackValue: keys().WHATSAPP_META_ACCESS_TOKEN,
		}),
	]);

	if (metaAccessToken) {
		try {
			const apiVersion = resolveEffectiveProviderApiVersion();
			const response = await fetch(
				`https://graph.facebook.com/${apiVersion}/${channel.phone_number_id}?fields=verified_name,display_phone_number`,
				{
					headers: {
						Authorization: `Bearer ${metaAccessToken}`,
					},
					cache: "no-store",
				},
			);

			if (!response.ok) {
				const body = (await response.json().catch(() => null)) as {
					error?: {
						code?: number;
						message?: string;
						type?: string;
					};
				} | null;
				const errorCode =
					typeof body?.error?.code === "number"
						? `meta_graph_${body.error.code}`
						: "meta_token_validation_failed";
				const errorMessage = body?.error?.message ?? "Token validation failed";
				const errorType = body?.error?.type;

				await updateWorkspaceSecretValidation({
					workspaceId: workspace.id,
					kind: "meta-access-token",
					validationStatus: "invalid",
					lastErrorCode: errorCode,
					errorMessage,
					validationDetails: {
						endpoint: response.url,
						phone_number_id: channel.phone_number_id,
						response_code: response.status,
						error_type: errorType,
					},
				});
			} else {
				const responseBody = (await response.json().catch(() => null)) as {
					verified_name?: string;
					display_phone_number?: string;
				} | null;
				await updateWorkspaceSecretValidation({
					workspaceId: workspace.id,
					kind: "meta-access-token",
					validationStatus: "valid",
					errorMessage: undefined,
					validationDetails: {
						endpoint: response.url,
						phone_number_id: channel.phone_number_id,
						response_code: response.status,
						verified_name: responseBody?.verified_name,
						display_phone_number: responseBody?.display_phone_number,
					},
				});
			}
		} catch {
			await updateWorkspaceSecretValidation({
				workspaceId: workspace.id,
				kind: "meta-access-token",
				validationStatus: "invalid",
				lastErrorCode: "meta_token_validation_failed",
				errorMessage: "Network or parsing error during token validation",
			});
		}
	}

	for (const kind of [
		"webhook-signing-secret",
		"meta-verify-token",
	] satisfies readonly WorkspaceSecretKind[]) {
		const secret = await readWorkspaceSecret({
			workspaceId: workspace.id,
			kind,
			fallbackValue:
				kind === "webhook-signing-secret"
					? process.env.WEBHOOK_SIGNATURE_SECRET
					: process.env.META_WEBHOOK_VERIFY_TOKEN,
		});

		await updateWorkspaceSecretValidation({
			workspaceId: workspace.id,
			kind,
			validationStatus: secret ? "unknown" : "invalid",
			lastErrorCode: secret ? undefined : "secret_missing",
		});
	}

	// BORD-158: Audit log for secrets validation
	await writeAuditLogInSupabase(admin, {
		workspaceId: workspace.id,
		action: "secrets.validate",
		resourceType: "workspace",
		resourceId: workspace.id,
		details: {
			summary: "Workspace secrets validation completed",
		},
	});

	return getSettingsOverviewFromSupabase(admin, workspace.id);
};

export const resolveWorkspaceSecretInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly fallbackValue?: string;
		readonly kind: WorkspaceSecretKind;
		readonly workspaceId: string;
	},
): Promise<string | undefined> => {
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", input.workspaceId)
			.single()
	).data!;

	return readWorkspaceSecret({
		workspaceId: workspace.id,
		kind: input.kind,
		fallbackValue: input.fallbackValue,
	});
};

const fetchContactTags = async (
	admin: SupabaseClient<Database>,
	contactIds: readonly string[],
) => {
	if (contactIds.length === 0) {
		return new Map<string, Tag[]>();
	}

	const linksResult = await admin
		.from("contact_tag_links")
		.select("contact_id, tag_id")
		.in("contact_id", [...contactIds]);
	const links = expectData(
		linksResult.data,
		linksResult.error,
		"fetch contact tag links",
	);

	const tagIds = [...new Set(links.map((link) => link.tag_id))];
	if (tagIds.length === 0) {
		return new Map<string, Tag[]>();
	}

	const tagsResult = await admin.from("tags").select("*").in("id", tagIds);
	const tags = expectData(tagsResult.data, tagsResult.error, "fetch tags");
	const tagMap = new Map(tags.map((tag) => [tag.id, mapTagRow(tag)]));
	const tagsByContact = new Map<string, Tag[]>();

	for (const link of links) {
		const tag = tagMap.get(link.tag_id);
		if (!tag) {
			continue;
		}

		tagsByContact.set(link.contact_id, [
			...(tagsByContact.get(link.contact_id) ?? []),
			tag,
		]);
	}

	return tagsByContact;
};

const fetchContactsByIds = async (
	admin: SupabaseClient<Database>,
	contactIds: readonly string[],
) => {
	if (contactIds.length === 0) {
		return new Map<string, Contact>();
	}

	const contactResult = await admin
		.from("contacts")
		.select("*")
		.in("id", [...contactIds]);
	const contactRows = expectData(
		contactResult.data,
		contactResult.error,
		"fetch contacts by id",
	);
	const tagsByContact = await fetchContactTags(
		admin,
		contactRows.map((contact) => contact.id),
	);

	return new Map(
		contactRows.map((contact) => [
			contact.id,
			mapContactRow(contact, tagsByContact.get(contact.id) ?? []),
		]),
	);
};

const createConversationTag = (
	conversationId: string,
	label: string,
	index: number,
): Tag => ({
	id: `${conversationId}:${index}:${label}`,
	label,
	tone: "neutral",
});

const buildQuickActions = (
	conversation: Row<"conversations">,
	templates: readonly Template[],
): Conversation["quickActions"] => {
	if (conversation.service_window_state === "template_only") {
		const template = templates[0];
		return template
			? [
					{
						id: `template:${template.id}`,
						label: "Send template",
						description: `Use ${template.name}`,
						tone: "neutral",
						templateId: template.id,
					},
				]
			: [];
	}

	return [
		{
			id: "reply:freeform",
			label: "Reply",
			description: "Send a freeform reply",
			tone: "neutral",
		},
	];
};

const fetchTemplatesForWorkspace = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	limit?: number,
	offset?: number,
): Promise<Template[]> => {
	let query = admin
		.from("templates")
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("updated_at", { ascending: false });
	if (limit !== undefined && offset !== undefined) {
		query = query.range(offset, offset + limit - 1);
	}
	const templateResult = await query;
	const templateRows = expectData(
		templateResult.data,
		templateResult.error,
		"fetch templates",
	);

	return templateRows.map((template) => ({
		id: template.id,
		name: template.name,
		category: template.category,
		locale: template.locale,
		status: mapTemplateStatus(template.status),
		variables: template.variables,
		preview: template.preview,
		lastSyncedAt: template.last_synced_at,
	}));
};

export const listContactsFromSupabase = async (
	admin: SupabaseClient<Database>,
	limit = 50,
	offset = 0,
	workspaceId: string,
): Promise<Contact[]> => {
	const safeLimit = Math.min(limit, 200);
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const contactResult = await admin
		.from("contacts")
		.select("*")
		.eq("workspace_id", resolvedWorkspaceId)
		.order("updated_at", { ascending: false })
		.range(offset, offset + safeLimit - 1);
	const contactRows = expectData(
		contactResult.data,
		contactResult.error,
		"list contacts",
	);
	const tagsByContact = await fetchContactTags(
		admin,
		contactRows.map((contact) => contact.id),
	);

	return contactRows.map((contact) =>
		mapContactRow(contact, tagsByContact.get(contact.id) ?? []),
	);
};

export const listTemplatesFromSupabase = async (
	admin: SupabaseClient<Database>,
	limit = 50,
	offset = 0,
	workspaceId: string,
): Promise<Template[]> => {
	const safeLimit = Math.min(limit, 200);
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	return fetchTemplatesForWorkspace(
		admin,
		resolvedWorkspaceId,
		safeLimit,
		offset,
	);
};

// ---------------------------------------------------------------------------
// createTemplateInSupabase – insert a draft template (BORD-230)
// ---------------------------------------------------------------------------

export const createTemplateInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly name: string;
		readonly category: "MARKETING" | "UTILITY" | "AUTHENTICATION";
		readonly bodyText: string;
		readonly headerText?: string;
		readonly footerText?: string;
		readonly ctaType?: "none" | "quick_reply" | "url_button" | "phone_button";
		readonly ctaText?: string;
	},
): Promise<Template> => {
	const { workspaceId: resolvedWorkspaceId, channelId } =
		await resolveWorkspaceContext(admin, {
			workspaceId: input.workspaceId,
		});

	// Build WhatsApp-compatible components array
	const components: { type: string; format?: string; text?: string; buttons?: { type: string; text: string }[] }[] = [];

	if (input.headerText) {
		components.push({
			type: "HEADER",
			format: "TEXT",
			text: input.headerText,
		});
	}

	components.push({
		type: "BODY",
		text: input.bodyText,
	});

	if (input.footerText) {
		components.push({
			type: "FOOTER",
			text: input.footerText,
		});
	}

	if (input.ctaType && input.ctaType !== "none" && input.ctaText) {
		const buttonType =
			input.ctaType === "quick_reply"
				? "QUICK_REPLY"
				: input.ctaType === "url_button"
					? "URL"
					: "PHONE_NUMBER";
		components.push({
			type: "BUTTONS",
			buttons: [
				{
					type: buttonType,
					text: input.ctaText,
				},
			],
		});
	}

	// Extract variables from template text
	const variables = extractVariablesFromComponents(components);

	// Build preview by replacing {{N}} with placeholder names
	const preview = input.bodyText.replace(/\{\{(\d+)\}\}/g, (_, n) => {
		const idx = Number(n) - 1;
		return variables[idx] ?? `var${n}`;
	});

	const categoryLower = input.category.toLowerCase() as
		| "marketing"
		| "utility"
		| "authentication";

	const now = new Date().toISOString();

	const insertResult = await admin.from("templates").insert({
		workspace_id: resolvedWorkspaceId,
		channel_id: channelId,
		name: input.name,
		locale: "en_US",
		category: categoryLower,
		status: "draft",
		preview,
		variables,
		components,
		last_synced_at: now,
		created_at: now,
		updated_at: now,
	}).select("id, name, category, status, preview, variables, last_synced_at, locale")
		.single();

	if (insertResult.error) {
		throw new Error(
			`create template "${input.name}": ${insertResult.error.message}`,
		);
	}

	const row = insertResult.data;

	return {
		id: row.id,
		name: row.name,
		category: row.category,
		locale: row.locale,
		status: mapTemplateStatus(row.status),
		variables: row.variables,
		preview: row.preview,
		lastSyncedAt: row.last_synced_at,
	};
};

// ---------------------------------------------------------------------------
// syncTemplatesFromMetaInSupabase – full Meta→local template mirror
// ---------------------------------------------------------------------------

const mapMetaCategoryToLocal = (
	category: string,
): Row<"templates">["category"] => {
	switch (category.toUpperCase()) {
		case "MARKETING":
			return "marketing";
		case "UTILITY":
			return "utility";
		case "AUTHENTICATION":
			return "authentication";
		default:
			return "utility";
	}
};

const mapMetaStatusToLocal = (status: string): Row<"templates">["status"] => {
	switch (status.toUpperCase()) {
		case "APPROVED":
			return "approved";
		case "PENDING":
		case "IN_APPEAL":
			return "pending_approval";
		case "REJECTED":
			return "rejected";
		case "PAUSED":
		case "DISABLED":
		case "LIMIT_EXCEEDED":
			return "paused";
		default:
			return "draft";
	}
};

const extractPreviewFromComponents = (
	components: readonly Record<string, unknown>[],
): string => {
	for (const component of components) {
		if (
			component.type === "BODY" &&
			typeof component.text === "string" &&
			component.text.length > 0
		) {
			return component.text;
		}
	}
	return "";
};

const extractVariablesFromComponents = (
	components: readonly Record<string, unknown>[],
): string[] => {
	const variables: string[] = [];
	for (const component of components) {
		if (typeof component.text === "string") {
			const matches = component.text.match(/\{\{\d+\}\}/g);
			if (matches) {
				for (const m of matches) {
					if (!variables.includes(m)) {
						variables.push(m);
					}
				}
			}
		}
	}
	return variables;
};

export interface TemplateSyncSummary {
	readonly added: number;
	readonly updated: number;
	readonly unchanged: number;
	readonly total: number;
}

export const syncTemplatesFromMetaInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<TemplateSyncSummary> => {
	const { workspaceId: resolvedWorkspaceId, channelId } =
		await resolveWorkspaceContext(admin, {
			workspaceId,
		});

	// Read WABA ID from the channel
	const channelResult = await admin
		.from("channels")
		.select("waba_id")
		.eq("id", channelId)
		.maybeSingle();
	if (channelResult.error) {
		throw new Error(`read channel waba_id: ${channelResult.error.message}`);
	}
	const wabaId = channelResult.data?.waba_id;
	if (!wabaId) {
		throw new Error(
			"Cannot sync templates: no WABA ID found on channel. Configure the channel first.",
		);
	}

	// Read Meta access token from vault
	const accessToken = await readWorkspaceSecret({
		workspaceId,
		kind: "meta-access-token",
		fallbackValue: keys().WHATSAPP_META_ACCESS_TOKEN,
	});
	if (!accessToken) {
		throw new Error("Cannot sync templates: no Meta access token configured.");
	}

	// Fetch all templates from Meta
	const metaTemplates = await fetchMetaTemplates({
		wabaId,
		accessToken,
	});

	// Get existing templates for comparison
	const existingResult = await admin
		.from("templates")
		.select("id, name, locale, status, meta_template_id")
		.eq("workspace_id", workspaceId);
	if (existingResult.error) {
		throw new Error(`read existing templates: ${existingResult.error.message}`);
	}
	const existingMap = new Map<string, (typeof existingResult.data)[0]>();
	for (const row of existingResult.data ?? []) {
		existingMap.set(`${row.name}:${row.locale}`, row);
	}

	let added = 0;
	let updated = 0;
	let unchanged = 0;
	const now = nowIso();

	for (const metaTemplate of metaTemplates) {
		const key = `${metaTemplate.name}:${metaTemplate.language}`;
		const existing = existingMap.get(key);
		const category = mapMetaCategoryToLocal(metaTemplate.category);
		const status = mapMetaStatusToLocal(metaTemplate.status);
		const preview = extractPreviewFromComponents(
			metaTemplate.components as unknown as readonly Record<string, unknown>[],
		);
		const variables = extractVariablesFromComponents(
			metaTemplate.components as unknown as readonly Record<string, unknown>[],
		);
		const components = metaTemplate.components as unknown as Json;

		if (existing) {
			// Check if anything changed
			if (
				existing.status === status &&
				existing.meta_template_id === metaTemplate.id
			) {
				unchanged++;
			} else {
				const updateResult = await admin
					.from("templates")
					.update({
						category,
						status,
						preview,
						variables,
						components,
						meta_template_id: metaTemplate.id,
						last_synced_at: now,
						updated_at: now,
					})
					.eq("id", existing.id);
				if (updateResult.error) {
					throw new Error(
						`update template ${existing.id}: ${updateResult.error.message}`,
					);
				}
				updated++;
			}
		} else {
			const insertResult = await admin.from("templates").insert({
				workspace_id: workspaceId,
				channel_id: channelId,
				name: metaTemplate.name,
				locale: metaTemplate.language,
				category,
				status,
				preview,
				variables,
				components,
				meta_template_id: metaTemplate.id,
				last_synced_at: now,
			});
			if (insertResult.error) {
				throw new Error(
					`insert template ${metaTemplate.name}: ${insertResult.error.message}`,
				);
			}
			added++;
		}
	}

	await insertAuditLog(admin, {
		workspaceId,
		actorType: "system",
		action: "templates.synced",
		entityType: "template",
		summary: `Synced templates from Meta: ${added} added, ${updated} updated, ${unchanged} unchanged out of ${metaTemplates.length} total.`,
	});

	return {
		added,
		updated,
		unchanged,
		total: metaTemplates.length,
	};
};

export const listCampaignsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<Campaign[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const campaignsResult = await admin
		.from("campaigns")
		.select("*")
		.eq("workspace_id", resolvedWorkspaceId)
		.order("updated_at", { ascending: false });
	const campaignRows = expectData(
		campaignsResult.data,
		campaignsResult.error,
		"list campaigns",
	);

	const templateIds = [
		...new Set(
			campaignRows
				.map((campaign) => campaign.template_id)
				.filter((value): value is string => typeof value === "string"),
		),
	];
	const templateMap = new Map<string, string>();

	if (templateIds.length > 0) {
		const templatesResult = await admin
			.from("templates")
			.select("id, name")
			.in("id", templateIds);
		const templates = expectData(
			templatesResult.data,
			templatesResult.error,
			"fetch campaign templates",
		);
		for (const template of templates) {
			templateMap.set(template.id, template.name);
		}
	}

	const campaignIds = campaignRows.map((campaign) => campaign.id);
	const recipientsResult =
		campaignIds.length > 0
			? await admin
					.from("campaign_recipients")
					.select("campaign_id, status")
					.in("campaign_id", campaignIds)
			: { data: [], error: null };
	const recipients = expectData(
		recipientsResult.data,
		recipientsResult.error,
		"fetch campaign recipients",
	);
	const stats = new Map<
		string,
		{ sent: number; delivered: number; failed: number }
	>();

	for (const recipient of recipients) {
		const current = stats.get(recipient.campaign_id) ?? {
			sent: 0,
			delivered: 0,
			failed: 0,
		};

		if (
			recipient.status === "accepted" ||
			recipient.status === "sent" ||
			recipient.status === "delivered" ||
			recipient.status === "read"
		) {
			current.sent += 1;
		}

		if (recipient.status === "delivered" || recipient.status === "read") {
			current.delivered += 1;
		}

		if (recipient.status === "failed") {
			current.failed += 1;
		}

		stats.set(recipient.campaign_id, current);
	}

	return campaignRows.map((campaign) => {
		const counts = stats.get(campaign.id) ?? {
			sent: 0,
			delivered: 0,
			failed: 0,
		};

		return {
			id: campaign.id,
			name: campaign.name,
			audience: campaign.audience,
			status: mapCampaignStatus(campaign.status),
			sendStartAt: campaign.send_start_at ?? undefined,
			messageTemplate:
				(campaign.template_id
					? templateMap.get(campaign.template_id)
					: undefined) ?? "Unmapped template",
			sentCount: counts.sent,
			deliveredCount: counts.delivered,
			failedCount: counts.failed,
		};
	});
};

export const getCampaignByIdFromSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
): Promise<Campaign | null> => {
	const query = admin
		.from("campaigns")
		.select("*")
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId);
	const { data, error } = await query.maybeSingle();
	if (error) throw new Error(`getCampaignById: ${error.message}`);
	if (!data) return null;

	const templateName = data.template_id
		? await (async () => {
				const { data: tmpl } = await admin
					.from("templates")
					.select("name")
					.eq("id", data.template_id as string)
					.maybeSingle();
				return tmpl?.name ?? "Unmapped template";
			})()
		: "Unmapped template";

	const recipientsResult = await admin
		.from("campaign_recipients")
		.select("status")
		.eq("campaign_id", campaignId);
	const recipients = recipientsResult.data ?? [];
	let sentCount = 0;
	let deliveredCount = 0;
	let failedCount = 0;
	for (const r of recipients) {
		if (
			r.status === "accepted" ||
			r.status === "sent" ||
			r.status === "delivered" ||
			r.status === "read"
		) {
			sentCount += 1;
		}
		if (r.status === "delivered" || r.status === "read") {
			deliveredCount += 1;
		}
		if (r.status === "failed") {
			failedCount += 1;
		}
	}

	return {
		id: data.id,
		name: data.name,
		audience: data.audience,
		status: mapCampaignStatus(data.status),
		sendStartAt: data.send_start_at ?? undefined,
		messageTemplate: templateName,
		sentCount,
		deliveredCount,
		failedCount,
	};
};

export const createCampaignInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly name: string;
		readonly templateId?: string | null;
		readonly audience?: string;
		readonly sendStartAt?: string | null;
		readonly metadata?: Record<string, unknown>;
	},
): Promise<Campaign> => {
	const insert: TablesInsert<"campaigns"> = {
		workspace_id: input.workspaceId,
		channel_id: input.channelId,
		name: input.name,
		template_id: input.templateId ?? null,
		audience: input.audience ?? "all",
		status: "draft",
		send_start_at: input.sendStartAt ?? null,
		metadata: (input.metadata ?? {}) as Json,
	};
	const { data, error } = await admin
		.from("campaigns")
		.insert(insert)
		.select("*")
		.single();
	if (error) throw new Error(`createCampaign: ${error.message}`);
	return {
		id: data.id,
		name: data.name,
		audience: data.audience,
		status: mapCampaignStatus(data.status),
		sendStartAt: data.send_start_at ?? undefined,
		messageTemplate: "Unmapped template",
		sentCount: 0,
		deliveredCount: 0,
		failedCount: 0,
	};
};

export const launchCampaignInSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
): Promise<Campaign> => {
	const query = admin
		.from("campaigns")
		.update({ status: "running" })
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId);
	const { data, error } = await query.select("*").single();
	if (error) throw new Error(`launchCampaign: ${error.message}`);
	return {
		id: data.id,
		name: data.name,
		audience: data.audience,
		status: mapCampaignStatus(data.status),
		sendStartAt: data.send_start_at ?? undefined,
		messageTemplate: "Unmapped template",
		sentCount: 0,
		deliveredCount: 0,
		failedCount: 0,
	};
};

export const pauseCampaignInSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId: string,
): Promise<Campaign> => {
	const query = admin
		.from("campaigns")
		.update({ status: "paused" })
		.eq("id", campaignId)
		.eq("workspace_id", workspaceId);
	const { data, error } = await query.select("*").single();
	if (error) throw new Error(`pauseCampaign: ${error.message}`);
	return {
		id: data.id,
		name: data.name,
		audience: data.audience,
		status: mapCampaignStatus(data.status),
		sendStartAt: data.send_start_at ?? undefined,
		messageTemplate: "Unmapped template",
		sentCount: 0,
		deliveredCount: 0,
		failedCount: 0,
	};
};

export const dispatchCampaignInSupabase = async (
	admin: SupabaseClient<Database>,
	campaignId: string,
	workspaceId?: string,
): Promise<{
	readonly dispatched: number;
	readonly failed: number;
	readonly skipped: number;
	readonly total: number;
}> => {
	// 1. Load campaign
	let campaignQuery = admin.from("campaigns").select("*").eq("id", campaignId);
	if (workspaceId) {
		campaignQuery = campaignQuery.eq("workspace_id", workspaceId);
	}
	const { data: campaign, error: campaignError } =
		await campaignQuery.maybeSingle();
	if (campaignError)
		throw new Error(
			`dispatchCampaign: load campaign: ${campaignError.message}`,
		);
	if (!campaign) {
		throw new Error(
			workspaceId
				? `dispatchCampaign: campaign ${campaignId} not found in workspace ${workspaceId}`
				: `dispatchCampaign: campaign ${campaignId} not found`,
		);
	}
	if (campaign.status !== "running") {
		throw new Error(
			`dispatchCampaign: campaign ${campaignId} has status '${campaign.status}', expected 'running'`,
		);
	}

	// 2. Resolve template name if template_id is set
	let templateName: string | null = null;
	if (campaign.template_id) {
		const { data: tmpl, error: templateError } = await admin
			.from("templates")
			.select("name")
			.eq("id", campaign.template_id)
			.eq("workspace_id", campaign.workspace_id)
			.maybeSingle();
		if (templateError) {
			throw new Error(
				`dispatchCampaign: load template ${campaign.template_id}: ${templateError.message}`,
			);
		}
		templateName = tmpl?.name ?? null;
	}

	// 3. Load a bounded batch of queued recipients
	const { data: recipients, error: recipientsError } = await admin
		.from("campaign_recipients")
		.select("*")
		.eq("campaign_id", campaignId)
		.eq("workspace_id", campaign.workspace_id)
		.eq("status", "queued")
		.order("created_at", { ascending: true })
		.limit(CAMPAIGN_DISPATCH_BATCH_SIZE);
	if (recipientsError)
		throw new Error(
			`dispatchCampaign: load recipients: ${recipientsError.message}`,
		);

	const total = recipients?.length ?? 0;
	if (total === 0) {
		// No queued recipients — mark campaign as completed
		const completeResult = await admin
			.from("campaigns")
			.update({ status: "completed" })
			.eq("id", campaignId)
			.eq("workspace_id", campaign.workspace_id);
		if (completeResult.error) {
			throw new Error(
				`dispatchCampaign: mark campaign completed: ${completeResult.error.message}`,
			);
		}
		return { dispatched: 0, failed: 0, skipped: 0, total: 0 };
	}

	const timestamp = nowIso();
	let dispatched = 0;
	let failed = 0;
	let skipped = 0;

	// BORD-193: pre-fetch consent_state for all recipients so we can skip
	// opted_out contacts before enqueueing dispatch jobs.
	const contactIds = Array.from(
		new Set((recipients ?? []).map((r) => r.contact_id)),
	);
	const consentStateByContact = new Map<string, string>();
	if (contactIds.length > 0) {
		// biome-ignore lint/suspicious/noExplicitAny: consent_state column not yet in generated types
		const consentRows = await (admin as any)
			.from("contacts")
			.select("id, consent_state")
			.eq("workspace_id", campaign.workspace_id)
			.in("id", contactIds);
		if (!consentRows.error && Array.isArray(consentRows.data)) {
			for (const row of consentRows.data as Array<{
				id: string;
				consent_state: string | null;
			}>) {
				if (row.consent_state) {
					consentStateByContact.set(row.id, row.consent_state);
				}
			}
		}
	}

	// 4. Process each recipient
	for (const recipient of recipients ?? []) {
		// BORD-193: skip opted_out recipients before doing any work.
		if (consentStateByContact.get(recipient.contact_id) === "opted_out") {
			const skippedUpdate = await admin
				.from("campaign_recipients")
				.update({
					status: "failed",
					error_code: "skipped_opt_out",
					error_message: "contact has opted out via consent ledger",
					attempt_count: recipient.attempt_count + 1,
					last_attempt_at: timestamp,
				})
				.eq("id", recipient.id)
				.eq("campaign_id", campaignId)
				.eq("workspace_id", campaign.workspace_id);
			if (skippedUpdate.error) {
				throw new Error(
					`dispatchCampaign: mark opted-out recipient ${recipient.id} failed: ${skippedUpdate.error.message}`,
				);
			}
			skipped++;
			continue;
		}
		try {
			// Find or create conversation for this contact
			const existingConv = await admin
				.from("conversations")
				.select("*")
				.eq("workspace_id", campaign.workspace_id)
				.eq("channel_id", campaign.channel_id)
				.eq("contact_id", recipient.contact_id)
				.order("last_message_at", { ascending: false })
				.limit(1)
				.maybeSingle();
			if (existingConv.error) {
				throw new Error(
					`load conversation for contact ${recipient.contact_id}: ${existingConv.error.message}`,
				);
			}

			let conversationId: string;

			if (existingConv.data) {
				conversationId = existingConv.data.id;
				// Update conversation timestamp
				const updateConversationResult = await admin
					.from("conversations")
					.update({ last_message_at: timestamp })
					.eq("id", conversationId)
					.eq("workspace_id", campaign.workspace_id);
				if (updateConversationResult.error) {
					throw new Error(
						`update conversation ${conversationId}: ${updateConversationResult.error.message}`,
					);
				}
			} else {
				// Create new conversation
				const { data: newConv, error: convError } = await admin
					.from("conversations")
					.insert({
						workspace_id: campaign.workspace_id,
						channel_id: campaign.channel_id,
						contact_id: recipient.contact_id,
						subject: "",
						queue: "general",
						status: "open",
						last_message_at: timestamp,
					})
					.select("*")
					.single();
				if (convError) {
					throw new Error(
						`create conversation for contact ${recipient.contact_id}: ${convError.message}`,
					);
				}
				conversationId = newConv.id;
			}

			// Insert message record
			const clientMessageId = randomUUID();
			const { data: message, error: msgError } = await admin
				.from("messages")
				.insert({
					workspace_id: campaign.workspace_id,
					conversation_id: conversationId,
					channel_id: campaign.channel_id,
					contact_id: recipient.contact_id,
					client_message_id: clientMessageId,
					direction: "outbound",
					status: "queued",
					send_mode: "template",
					author_label: "Campaign",
					body: "",
					template_name: templateName,
					payload: {
						sendMode: "template",
						templateName,
						campaignId,
					} as unknown as Json,
				})
				.select("*")
				.single();
			if (msgError) {
				throw new Error(
					`insert message for contact ${recipient.contact_id}: ${msgError.message}`,
				);
			}

			// Queue message.dispatch outbox job
			await queueOutboxJobInSupabase(
				admin,
				{
					jobType: "message.dispatch",
					priority: 40, // template priority
					dedupeKey: `${conversationId}:${message.id}`,
					payload: {
						body: "",
						conversationId,
						messageId: message.id,
						sendMode: "template",
						templateName,
						campaignId,
					} as unknown as Json,
				},
				campaign.workspace_id,
			);

			// Update contact outbound timestamp
			const contactUpdateResult = await admin
				.from("contacts")
				.update({ last_outbound_at: timestamp })
				.eq("id", recipient.contact_id)
				.eq("workspace_id", campaign.workspace_id);
			if (contactUpdateResult.error) {
				throw new Error(
					`update contact ${recipient.contact_id}: ${contactUpdateResult.error.message}`,
				);
			}

			// Mark recipient as accepted
			const acceptedUpdate = await admin
				.from("campaign_recipients")
				.update({
					status: "accepted",
					message_id: message.id,
					attempt_count: recipient.attempt_count + 1,
					last_attempt_at: timestamp,
				})
				.eq("id", recipient.id)
				.eq("campaign_id", campaignId)
				.eq("workspace_id", campaign.workspace_id);
			if (acceptedUpdate.error) {
				throw new Error(
					`mark recipient ${recipient.id} accepted: ${acceptedUpdate.error.message}`,
				);
			}

			dispatched++;
		} catch (err) {
			const errorMessage =
				err instanceof Error ? err.message : "Unknown dispatch error";
			console.error(
				`[dispatchCampaign] failed for recipient ${recipient.id}: ${errorMessage}`,
			);

			// Mark recipient as failed
			const failedUpdate = await admin
				.from("campaign_recipients")
				.update({
					status: "failed",
					error_message: errorMessage,
					attempt_count: recipient.attempt_count + 1,
					last_attempt_at: timestamp,
					failed_at: timestamp,
				})
				.eq("id", recipient.id)
				.eq("campaign_id", campaignId)
				.eq("workspace_id", campaign.workspace_id);
			if (failedUpdate.error) {
				throw new Error(
					`dispatchCampaign: mark recipient ${recipient.id} failed: ${failedUpdate.error.message}; original error: ${errorMessage}`,
				);
			}

			failed++;
		}
	}

	// 5. Check if queued recipients remain.
	const { count: remainingQueuedCount, error: remainingQueuedError } =
		await admin
			.from("campaign_recipients")
			.select("id", { count: "exact", head: true })
			.eq("campaign_id", campaignId)
			.eq("workspace_id", campaign.workspace_id)
			.eq("status", "queued");
	if (remainingQueuedError) {
		throw new Error(
			`dispatchCampaign: count remaining queued recipients: ${remainingQueuedError.message}`,
		);
	}

	const remainingQueued = remainingQueuedCount ?? 0;
	if (remainingQueued > 0) {
		await queueOutboxJobInSupabase(
			admin,
			{
				channelId: campaign.channel_id,
				jobType: "campaign.dispatch",
				priority: 35,
				payload: {
					campaignId,
				} as unknown as Json,
			},
			campaign.workspace_id,
		);
		return { dispatched, failed, skipped, total };
	}

	const completeResult = await admin
		.from("campaigns")
		.update({ status: "completed" })
		.eq("id", campaignId)
		.eq("workspace_id", campaign.workspace_id);
	if (completeResult.error) {
		throw new Error(
			`dispatchCampaign: mark campaign completed: ${completeResult.error.message}`,
		);
	}

	return { dispatched, failed, skipped, total };
};

export const listJourneysFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<Journey[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const journeysResult = await admin
		.from("journeys")
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("updated_at", { ascending: false });
	const journeyRows = expectData(
		journeysResult.data,
		journeysResult.error,
		"list journeys",
	);

	return journeyRows.map((journey) => ({
		id: journey.id,
		name: journey.name,
		trigger: journey.trigger,
		version: journey.version,
		status: mapJourneyStatus(journey.status),
		lastPublishedAt: journey.last_published_at ?? undefined,
	}));
};

export const listConversationsFromSupabase = async (
	admin: SupabaseClient<Database>,
	limit = 50,
	offset = 0,
	workspaceId: string,
): Promise<Conversation[]> => {
	const safeLimit = Math.min(limit, 200);
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const conversationResult = await admin
		.from("conversations")
		.select("*")
		.eq("workspace_id", resolvedWorkspaceId)
		.order("last_message_at", { ascending: false })
		.range(offset, offset + safeLimit - 1);
	const conversationRows = expectData(
		conversationResult.data,
		conversationResult.error,
		"list conversations",
	);

	const contactsById = await fetchContactsByIds(
		admin,
		conversationRows.map((conversation) => conversation.contact_id),
	);
	const templates = await fetchTemplatesForWorkspace(
		admin,
		resolvedWorkspaceId,
	);

	const conversationIds = conversationRows.map(
		(conversation) => conversation.id,
	);
	const messageResult =
		conversationIds.length > 0
			? await admin
					.from("messages")
					.select("*")
					.in("conversation_id", conversationIds)
					.order("created_at", { ascending: true })
			: { data: [], error: null };
	const messageRows = expectData(
		messageResult.data,
		messageResult.error,
		"list messages for conversations",
	);
	const messagesByConversation = new Map<string, Message[]>();

	for (const message of messageRows) {
		messagesByConversation.set(message.conversation_id, [
			...(messagesByConversation.get(message.conversation_id) ?? []),
			mapMessageRow(message),
		]);
	}

	// Fetch workspace member info for assignees
	const assigneeUserIds = [
		...new Set(
			conversationRows
				.map((c) => c.assignee_user_id)
				.filter((id): id is string => typeof id === "string"),
		),
	];
	const assigneeMap = new Map<string, { userId: string; role: string }>();
	if (assigneeUserIds.length > 0) {
		const memberResult = await admin
			.from("workspace_members")
			.select("user_id, role")
			.eq("workspace_id", resolvedWorkspaceId)
			.in("user_id", assigneeUserIds);
		if (!memberResult.error && memberResult.data) {
			for (const member of memberResult.data) {
				assigneeMap.set(member.user_id, {
					userId: member.user_id,
					role: member.role,
				});
			}
		}
	}

	return conversationRows.map((conversation) => {
		const contact = contactsById.get(conversation.contact_id);
		if (!contact) {
			throw new Error(
				`conversation ${conversation.id} references missing contact ${conversation.contact_id}`,
			);
		}

		const tags = conversation.tags.map((label: string, index: number) =>
			createConversationTag(conversation.id, label, index),
		);

		const assigneeMember = conversation.assignee_user_id
			? assigneeMap.get(conversation.assignee_user_id)
			: undefined;
		const assignee = assigneeMember
			? ({
					id: assigneeMember.userId,
					name: assigneeMember.userId,
					email: assigneeMember.userId,
					role: (assigneeMember.role as Operator["role"]) ?? "agent",
				} satisfies Operator)
			: undefined;

		return {
			id: conversation.id,
			contact,
			subject: conversation.subject,
			assignmentStatus: conversation.assignee_user_id
				? "assigned"
				: "unassigned",
			status: mapConversationStatus(conversation),
			assignee,
			queue: conversation.queue,
			unreadCount: conversation.unread_count,
			lastMessageAt: conversation.last_message_at,
			serviceWindowClosesAt: resolveServiceWindowClosesAt(conversation),
			serviceWindowState: conversation.service_window_state,
			draftError: undefined,
			tags,
			notes: [],
			quickActions: buildQuickActions(conversation, templates),
			messages: messagesByConversation.get(conversation.id) ?? [],
		};
	});
};

export const getRuntimeStatusFromSupabase = async (
	admin: SupabaseClient<Database>,
	buildVersion: string,
	environment: RuntimeStatus["environment"],
	workspaceId: string,
): Promise<RuntimeStatus> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const [queueBacklog, failedWebhookCount, activeCampaigns] = await Promise.all(
		[
			countRows(admin, "outbox_jobs", (query) =>
				query
					.eq("workspace_id", workspaceId)
					.in("status", ["pending", "running"]),
			),
			countRows(admin, "webhook_events", (query) =>
				query
					.eq("workspace_id", workspaceId)
					.in("processing_status", ["failed", "dead_letter"]),
			),
			countRows(admin, "campaigns", (query) =>
				query.eq("workspace_id", workspaceId).eq("status", "running"),
			),
		],
	);

	return {
		buildVersion,
		environment,
		providerApiVersion: resolveEffectiveProviderApiVersion(),
		webhookMode: "supabase",
		queueBacklog,
		failedWebhookCount,
		activeCampaigns,
		providerLatencyMsP50: 0,
		providerLatencyMsP95: 0,
	};
};

export const listWebhookDeliveriesFromSupabase = async (
	admin: SupabaseClient<Database>,
	limit = 25,
	workspaceId: string,
): Promise<WebhookDelivery[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const result = await admin
		.from("webhook_events")
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("received_at", { ascending: false })
		.limit(limit);
	const rows = expectData(result.data, result.error, "list webhook deliveries");
	return rows.map(mapWebhookRow);
};

export const listWebhookRejectionsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<WebhookDelivery[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const result = await admin
		.from("webhook_events")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("signature_valid", false)
		.order("received_at", { ascending: false });
	const rows = expectData(result.data, result.error, "list webhook rejections");
	return rows.map(mapWebhookRow);
};

export const listOutboxJobsFromSupabase = async (
	admin: SupabaseClient<Database>,
	limit = 25,
	workspaceId: string,
): Promise<OutboxJob[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const result = await admin
		.from("outbox_jobs")
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: false })
		.limit(limit);
	const rows = expectData(result.data, result.error, "list outbox jobs");
	return rows.map(mapOutboxRow);
};

export const listAccountAlertsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input?: {
		limit?: number;
		severity?: AccountAlertSeverity;
		status?: AccountAlertStatus;
	},
): Promise<AccountAlert[]> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const limit = Math.min(Math.max(input?.limit ?? 25, 1), 100);

	const [auditResult, webhookResult, outboxResult] = await Promise.all([
		admin
			.from("audit_logs")
			.select("*")
			.eq("workspace_id", workspaceId)
			.order("created_at", { ascending: false })
			.limit(limit),
		admin
			.from("webhook_events")
			.select("*")
			.eq("workspace_id", workspaceId)
			.in("processing_status", ["failed", "dead_letter", "queued", "validated"])
			.order("received_at", { ascending: false })
			.limit(Math.max(8, Math.ceil(limit / 2))),
		admin
			.from("outbox_jobs")
			.select("*")
			.eq("workspace_id", workspaceId)
			.in("status", ["pending", "running", "failed"])
			.order("created_at", { ascending: false })
			.limit(Math.max(8, Math.ceil(limit / 2))),
	]);

	const auditRows = expectData(
		auditResult.data,
		auditResult.error,
		"list account alerts from audit logs",
	);
	const webhookRows = expectData(
		webhookResult.data,
		webhookResult.error,
		"list account alerts from webhook events",
	);
	const outboxRows = expectData(
		outboxResult.data,
		outboxResult.error,
		"list account alerts from outbox jobs",
	);

	const merged = [
		...auditRows.map(mapAuditRowToAccountAlert),
		...webhookRows.map(mapWebhookRowToAccountAlert),
		...outboxRows.map(mapOutboxRowToAccountAlert),
	]
		.sort(
			(a, b) =>
				new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
		)
		.filter((alert) =>
			input?.severity ? alert.severity === input.severity : true,
		)
		.filter((alert) => (input?.status ? alert.status === input.status : true));

	return merged.slice(0, limit);
};

export const claimNextOutboxJobFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId?: string,
): Promise<OutboxJob | null> => {
	// When workspaceId is provided, validate it exists; otherwise the worker
	// claims jobs across all workspaces (DB function supports NULL param).
	if (workspaceId) {
		await resolveWorkspaceContext(admin, { workspaceId });
	}

	// Use the atomic claim_next_outbox_job DB function which uses
	// SELECT FOR UPDATE SKIP LOCKED to prevent double-processing under
	// concurrent workers - no retry loop required.
	const result = await admin.rpc("claim_next_outbox_job", {
		p_workspace_id: workspaceId ?? undefined,
	});

	if (result.error) {
		throw new Error(`claim next outbox job: ${result.error.message}`);
	}

	const rows = result.data as unknown[];
	if (!rows || rows.length === 0) {
		return null;
	}

	return mapOutboxRow(rows[0] as Parameters<typeof mapOutboxRow>[0]);
};

export const completeOutboxJobInSupabase = async (
	admin: SupabaseClient<Database>,
	jobId: string,
): Promise<OutboxJob | null> => {
	const result = await admin
		.from("outbox_jobs")
		.update({
			status: "completed",
			finished_at: nowIso(),
			last_error: null,
		})
		.eq("id", jobId)
		.select("*")
		.maybeSingle();

	if (result.error) {
		throw new Error(`complete outbox job: ${result.error.message}`);
	}

	return result.data ? mapOutboxRow(result.data) : null;
};

export const failOutboxJobInSupabase = async (
	admin: SupabaseClient<Database>,
	jobId: string,
	errorMessage: string,
	scheduledAt?: string,
): Promise<OutboxJob | null> => {
	const updatePayload: TablesUpdate<"outbox_jobs"> = {
		status: "failed",
		finished_at: nowIso(),
		last_error: errorMessage,
	};
	if (scheduledAt) {
		// Schedule a retry: reset to pending with the specified scheduled_at time
		updatePayload.status = "pending";
		updatePayload.finished_at = null;
		updatePayload.scheduled_at = scheduledAt;
	}
	const result = await admin
		.from("outbox_jobs")
		.update(updatePayload)
		.eq("id", jobId)
		.select("*")
		.maybeSingle();

	if (result.error) {
		throw new Error(`fail outbox job: ${result.error.message}`);
	}

	return result.data ? mapOutboxRow(result.data) : null;
};

/**
 * BORD-291: Mark an outbox job as rate_limited with a retry_after timestamp.
 * The worker calls this when Meta returns error code 131056 (per-phone rate
 * limit, retry after 1 min) or 131042 (queue exhaustion, retry after 5 min).
 * The claim_next_outbox_job RPC will re-claim the row once retry_after elapses.
 */
export const rateLimitOutboxJobInSupabase = async (
	admin: SupabaseClient<Database>,
	jobId: string,
	retryAfterIso: string,
): Promise<OutboxJob | null> => {
	// Step 1: read the current attempts value
	const readResult = await (admin as any)
		.from("outbox_jobs")
		.select("attempts")
		.eq("id", jobId)
		.maybeSingle();

	const currentAttempts: number =
		typeof readResult.data?.attempts === "number"
			? readResult.data.attempts
			: 0;

	// Step 2: write rate_limited status + incremented attempts
	const updateResult = await (admin as any)
		.from("outbox_jobs")
		.update({
			status: "rate_limited",
			retry_after: retryAfterIso,
			attempts: currentAttempts + 1,
		})
		.eq("id", jobId)
		.select("*")
		.maybeSingle();

	if (updateResult.error) {
		throw new Error(`rate limit outbox job: ${updateResult.error.message}`);
	}

	return updateResult.data ? mapOutboxRow(updateResult.data) : null;
};

export const listAuditLogsFromSupabase = async (
	admin: SupabaseClient<Database>,
	limit = 25,
	opts: {
		workspaceId: string;
		action?: string;
		resourceType?: string;
		actorId?: string;
		offset?: number;
	},
): Promise<{ logs: AuditLogEntry[]; total: number }> => {
	const { workspaceId } = await resolveWorkspaceContext(admin, {
		workspaceId: opts.workspaceId,
	});
	const effectiveLimit = limit;
	const effectiveOffset = opts?.offset ?? 0;

	let query = admin
		.from("audit_logs")
		.select("*", { count: "exact" })
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: false })
		.range(effectiveOffset, effectiveOffset + effectiveLimit - 1);

	if (opts?.action) query = query.eq("action", opts.action);
	if (opts?.resourceType) query = query.eq("resource_type", opts.resourceType);
	if (opts?.actorId) query = query.eq("actor_user_id", opts.actorId);

	const { data, error, count } = await query;
	if (error) throw new Error(`list audit logs: ${error.message}`);
	const rows = (data ?? []) as Row<"audit_logs">[];
	return { logs: rows.map(mapAuditRow), total: count ?? 0 };
};

export const getOperationsSnapshotFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<OperationsSnapshot> => {
	const lookbackWindowHours = 24;
	const lookbackWindowStart = new Date(
		Date.now() - lookbackWindowHours * 60 * 60 * 1000,
	).toISOString();
	const workspace = await admin
		.from("workspaces")
		.select("id, slug, name, locale, timezone, metadata")
		.eq("id", workspaceId)
		.single()
		.then((r) => {
			if (r.error) throw new Error(`read workspace by id: ${r.error.message}`);
			return r.data!;
		});
	const channel = await readPrimaryChannel(
		admin,
		workspace.id,
		workspace.metadata,
	);

	const [
		webhookQueueDepth,
		pendingOutboxJobs,
		failedOutboxJobs,
		unresolvedWebhookFailures,
		auditEntriesLast24Hours,
		webhooksReceivedInLookbackWindow,
		validSignaturesInLookbackWindow,
		invalidSignaturesInLookbackWindow,
		latestWebhookResult,
	] = await Promise.all([
		countRows(admin, "webhook_events", (query) =>
			query
				.eq("workspace_id", workspace.id)
				.in("processing_status", ["received", "queued"]),
		),
		countRows(admin, "outbox_jobs", (query) =>
			query
				.eq("workspace_id", workspace.id)
				.in("status", ["pending", "running"]),
		),
		countRows(admin, "outbox_jobs", (query) =>
			query.eq("workspace_id", workspace.id).eq("status", "failed"),
		),
		countRows(admin, "webhook_events", (query) =>
			query
				.eq("workspace_id", workspace.id)
				.in("processing_status", ["failed", "dead_letter"]),
		),
		countRows(admin, "audit_logs", (query) =>
			query
				.eq("workspace_id", workspace.id)
				.gte("created_at", lookbackWindowStart),
		),
		countRows(admin, "webhook_events", (query) =>
			query
				.eq("workspace_id", workspace.id)
				.gte("received_at", lookbackWindowStart),
		),
		countRows(admin, "webhook_events", (query) =>
			query
				.eq("workspace_id", workspace.id)
				.gte("received_at", lookbackWindowStart)
				.eq("signature_valid", true),
		),
		countRows(admin, "webhook_events", (query) =>
			query
				.eq("workspace_id", workspace.id)
				.gte("received_at", lookbackWindowStart)
				.eq("signature_valid", false),
		),
		admin
			.from("webhook_events")
			.select("received_at")
			.eq("workspace_id", workspace.id)
			.order("received_at", { ascending: false })
			.limit(1)
			.maybeSingle(),
	]);

	if (latestWebhookResult.error) {
		throw new Error(
			`read latest webhook timestamp: ${latestWebhookResult.error.message}`,
		);
	}

	return {
		webhookQueueDepth,
		pendingOutboxJobs,
		failedOutboxJobs,
		unresolvedWebhookFailures,
		auditEntriesLast24Hours,
		noTrafficDiagnostics: {
			lookbackWindowHours,
			latestWebhookReceivedAt:
				latestWebhookResult.data?.received_at ?? undefined,
			webhooksReceivedInLookbackWindow,
			validSignaturesInLookbackWindow,
			invalidSignaturesInLookbackWindow,
			workspaceName: workspace.name,
			workspaceSlug: workspace.slug,
			channelResolved: true,
			channelId: channel.id,
			channelDisplayName: channel.displayName,
			channelPhoneNumberId: channel.phoneNumberId,
			channelWabaId: channel.wabaId,
			channelIsActive: channel.isActive,
		},
	};
};

export const getConversationByIdFromSupabase = async (
	admin: SupabaseClient<Database>,
	conversationId: string,
	workspaceId: string,
): Promise<Conversation | null> => {
	// Direct single-row lookup - avoids the full-table scan that
	// listConversationsFromSupabase performs, which fetches every conversation
	// in the workspace just to find one by id.
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const conversationResult = await admin
		.from("conversations")
		.select("*")
		.eq("id", conversationId)
		.eq("workspace_id", resolvedWorkspaceId)
		.maybeSingle();

	if (conversationResult.error) {
		throw new Error(
			`get conversation by id: ${conversationResult.error.message}`,
		);
	}

	const conversation = conversationResult.data;
	if (!conversation) {
		return null;
	}

	const contactsById = await fetchContactsByIds(admin, [
		conversation.contact_id,
	]);
	const templates = await fetchTemplatesForWorkspace(
		admin,
		conversation.workspace_id,
	);

	const messageResult = await admin
		.from("messages")
		.select("*")
		.eq("conversation_id", conversationId)
		.order("created_at", { ascending: true });
	const messageRows = expectData(
		messageResult.data,
		messageResult.error,
		"get messages for conversation",
	);

	const contact = contactsById.get(conversation.contact_id);
	if (!contact) {
		throw new Error(
			`conversation ${conversationId} references missing contact ${conversation.contact_id}`,
		);
	}

	const tags = conversation.tags.map((label: string, index: number) =>
		createConversationTag(conversation.id, label, index),
	);

	return {
		id: conversation.id,
		contact,
		subject: conversation.subject,
		assignmentStatus: conversation.assignee_user_id ? "assigned" : "unassigned",
		status: mapConversationStatus(conversation),
		assignee: undefined,
		queue: conversation.queue,
		unreadCount: conversation.unread_count,
		lastMessageAt: conversation.last_message_at,
		serviceWindowClosesAt: resolveServiceWindowClosesAt(conversation),
		serviceWindowState: conversation.service_window_state,
		draftError: undefined,
		tags,
		notes: [],
		quickActions: buildQuickActions(conversation, templates),
		messages: messageRows.map(mapMessageRow),
	};
};

export const getInboxSummaryFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<{
	totalConversations: number;
	openConversations: number;
	pendingConversations: number;
	templateOnlyConversations: number;
	resolvedConversations: number;
	unreadMessages: number;
	contactCount: number;
	templateCount: number;
	activeCampaignCount: number;
}> => {
	const [conversations, contactCount, templateCount, activeCampaignCount] =
		await Promise.all([
			listConversationsFromSupabase(admin, 50, 0, workspaceId),
			countRows(admin, "contacts", (query) => query),
			countRows(admin, "templates", (query) => query),
			countRows(admin, "campaigns", (query) => query.eq("status", "running")),
		]);

	return {
		totalConversations: conversations.length,
		openConversations: conversations.filter(({ status }) => status === "open")
			.length,
		pendingConversations: conversations.filter(
			({ status }) => status === "pending",
		).length,
		templateOnlyConversations: conversations.filter(
			({ serviceWindowState }) => serviceWindowState === "template_only",
		).length,
		resolvedConversations: conversations.filter(
			({ status }) => status === "resolved",
		).length,
		unreadMessages: conversations.reduce(
			(total, conversation) => total + conversation.unreadCount,
			0,
		),
		contactCount,
		templateCount,
		activeCampaignCount,
	};
};

const insertAuditLog = async (
	admin: SupabaseClient<Database>,
	entry: {
		workspaceId: string;
		actorType: AuditLogEntry["actorType"];
		action: string;
		entityType: string;
		entityId?: string;
		summary: string;
		traceId?: string; // BORD-207: correlation ID
	},
) => {
	const workspaceId = entry.workspaceId;
	const result = await admin.from("audit_logs").insert({
		workspace_id: workspaceId,
		actor_type: entry.actorType,
		action: entry.action,
		entity_type: entry.entityType,
		entity_id: entry.entityId ?? null,
		trace_id: entry.traceId ?? null, // BORD-207
		metadata: {
			summary: entry.summary,
		},
	});

	if (result.error) {
		throw new Error(`insert audit log: ${result.error.message}`);
	}
};

// ---- BORD-158: Best-effort audit log writer ----

export type AuditLogWriteEntry = {
	workspaceId: string;
	actorId?: string;
	action: string;
	resourceType: string;
	resourceId?: string;
	details?: Record<string, unknown>;
	ipAddress?: string;
	userAgent?: string;
};

export const writeAuditLogInSupabase = async (
	admin: SupabaseClient<Database>,
	entry: AuditLogWriteEntry,
): Promise<void> => {
	const { error } = await admin.from("audit_logs").insert({
		workspace_id: entry.workspaceId,
		actor_user_id: entry.actorId ?? null,
		actor_type: "operator",
		action: entry.action,
		entity_type: entry.resourceType,
		entity_id: entry.resourceId ?? null,
		resource_type: entry.resourceType,
		resource_id: entry.resourceId ?? null,
		details: (entry.details ?? {}) as Json,
		metadata: {
			summary: `${entry.action} ${entry.resourceType}${entry.resourceId ? ` ${entry.resourceId}` : ""}`,
			...(entry.details ?? {}),
		} as Json,
		ip_address: entry.ipAddress ?? null,
		user_agent: entry.userAgent ?? null,
	});
	if (error) {
		// Best-effort: don't throw — audit logging should never break the caller
		console.error("writeAuditLog failed:", error.message);
	}
};

// ---- BORD-158: Usage stats increment (atomic via RPC) ----

export const incrementUsageStatInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	metric: string,
	increment = 1,
): Promise<void> => {
	const today = new Date().toISOString().split("T")[0];
	const { error } = await admin.rpc("increment_usage_stat", {
		p_workspace_id: workspaceId,
		p_period: today,
		p_metric: metric,
		p_increment: increment,
	});
	if (error) {
		// Best-effort: don't throw
		console.error("incrementUsageStat failed:", error.message);
	}
};

export const queueOutboxJobInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly jobType: string;
		readonly channelId?: string | null;
		readonly priority?: number;
		readonly scheduledAt?: string;
		readonly dedupeKey?: string;
		readonly payload?: Json;
		readonly maxAttempts?: number;
		readonly traceId?: string; // BORD-207: correlation ID
	},
	workspaceId: string,
): Promise<OutboxJob> => {
	await resolveWorkspaceContext(admin, { workspaceId });
	const result = await admin
		.from("outbox_jobs")
		.insert({
			workspace_id: workspaceId,
			channel_id: input.channelId ?? null,
			job_type: input.jobType,
			status: "pending",
			priority: input.priority ?? 100,
			scheduled_at: input.scheduledAt ?? nowIso(),
			attempt_count: 0,
			max_attempts: input.maxAttempts ?? 10,
			dedupe_key: input.dedupeKey ?? null,
			payload: input.payload ?? {},
			trace_id: input.traceId ?? null, // BORD-207
		})
		.select("*")
		.single();

	const row = expectData(result.data, result.error, "queue outbox job");
	await insertAuditLog(admin, {
		workspaceId,
		actorType: "system",
		action: "outbox.queued",
		entityType: "outbox_job",
		entityId: row.id,
		summary: `Queued outbox job ${row.id} (${row.job_type}).`,
		traceId: input.traceId, // BORD-207: propagate trace_id to audit log
	});

	return mapOutboxRow(row);
};

export const appendOutboundMessageInSupabase = async (
	admin: SupabaseClient<Database>,
	conversationId: string,
	input: {
		readonly body: string;
		readonly sendMode: Message["sendMode"];
		readonly templateName?: string;
		readonly mediaUrl?: string;
		readonly mediaType?: "image" | "video" | "document" | "audio";
		readonly mediaCaption?: string;
		readonly mediaFilename?: string;
		// Interactive message fields
		readonly interactiveType?: "button" | "list";
		readonly interactiveBody?: string;
		readonly interactiveButtons?: readonly {
			readonly id: string;
			readonly title: string;
		}[];
		readonly interactiveListSections?: readonly import("@repo/whatsapp").InteractiveListSection[];
		readonly interactiveListButtonLabel?: string;
	},
	workspaceId: string,
): Promise<Message | null> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const conversationResult = await admin
		.from("conversations")
		.select("*")
		.eq("id", conversationId)
		.eq("workspace_id", resolvedWorkspaceId)
		.maybeSingle();

	if (conversationResult.error) {
		throw new Error(
			`load conversation for outbound message: ${conversationResult.error.message}`,
		);
	}

	const conversation = conversationResult.data;
	if (!conversation) {
		return null;
	}

	// BORD-46: Send eligibility check (opt-out + service window)
	// BORD-193: also pull consent_state from contacts for explicit opt-out gate.
	// biome-ignore lint/suspicious/noExplicitAny: consent_state column not yet in generated types
	const contactResult = await (admin as any)
		.from("contacts")
		.select("subscriber_status, consent_state")
		.eq("id", conversation.contact_id)
		.maybeSingle();

	if (contactResult.error) {
		throw new Error(
			`load contact for eligibility check: ${contactResult.error.message}`,
		);
	}

	const contactRow = contactResult.data;
	if (contactRow) {
		const consentStateRaw: string | null | undefined = contactRow.consent_state;
		const consentState =
			consentStateRaw === "opted_in" ||
			consentStateRaw === "opted_out" ||
			consentStateRaw === "unknown"
				? consentStateRaw
				: undefined;
		const eligibility = validateSendEligibility({
			subscriberStatus: mapSubscriberStatus(contactRow.subscriber_status),
			serviceWindowState: conversation.service_window_state,
			serviceWindowClosesAt: conversation.service_window_closes_at,
			sendMode: input.sendMode ?? "freeform",
			consentState,
		});
		if (!eligibility.eligible) {
			throw new Error(`send_eligibility_failed: ${eligibility.reason}`);
		}
	}

	// Send-time template validation: reject sends for unknown/non-approved templates
	if (input.sendMode === "template" && input.templateName) {
		const knownTemplates = await fetchTemplatesForWorkspace(
			admin,
			conversation.workspace_id,
		);
		const locale = "en_US"; // default locale when not explicitly provided
		const validation = validateTemplateSend(
			{ templateName: input.templateName, locale },
			knownTemplates.map((t) => ({
				name: t.name,
				locale: t.locale,
				status: t.status,
			})),
		);
		if (!validation.valid) {
			throw new Error(`template_validation_failed: ${validation.reason}`);
		}
	}

	const createdAt = nowIso();
	const insertResult = await admin
		.from("messages")
		.insert({
			workspace_id: conversation.workspace_id,
			conversation_id: conversation.id,
			channel_id: conversation.channel_id,
			contact_id: conversation.contact_id,
			client_message_id: randomUUID(),
			direction: "outbound",
			status: "queued",
			send_mode: input.sendMode ?? "freeform",
			author_label: "Operator",
			body: input.body,
			template_name: input.templateName ?? null,
			payload: {
				body: input.body,
				sendMode: input.sendMode,
				templateName: input.templateName,
				...(input.mediaUrl
					? {
							mediaUrl: input.mediaUrl,
							mediaType: input.mediaType,
							mediaCaption: input.mediaCaption,
							mediaFilename: input.mediaFilename,
						}
					: {}),
				...(input.sendMode === "interactive"
					? {
							interactiveType: input.interactiveType,
							interactiveBody: input.interactiveBody,
							...(input.interactiveButtons
								? { interactiveButtons: input.interactiveButtons }
								: {}),
							...(input.interactiveListSections
								? { interactiveListSections: input.interactiveListSections }
								: {}),
							...(input.interactiveListButtonLabel
								? {
										interactiveListButtonLabel:
											input.interactiveListButtonLabel,
									}
								: {}),
						}
					: {}),
			} as unknown as Json,
		})
		.select("*")
		.single();

	const message = expectData(
		insertResult.data,
		insertResult.error,
		"insert outbound message",
	);

	const updateConversation = await admin
		.from("conversations")
		.update({
			last_message_at: createdAt,
		})
		.eq("id", conversation.id);

	if (updateConversation.error) {
		throw new Error(
			`update conversation timestamp: ${updateConversation.error.message}`,
		);
	}

	const updateContact = await admin
		.from("contacts")
		.update({
			last_outbound_at: createdAt,
		})
		.eq("id", conversation.contact_id);

	if (updateContact.error) {
		throw new Error(
			`update contact outbound timestamp: ${updateContact.error.message}`,
		);
	}

	await queueOutboxJobInSupabase(
		admin,
		{
			jobType: "message.dispatch",
			channelId: conversation.channel_id,
			priority: input.sendMode === "template" ? 40 : 80,
			dedupeKey: `${conversationId}:${message.id}`,
			payload: {
				body: input.body,
				conversationId,
				messageId: message.id,
				sendMode: input.sendMode,
				templateName: input.templateName,
			},
		},
		conversation.workspace_id,
	);
	await insertAuditLog(admin, {
		workspaceId: conversation.workspace_id,
		actorType: "operator",
		action: "message.queued",
		entityType: "message",
		entityId: message.id,
		summary:
			input.sendMode === "template"
				? `Queued template send in conversation ${conversationId}.`
				: `Queued freeform reply in conversation ${conversationId}.`,
	});

	return mapMessageRow(message);
};

/**
 * BORD-233: Create a draft outbound message record without queueing a
 * dispatch job. The approval flow (BORD-235) transitions the message to
 * "queued" and queues the outbox job once the user explicitly approves.
 */
export const createDraftOutboundMessageInSupabase = async (
	admin: SupabaseClient<Database>,
	conversationId: string,
	input: {
		readonly body: string;
		readonly sendMode?: Message["sendMode"];
		readonly recipientPhone?: string;
	},
	workspaceId: string,
): Promise<Message | null> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{ workspaceId },
	);
	const conversationResult = await admin
		.from("conversations")
		.select("*")
		.eq("id", conversationId)
		.eq("workspace_id", resolvedWorkspaceId)
		.maybeSingle();

	if (conversationResult.error) {
		throw new Error(
			`load conversation for draft outbound message: ${conversationResult.error.message}`,
		);
	}

	const conversation = conversationResult.data;
	if (!conversation) {
		return null;
	}

	const createdAt = nowIso();
	const insertResult = await admin
		.from("messages")
		.insert({
			workspace_id: conversation.workspace_id,
			conversation_id: conversation.id,
			channel_id: conversation.channel_id,
			contact_id: conversation.contact_id,
			client_message_id: randomUUID(),
			direction: "outbound",
			status: "draft",
			send_mode: input.sendMode ?? "freeform",
			author_label: "Margaret",
			body: input.body,
			template_name: null,
			payload: {
				body: input.body,
				sendMode: input.sendMode ?? "freeform",
				...(input.recipientPhone
					? { recipientPhone: input.recipientPhone }
					: {}),
			} as unknown as Json,
		})
		.select("*")
		.single();

	const message = expectData(
		insertResult.data,
		insertResult.error,
		"insert draft outbound message",
	);

	// Update conversation timestamp so the draft appears in recent activity
	const updateConversation = await admin
		.from("conversations")
		.update({ last_message_at: createdAt })
		.eq("id", conversation.id);

	if (updateConversation.error) {
		throw new Error(
			`update conversation timestamp for draft: ${updateConversation.error.message}`,
		);
	}

	await insertAuditLog(admin, {
		workspaceId: conversation.workspace_id,
		actorType: "operator",
		action: "message.drafted",
		entityType: "message",
		entityId: message.id,
		summary: `Drafted outbound message ${message.id} in conversation ${conversationId}.`,
	});

	return mapMessageRow(message);
};

const normalizePhoneNumber = (phoneNumber: string) => {
	const trimmed = phoneNumber.trim();
	if (trimmed.startsWith("+")) {
		return trimmed;
	}

	return `+${trimmed.replace(/\D+/g, "")}`;
};

const mapProviderMessageStatus = (
	status: string,
): Row<"messages">["status"] => {
	switch (status) {
		case "accepted":
			return "accepted";
		case "queued":
			return "queued";
		case "sent":
			return "sent";
		case "delivered":
			return "delivered";
		case "read":
			return "read";
		case "failed":
			return "failed";
		default:
			return "queued";
	}
};

const resolveServiceWindowState = (
	conversationExpiration?: string,
): Row<"conversations">["service_window_state"] => {
	if (!conversationExpiration) {
		return "open";
	}

	return Date.parse(conversationExpiration) > Date.now()
		? "open"
		: "template_only";
};

const ensureChannelForSignal = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: {
		readonly phoneNumberId?: string;
		readonly displayPhoneNumber?: string;
		readonly wabaId?: string;
		readonly existingChannelId?: string | null;
	},
) => {
	if (!input.phoneNumberId) {
		return input.existingChannelId ?? ensureDefaultChannel(admin, workspaceId);
	}

	const env = keys();
	const result = await admin
		.from("channels")
		.upsert(
			{
				workspace_id: workspaceId,
				waba_id: input.wabaId ?? env.DEFAULT_CHANNEL_WABA_ID,
				phone_number_id: input.phoneNumberId,
				phone_number_e164: normalizePhoneNumber(
					input.displayPhoneNumber ??
						env.DEFAULT_CHANNEL_PHONE_E164 ??
						"+10000000000",
				),
				display_name:
					input.displayPhoneNumber ?? env.DEFAULT_CHANNEL_DISPLAY_NAME,
				is_active: true,
			},
			{ onConflict: "workspace_id,phone_number_id" },
		)
		.select("id")
		.single();

	return expectData(result.data, result.error, "ensure signal channel").id;
};

const upsertInboundContact = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: {
		readonly waId: string;
		readonly profileName?: string;
		readonly timestamp: string;
	},
) => {
	const phoneNumber = normalizePhoneNumber(input.waId);
	const byWaId = await admin
		.from("contacts")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("wa_id", input.waId)
		.maybeSingle();

	if (byWaId.error) {
		throw new Error(`load inbound contact by wa_id: ${byWaId.error.message}`);
	}

	const byPhone = await admin
		.from("contacts")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("phone_e164", phoneNumber)
		.maybeSingle();

	if (byPhone.error) {
		throw new Error(`load inbound contact by phone: ${byPhone.error.message}`);
	}

	const existing = byWaId.data ?? byPhone.data;

	if (existing) {
		const updateResult = await admin
			.from("contacts")
			.update({
				wa_id: input.waId,
				name: input.profileName ?? existing.name,
				last_inbound_at: input.timestamp,
			})
			.eq("id", existing.id)
			.select("*")
			.single();

		return expectData(
			updateResult.data,
			updateResult.error,
			"update inbound contact",
		);
	}

	const insertResult = await admin
		.from("contacts")
		.insert({
			workspace_id: workspaceId,
			phone_e164: phoneNumber,
			wa_id: input.waId,
			name: input.profileName ?? null,
			subscriber_status: "pending",
			last_inbound_at: input.timestamp,
		})
		.select("*")
		.single();

	return expectData(
		insertResult.data,
		insertResult.error,
		"create inbound contact",
	);
};

const findOrCreateConversation = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly contactId: string;
		readonly timestamp: string;
	},
) => {
	const existingResult = await admin
		.from("conversations")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("channel_id", input.channelId)
		.eq("contact_id", input.contactId)
		.order("last_message_at", { ascending: false })
		.limit(1)
		.maybeSingle();

	if (existingResult.error) {
		throw new Error(
			`load conversation for contact ${input.contactId}: ${existingResult.error.message}`,
		);
	}

	const closesAt = addHours(
		input.timestamp,
		providerConstraints.serviceWindowHours,
	);

	if (existingResult.data) {
		const updateResult = await admin
			.from("conversations")
			.update({
				status: "open",
				unread_count: existingResult.data.unread_count + 1,
				last_message_at: input.timestamp,
				service_window_state: "open",
				service_window_closes_at: closesAt,
			})
			.eq("id", existingResult.data.id)
			.select("*")
			.single();

		return expectData(
			updateResult.data,
			updateResult.error,
			"update inbound conversation",
		);
	}

	const insertResult = await admin
		.from("conversations")
		.insert({
			workspace_id: input.workspaceId,
			channel_id: input.channelId,
			contact_id: input.contactId,
			subject: "",
			queue: "general",
			status: "open",
			unread_count: 1,
			tags: [],
			service_window_state: "open",
			service_window_closes_at: closesAt,
			last_message_at: input.timestamp,
		})
		.select("*")
		.single();

	return expectData(
		insertResult.data,
		insertResult.error,
		"create inbound conversation",
	);
};

const insertMessageEvent = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly messageId: string;
		readonly eventType: string;
		readonly providerEventId: string;
		readonly payload: Json;
	},
) => {
	const result = await admin.from("message_events").upsert(
		{
			workspace_id: input.workspaceId,
			message_id: input.messageId,
			event_type: input.eventType,
			provider_event_id: input.providerEventId,
			payload: input.payload,
		},
		{ onConflict: "workspace_id,provider_event_id" },
	);

	if (result.error) {
		throw new Error(`insert message event: ${result.error.message}`);
	}
};

// BORD-193: Legacy OPT_OUT_KEYWORDS list replaced by detectConsentKeyword()
// from @repo/whatsapp which has broader locale coverage and START support.

const upsertInboundMessage = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		readonly channelId: string;
		readonly contactId: string;
		readonly providerMessageId: string;
		readonly body: string;
		readonly profileName?: string;
		readonly timestamp: string;
		readonly raw: Record<string, unknown>;
		readonly type: string;
	},
) => {
	const existingResult = await admin
		.from("messages")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("provider_message_id", input.providerMessageId)
		.maybeSingle();

	if (existingResult.error) {
		throw new Error(
			`load message by provider id ${input.providerMessageId}: ${existingResult.error.message}`,
		);
	}

	if (existingResult.data) {
		return existingResult.data;
	}

	const insertResult = await admin
		.from("messages")
		.insert({
			workspace_id: input.workspaceId,
			conversation_id: input.conversationId,
			channel_id: input.channelId,
			contact_id: input.contactId,
			provider_message_id: input.providerMessageId,
			direction: "inbound",
			status: "delivered",
			send_mode: "freeform",
			author_label: input.profileName ?? "Customer",
			body: input.body,
			payload: {
				...input.raw,
				messageType: input.type,
				webhookTimestamp: input.timestamp,
			},
			created_at: input.timestamp,
		})
		.select("*")
		.single();

	const persistedMessage = expectData(
		insertResult.data,
		insertResult.error,
		"insert inbound message",
	);

	// H-07: Reset service window to now + 24h on every inbound message
	const serviceWindowClosesAt = addHours(
		input.timestamp,
		providerConstraints.serviceWindowHours,
	);
	const serviceWindowUpdate = await admin
		.from("conversations")
		.update({
			service_window_state: "open",
			service_window_closes_at: serviceWindowClosesAt,
		})
		.eq("id", input.conversationId);

	if (serviceWindowUpdate.error) {
		throw new Error(
			`update service window for conversation ${input.conversationId}: ${serviceWindowUpdate.error.message}`,
		);
	}

	return persistedMessage;
};

const applyProviderStatusUpdate = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: {
		readonly providerMessageId: string;
		readonly status: string;
		readonly timestamp?: string;
		readonly conversationExpiration?: string;
		readonly errorCode?: string;
		readonly raw: Record<string, unknown>;
	},
) => {
	const messageResult = await admin
		.from("messages")
		.select("*")
		.eq("workspace_id", workspaceId)
		.eq("provider_message_id", input.providerMessageId)
		.maybeSingle();

	if (messageResult.error) {
		throw new Error(
			`load message for status ${input.providerMessageId}: ${messageResult.error.message}`,
		);
	}

	const message = messageResult.data;
	if (!message) {
		return false;
	}

	const nextStatus = mapProviderMessageStatus(input.status);
	const updateResult = await admin
		.from("messages")
		.update({
			status: nextStatus,
			error_code: input.errorCode ?? message.error_code,
			payload: {
				...(extractPayloadRecord(message.payload) ?? {}),
				lastProviderStatus: input.status,
				lastProviderTimestamp: input.timestamp,
			},
		})
		.eq("id", message.id)
		.select("*")
		.single();

	const updatedMessage = expectData(
		updateResult.data,
		updateResult.error,
		"update message status",
	);

	if (input.conversationExpiration) {
		const conversationUpdate = await admin
			.from("conversations")
			.update({
				service_window_state: resolveServiceWindowState(
					input.conversationExpiration,
				),
				service_window_closes_at: new Date(
					Number(input.conversationExpiration) * 1000,
				).toISOString(),
			})
			.eq("id", updatedMessage.conversation_id);

		if (conversationUpdate.error) {
			throw new Error(
				`update conversation service window: ${conversationUpdate.error.message}`,
			);
		}
	}

	await insertMessageEvent(admin, {
		workspaceId,
		messageId: updatedMessage.id,
		eventType: `provider.${input.status}`,
		providerEventId: [
			input.providerMessageId,
			input.status,
			input.timestamp ?? "undated",
		].join(":"),
		payload: input.raw as Json,
	});

	return true;
};

const buildAccountAlertDedupeKey = (
	webhookEventId: string,
	alert: NormalizedWebhookAccountAlert,
) =>
	[
		webhookEventId,
		alert.alertCode ?? "unknown_code",
		alert.alertType ?? "unknown_type",
		alert.timestamp,
	].join(":");

const upsertAccountAlertInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly existingChannelId?: string | null;
		readonly webhookEventId: string;
		readonly alert: NormalizedWebhookAccountAlert;
	},
) => {
	const channelId = await ensureChannelForSignal(admin, input.workspaceId, {
		phoneNumberId: input.alert.phoneNumberId,
		displayPhoneNumber: input.alert.displayPhoneNumber,
		wabaId: input.alert.wabaId,
		existingChannelId: input.existingChannelId,
	});
	const dedupeKey = buildAccountAlertDedupeKey(
		input.webhookEventId,
		input.alert,
	);
	const timestamp = Number.isNaN(Date.parse(input.alert.timestamp))
		? nowIso()
		: new Date(input.alert.timestamp).toISOString();

	const upsertResult = await (admin as any)
		.from("account_alerts")
		.upsert(
			{
				workspace_id: input.workspaceId,
				channel_id: channelId,
				webhook_event_id: input.webhookEventId,
				waba_id: input.alert.wabaId ?? null,
				phone_number_id: input.alert.phoneNumberId ?? null,
				alert_code: input.alert.alertCode ?? null,
				alert_type: input.alert.alertType ?? null,
				alert_severity: input.alert.alertSeverity ?? null,
				alert_status: input.alert.alertStatus ?? null,
				alert_timestamp: timestamp,
				dedupe_key: dedupeKey,
				payload: input.alert.raw,
			},
			{ onConflict: "workspace_id,dedupe_key" },
		)
		.select("*")
		.single();

	return expectData(
		upsertResult.data,
		upsertResult.error,
		"upsert account alert",
	);
};

const markWebhookEventProcessing = async (
	admin: SupabaseClient<Database>,
	webhookEventId: string,
	input: {
		readonly status: Row<"webhook_events">["processing_status"];
		readonly lastError?: string | null;
	},
) => {
	const result = await admin
		.from("webhook_events")
		.update({
			processing_status: input.status,
			last_error: input.lastError ?? null,
			processed_at: input.status === "processed" ? nowIso() : null,
			dead_letter_at: input.status === "dead_letter" ? nowIso() : null,
		})
		.eq("id", webhookEventId);

	if (result.error) {
		throw new Error(`update webhook event processing: ${result.error.message}`);
	}
};

export const syncContactInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly externalReferenceId?: string;
		readonly phoneNumber: string;
		readonly displayName?: string;
		readonly email?: string;
		readonly locale?: string;
		readonly subscriberStatus?: Contact["subscriberStatus"];
	},
	workspaceId: string,
): Promise<{
	readonly mode: "created" | "updated";
	readonly contact: Contact;
}> => {
	const { workspaceId: resolvedWorkspaceId } = await resolveWorkspaceContext(
		admin,
		{
			workspaceId,
		},
	);
	const phoneNumber = normalizePhoneNumber(input.phoneNumber);
	let existing: Row<"contacts"> | null = null;

	if (input.externalReferenceId) {
		const byExternalReference = await admin
			.from("contacts")
			.select("*")
			.eq("workspace_id", workspaceId)
			.eq("external_reference_id", input.externalReferenceId)
			.maybeSingle();

		if (byExternalReference.error) {
			throw new Error(
				`load contact by external reference: ${byExternalReference.error.message}`,
			);
		}

		existing = byExternalReference.data;
	}

	if (!existing) {
		const byPhone = await admin
			.from("contacts")
			.select("*")
			.eq("workspace_id", workspaceId)
			.eq("phone_e164", phoneNumber)
			.maybeSingle();

		if (byPhone.error) {
			throw new Error(`load contact by phone: ${byPhone.error.message}`);
		}

		existing = byPhone.data;
	}

	const subscriberStatus: "pending" | "subscribed" | "unsubscribed" =
		input.subscriberStatus === "subscribed"
			? "subscribed"
			: input.subscriberStatus === "blocked" ||
					input.subscriberStatus === "unsubscribed"
				? "unsubscribed"
				: "pending";

	const payload = {
		workspace_id: workspaceId,
		external_reference_id:
			input.externalReferenceId ?? existing?.external_reference_id ?? null,
		phone_e164: phoneNumber,
		name: input.displayName ?? existing?.name ?? null,
		email: input.email ?? existing?.email ?? null,
		locale: input.locale ?? existing?.locale ?? "en-US",
		subscriber_status: subscriberStatus,
	};

	if (existing) {
		const updateResult = await admin
			.from("contacts")
			.update(payload)
			.eq("id", existing.id)
			.select("*")
			.single();
		const row = expectData(
			updateResult.data,
			updateResult.error,
			"update contact",
		);
		const contact = mapContactRow(row, []);
		await insertAuditLog(admin, {
			workspaceId,
			actorType: "integration",
			action: "contact.updated",
			entityType: "contact",
			entityId: row.id,
			summary: `Updated contact ${row.external_reference_id ?? row.phone_e164} from compatibility sync.`,
		});
		return { mode: "updated", contact };
	}

	const insertResult = await admin
		.from("contacts")
		.insert(payload)
		.select("*")
		.single();
	const row = expectData(
		insertResult.data,
		insertResult.error,
		"create contact",
	);
	const contact = mapContactRow(row, []);
	await insertAuditLog(admin, {
		workspaceId,
		actorType: "integration",
		action: "contact.created",
		entityType: "contact",
		entityId: row.id,
		summary: `Created contact ${row.external_reference_id ?? row.phone_e164} from compatibility sync.`,
	});
	return { mode: "created", contact };
};

const findExistingWebhookEvent = async (
	admin: SupabaseClient<Database>,
	input: RecordWebhookEventInput,
): Promise<Row<"webhook_events"> | null> => {
	if (input.deliveryId) {
		const byDelivery = await admin
			.from("webhook_events")
			.select("*")
			.eq("source", input.source)
			.eq("delivery_id", input.deliveryId)
			.maybeSingle();

		if (byDelivery.error) {
			throw new Error(
				`load webhook by delivery id: ${byDelivery.error.message}`,
			);
		}

		if (byDelivery.data) {
			return byDelivery.data;
		}
	}

	if (input.dedupeKey) {
		const byDedupe = await admin
			.from("webhook_events")
			.select("*")
			.eq("dedupe_key", input.dedupeKey)
			.maybeSingle();

		if (byDedupe.error) {
			throw new Error(`load webhook by dedupe key: ${byDedupe.error.message}`);
		}

		if (byDedupe.data) {
			return byDedupe.data;
		}
	}

	return null;
};

export const recordWebhookDeliveryInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly source?: string;
		readonly direction?: WebhookDelivery["direction"];
		readonly topic?: string;
		readonly deliveryId?: string;
		readonly dedupeKey?: string;
		readonly signatureValid?: boolean;
		readonly processingStatus?: WebhookDelivery["processingStatus"];
		readonly attemptCount?: number;
		readonly lastError?: string;
		readonly payload?: Record<string, unknown> | null;
	},
): Promise<WebhookDelivery> => {
	const row = await recordWebhookEventRowInSupabase(admin, {
		source: input.source ?? "meta",
		direction: input.direction ?? "inbound",
		topic: input.topic,
		deliveryId: input.deliveryId,
		dedupeKey: input.dedupeKey,
		signatureValid: input.signatureValid ?? false,
		processingStatus: input.processingStatus,
		attemptCount: input.attemptCount,
		lastError: input.lastError,
		payload: (input.payload ?? {}) as Json,
	});

	return mapWebhookRow(row);
};

const recordWebhookEventRowInSupabase = async (
	admin: SupabaseClient<Database>,
	input: RecordWebhookEventInput,
): Promise<Row<"webhook_events">> => {
	const existing = await findExistingWebhookEvent(admin, input);
	if (existing) {
		return existing;
	}

	// BORD-157: Route to correct workspace via phone_number_id lookup
	let resolvedWorkspaceId = input.workspaceId;
	let resolvedChannelId = input.channelId;
	if (!resolvedWorkspaceId && input.phoneNumberId) {
		const routing = await (admin as any)
			.from("phone_number_routing")
			.select("workspace_id, channel_id")
			.eq("phone_number_id", input.phoneNumberId)
			.eq("is_active", true)
			.single();
		if (routing.data) {
			resolvedWorkspaceId = routing.data.workspace_id;
			resolvedChannelId = routing.data.channel_id;
		}
	}

	if (!resolvedWorkspaceId) {
		throw new Error(
			"recordWebhookEventRow: workspaceId could not be resolved (no workspaceId or phoneNumberId routing found)",
		);
	}

	const context = await resolveWorkspaceContext(admin, {
		workspaceId: resolvedWorkspaceId,
		channelId: resolvedChannelId,
	});
	const insertResult = await admin
		.from("webhook_events")
		.insert({
			workspace_id: context.workspaceId,
			channel_id: context.channelId ?? null,
			direction: input.direction ?? "inbound",
			source: input.source,
			topic: input.topic ?? null,
			delivery_id: input.deliveryId ?? null,
			dedupe_key: input.dedupeKey ?? null,
			signature_header: input.signatureHeader ?? null,
			signature_valid: input.signatureValid ?? false,
			request_headers: input.requestHeaders ?? {},
			raw_body: input.rawBody ?? null,
			payload: input.payload,
			processing_status:
				input.processingStatus ??
				(input.signatureValid ? "processed" : "failed"),
			attempt_count: input.attemptCount ?? 1,
			last_error:
				input.lastError ??
				((input.signatureValid ?? false) ? null : "invalid_signature"),
			processed_at:
				input.processingStatus === "processed" ||
				(!input.processingStatus && input.signatureValid)
					? nowIso()
					: null,
			trace_id: input.traceId ?? null, // BORD-207: correlation ID
		})
		.select("*")
		.single();

	return expectData(
		insertResult.data,
		insertResult.error,
		"insert webhook event",
	);
};

export const recordWebhookEventInSupabase = async (
	admin: SupabaseClient<Database>,
	input: RecordWebhookEventInput,
): Promise<{
	readonly id: string;
	readonly source: string;
	readonly topic?: string;
	readonly signatureValid: boolean;
	readonly receivedAt: string;
	readonly payload: Json;
}> => {
	const row = await recordWebhookEventRowInSupabase(admin, input);
	return {
		id: row.id,
		source: row.source,
		topic: row.topic ?? undefined,
		signatureValid: row.signature_valid,
		receivedAt: row.received_at,
		payload: row.payload,
	};
};

export const getWebhookEventByIdFromSupabase = async (
	admin: SupabaseClient<Database>,
	webhookId: string,
	workspaceId: string,
): Promise<WebhookDelivery | null> => {
	const query = admin
		.from("webhook_events")
		.select("*")
		.eq("id", webhookId)
		.eq("workspace_id", workspaceId);
	const result = await query.maybeSingle();

	if (result.error) {
		throw new Error(`get webhook event by id: ${result.error.message}`);
	}

	return result.data ? mapWebhookRow(result.data) : null;
};

const processStoredWebhookEventInSupabase = async (
	admin: SupabaseClient<Database>,
	webhookEventId: string,
) => {
	const eventResult = await admin
		.from("webhook_events")
		.select("*")
		.eq("id", webhookEventId)
		.maybeSingle();

	if (eventResult.error) {
		throw new Error(
			`load webhook event ${webhookEventId}: ${eventResult.error.message}`,
		);
	}

	const event = eventResult.data;
	if (!event) {
		throw new Error(`webhook event ${webhookEventId} not found`);
	}

	const payloadRecord = extractPayloadRecord(event.payload);
	const parsedPayload = webhookEnvelopeSchema.safeParse(payloadRecord);

	if (!parsedPayload.success) {
		await markWebhookEventProcessing(admin, webhookEventId, {
			status: "failed",
			lastError: "invalid_payload",
		});
		throw new Error(`webhook event ${webhookEventId} has invalid payload`);
	}

	const context = await resolveWorkspaceContext(admin, {
		workspaceId: event.workspace_id as string,
		channelId: event.channel_id ?? undefined,
	});
	const normalized = extractMetaWebhookSignals(parsedPayload.data);
	let processedMessages = 0;
	let duplicateMessages = 0;
	let processedStatuses = 0;
	let unmatchedStatuses = 0;
	let processedAccountAlerts = 0;

	for (const message of normalized.messages) {
		const channelId = await ensureChannelForSignal(admin, context.workspaceId, {
			phoneNumberId: message.phoneNumberId,
			displayPhoneNumber: message.displayPhoneNumber,
			wabaId: message.wabaId,
			existingChannelId: event.channel_id,
		});
		const contact = await upsertInboundContact(admin, context.workspaceId, {
			waId: message.from,
			profileName: message.profileName,
			timestamp: message.timestamp,
		});
		const conversation = await findOrCreateConversation(admin, {
			workspaceId: context.workspaceId,
			channelId,
			contactId: contact.id,
			timestamp: message.timestamp,
		});
		const existingMessage = await admin
			.from("messages")
			.select("id")
			.eq("workspace_id", context.workspaceId)
			.eq("provider_message_id", message.providerMessageId)
			.maybeSingle();

		if (existingMessage.error) {
			throw new Error(
				`load inbound message ${message.providerMessageId}: ${existingMessage.error.message}`,
			);
		}

		const persistedMessage = await upsertInboundMessage(admin, {
			workspaceId: context.workspaceId,
			conversationId: conversation.id,
			channelId,
			contactId: contact.id,
			providerMessageId: message.providerMessageId,
			body: message.body,
			profileName: message.profileName,
			timestamp: message.timestamp,
			raw: message.raw,
			type: message.type,
		});
		await insertMessageEvent(admin, {
			workspaceId: context.workspaceId,
			messageId: persistedMessage.id,
			eventType: "webhook.message.received",
			providerEventId: `${webhookEventId}:message:${message.providerMessageId}`,
			payload: message.raw as Json,
		});

		// BORD-193: Consent keyword detection (supersedes H-06 opt-out-only logic)
		if (!existingMessage.data) {
			const consentKeyword = detectConsentKeyword(message.body);
			if (consentKeyword !== null) {
				const eventType = consentKeyword === "stop" ? "opted_out" : "opted_in";
				// Record consent event (trigger updates contacts.consent_state).
				await recordConsentEventInSupabase(admin, {
					workspaceId: context.workspaceId,
					contactId: contact.id,
					channelId,
					eventType,
					source: "keyword",
					actor: "system",
					metadata: {
						keyword: message.body.trim().toUpperCase(),
						providerMessageId: message.providerMessageId,
					},
				});

				// Keep legacy subscriber_status in sync for existing callers that
				// still read the old field.
				const legacyStatus =
					consentKeyword === "stop" ? "unsubscribed" : "subscribed";
				const statusUpdate = await admin
					.from("contacts")
					.update({ subscriber_status: legacyStatus })
					.eq("id", contact.id);
				if (statusUpdate.error) {
					throw new Error(
						`update subscriber_status for consent-keyword contact ${contact.id}: ${statusUpdate.error.message}`,
					);
				}

				await insertAuditLog(admin, {
					workspaceId: context.workspaceId,
					actorType: "system",
					action:
						consentKeyword === "stop"
							? "contact.unsubscribed"
							: "contact.resubscribed",
					entityType: "contact",
					entityId: contact.id,
					summary: `Contact ${contact.id} sent consent keyword "${message.body.trim()}" (${consentKeyword}).`,
				});
			}
		}

		if (existingMessage.data) {
			duplicateMessages += 1;
		} else {
			processedMessages += 1;

			// BORD-192: Auto-trigger agent.run when channel has auto-reply enabled.
			// New inbound messages only — skip duplicates to avoid repeated agent runs.
			try {
				// biome-ignore lint/suspicious/noExplicitAny: auto_reply_* columns not yet in generated types
				const channelRow = await (admin as any)
					.from("channels")
					.select("auto_reply_mode, auto_reply_agent_id")
					.eq("id", channelId)
					.maybeSingle();

				const autoReplyMode =
					typeof channelRow?.data?.auto_reply_mode === "string"
						? (channelRow.data.auto_reply_mode as string)
						: "off";
				const autoReplyAgentId =
					typeof channelRow?.data?.auto_reply_agent_id === "string"
						? (channelRow.data.auto_reply_agent_id as string)
						: null;

				if (autoReplyMode !== "off" && autoReplyAgentId) {
					await admin.from("outbox_jobs").insert({
						workspace_id: context.workspaceId,
						job_type: "agent.run",
						status: "pending",
						priority: 60,
						scheduled_at: nowIso(),
						attempt_count: 0,
						max_attempts: 5,
						dedupe_key: `agent.run:${conversation.id}:${persistedMessage.id}`,
						payload: {
							agentId: autoReplyAgentId,
							conversationId: conversation.id,
							messageId: persistedMessage.id,
							workspaceId: context.workspaceId,
							mode: autoReplyMode,
							triggerSource: "webhook.inbound",
						} as Json,
					});
				}
			} catch (error) {
				// Non-critical — a missed auto-trigger must not break inbound processing.
				console.warn(
					`[processStoredWebhookEvent] auto-reply enqueue failed for conversation ${conversation.id}: ${
						error instanceof Error ? error.message : String(error)
					}`,
				);
			}
		}
	}

	for (const status of normalized.statuses) {
		const applied = await applyProviderStatusUpdate(
			admin,
			context.workspaceId,
			{
				providerMessageId: status.providerMessageId,
				status: status.status,
				timestamp: status.timestamp,
				conversationExpiration: status.conversationExpiration,
				errorCode: status.errorCode,
				raw: status.raw,
			},
		);

		if (applied) {
			processedStatuses += 1;
		} else {
			unmatchedStatuses += 1;
		}
	}

	for (const alert of normalized.accountAlerts) {
		await upsertAccountAlertInSupabase(admin, {
			workspaceId: context.workspaceId,
			existingChannelId: event.channel_id,
			webhookEventId,
			alert,
		});
		processedAccountAlerts += 1;
	}

	if (processedAccountAlerts > 0) {
		await insertAuditLog(admin, {
			workspaceId: context.workspaceId,
			actorType: "system",
			action: "account_alerts.processed",
			entityType: "account_alert",
			entityId: webhookEventId,
			summary: `Persisted ${processedAccountAlerts} account alerts from webhook ${webhookEventId}.`,
		});
	}

	await markWebhookEventProcessing(admin, webhookEventId, {
		status: "processed",
		lastError: null,
	});
	await insertAuditLog(admin, {
		workspaceId: context.workspaceId,
		actorType: "system",
		action: "webhook.processed",
		entityType: "webhook_event",
		entityId: webhookEventId,
		summary: `Processed webhook ${webhookEventId}: ${processedMessages} new messages, ${duplicateMessages} duplicates, ${processedStatuses} status updates, ${unmatchedStatuses} unmatched statuses, ${processedAccountAlerts} account alerts.`,
	});

	return {
		webhookEventId,
		processedMessages,
		duplicateMessages,
		processedStatuses,
		unmatchedStatuses,
		processedAccountAlerts,
	};
};

const failMessageDispatchInSupabase = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
	reason: string,
) => {
	const payload = extractPayloadRecord(job.payload);
	const messageId =
		typeof payload?.messageId === "string" ? payload.messageId : undefined;

	if (messageId) {
		const updateResult = await admin
			.from("messages")
			.update({
				status: "failed",
				error_code: reason,
			})
			.eq("id", messageId)
			.select("id, workspace_id")
			.maybeSingle();

		if (updateResult.error) {
			throw new Error(
				`mark message dispatch failure for ${messageId}: ${updateResult.error.message}`,
			);
		}

		if (updateResult.data) {
			await insertMessageEvent(admin, {
				workspaceId: updateResult.data.workspace_id,
				messageId: updateResult.data.id,
				eventType: "provider.dispatch_failed",
				providerEventId: `${job.id}:dispatch_failed`,
				payload: {
					reason,
				},
			});
		}
	}

	await insertAuditLog(admin, {
		workspaceId: job.workspace_id,
		actorType: "system",
		action: "message.dispatch_failed",
		entityType: "outbox_job",
		entityId: job.id,
		summary: `Message dispatch blocked for job ${job.id}: ${reason}.`,
	});
};

const mergeMessagePayload = (
	currentPayload: Json,
	patch: Record<string, Json | undefined>,
): Json => ({
	...((extractPayloadRecord(currentPayload) as Record<
		string,
		Json | undefined
	> | null) ?? {}),
	...patch,
});

const loadMessageDispatchContext = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
) => {
	const payload = extractPayloadRecord(job.payload);
	const messageId =
		typeof payload?.messageId === "string" ? payload.messageId : undefined;

	if (!messageId) {
		throw new Error(`outbox job ${job.id} is missing messageId`);
	}

	const messageResult = await admin
		.from("messages")
		.select("*")
		.eq("id", messageId)
		.eq("workspace_id", job.workspace_id)
		.maybeSingle();
	const message = expectData(
		messageResult.data,
		messageResult.error,
		`load message for dispatch ${messageId}`,
	);

	const [conversationResult, contactResult, channelResult] = await Promise.all([
		admin
			.from("conversations")
			.select("*")
			.eq("id", message.conversation_id)
			.eq("workspace_id", job.workspace_id)
			.maybeSingle(),
		admin
			.from("contacts")
			.select("*")
			.eq("id", message.contact_id)
			.eq("workspace_id", job.workspace_id)
			.maybeSingle(),
		admin
			.from("channels")
			.select("*")
			.eq("id", message.channel_id)
			.eq("workspace_id", job.workspace_id)
			.maybeSingle(),
	]);

	const conversation = expectData(
		conversationResult.data,
		conversationResult.error,
		`load conversation for dispatch ${message.conversation_id}`,
	);
	const contact = expectData(
		contactResult.data,
		contactResult.error,
		`load contact for dispatch ${message.contact_id}`,
	);
	const channel = expectData(
		channelResult.data,
		channelResult.error,
		`load channel for dispatch ${message.channel_id}`,
	);

	let template: Row<"templates"> | null = null;
	if (message.send_mode === "template") {
		if (!message.template_name) {
			throw new Error("template_name_required");
		}

		const templateResult = await admin
			.from("templates")
			.select("*")
			.eq("workspace_id", job.workspace_id)
			.eq("name", message.template_name)
			.order("updated_at", { ascending: false })
			.limit(1)
			.maybeSingle();

		template = expectData(
			templateResult.data,
			templateResult.error,
			`load template for dispatch ${message.template_name}`,
		);
	}

	return {
		message,
		conversation,
		contact,
		channel,
		template,
	};
};

const dispatchMessageViaMetaInSupabase = async (
	admin: SupabaseClient<Database>,
	job: Row<"outbox_jobs">,
) => {
	const env = keys();
	// Use job.workspace_id for multi-tenant isolation — never use env-var workspace (BORD-152)
	if (!job.workspace_id) {
		await failMessageDispatchInSupabase(admin, job, "missing_workspace_id");
		return;
	}
	const workspace = (
		await admin
			.from("workspaces")
			.select("id, slug, name, locale, timezone, metadata")
			.eq("id", job.workspace_id)
			.single()
	).data!;
	if (!workspace) {
		await failMessageDispatchInSupabase(admin, job, "workspace_not_found");
		return;
	}
	const accessToken = await readWorkspaceSecret({
		workspaceId: workspace.id,
		kind: "meta-access-token",
		fallbackValue: env.WHATSAPP_META_ACCESS_TOKEN,
	});
	if (!accessToken) {
		await failMessageDispatchInSupabase(admin, job, "meta_credentials_missing");
		throw new Error("Meta access token is not configured");
	}

	const { message, conversation, contact, channel, template } =
		await loadMessageDispatchContext(admin, job);

	if (!channel.is_active) {
		await failMessageDispatchInSupabase(admin, job, "channel_inactive");
		throw new Error(`channel ${channel.id} is inactive`);
	}

	if (contact.subscriber_status === "unsubscribed") {
		await failMessageDispatchInSupabase(admin, job, "contact_unsubscribed");
		throw new Error(`contact ${contact.id} is unsubscribed`);
	}

	if (
		message.send_mode !== "template" &&
		conversation.service_window_state !== "open"
	) {
		await failMessageDispatchInSupabase(admin, job, "service_window_closed");
		throw new Error(
			`conversation ${conversation.id} is not eligible for freeform sends`,
		);
	}

	if (message.send_mode === "template") {
		if (!template) {
			await failMessageDispatchInSupabase(admin, job, "template_not_found");
			throw new Error(`template ${message.template_name} was not found`);
		}

		if (template.status !== "approved") {
			await failMessageDispatchInSupabase(admin, job, "template_not_approved");
			throw new Error(
				`template ${template.name} is not approved for send (${template.status})`,
			);
		}
	}

	const recipient = contact.wa_id ?? contact.phone_e164;
	const messagePayload =
		typeof message.payload === "object" &&
		message.payload !== null &&
		!Array.isArray(message.payload)
			? (message.payload as Record<string, unknown>)
			: {};

	const resolvedSendMode =
		message.send_mode === "template"
			? ("template" as const)
			: message.send_mode === "media"
				? ("media" as const)
				: message.send_mode === "interactive"
					? ("interactive" as const)
					: ("freeform" as const);

	const payload = buildMetaSendPayload({
		to: recipient,
		body: message.body,
		sendMode: resolvedSendMode,
		templateName:
			template?.meta_template_id ??
			template?.name ??
			message.template_name ??
			undefined,
		templateLanguage: template?.locale,
		...(resolvedSendMode === "media"
			? {
					mediaUrl:
						typeof messagePayload.mediaUrl === "string"
							? messagePayload.mediaUrl
							: undefined,
					mediaType:
						typeof messagePayload.mediaType === "string"
							? (messagePayload.mediaType as
									| "image"
									| "video"
									| "document"
									| "audio")
							: undefined,
					mediaCaption:
						typeof messagePayload.mediaCaption === "string"
							? messagePayload.mediaCaption
							: undefined,
					mediaFilename:
						typeof messagePayload.mediaFilename === "string"
							? messagePayload.mediaFilename
							: undefined,
				}
			: {}),
		...(resolvedSendMode === "interactive"
			? {
					interactiveType:
						typeof messagePayload.interactiveType === "string"
							? (messagePayload.interactiveType as "button" | "list")
							: undefined,
					interactiveBody:
						typeof messagePayload.interactiveBody === "string"
							? messagePayload.interactiveBody
							: undefined,
					interactiveHeader:
						typeof messagePayload.interactiveHeader === "object" &&
						messagePayload.interactiveHeader !== null
							? (messagePayload.interactiveHeader as import("@repo/whatsapp").InteractiveHeader)
							: undefined,
					interactiveFooter:
						typeof messagePayload.interactiveFooter === "object" &&
						messagePayload.interactiveFooter !== null
							? (messagePayload.interactiveFooter as import("@repo/whatsapp").InteractiveFooter)
							: undefined,
					interactiveButtons: Array.isArray(messagePayload.interactiveButtons)
						? (messagePayload.interactiveButtons as readonly {
								readonly id: string;
								readonly title: string;
							}[])
						: undefined,
					interactiveListSections: Array.isArray(
						messagePayload.interactiveListSections,
					)
						? (messagePayload.interactiveListSections as readonly import("@repo/whatsapp").InteractiveListSection[])
						: undefined,
					interactiveListButtonLabel:
						typeof messagePayload.interactiveListButtonLabel === "string"
							? messagePayload.interactiveListButtonLabel
							: undefined,
				}
			: {}),
	});
	const apiVersion = resolveEffectiveProviderApiVersion(env);
	const endpoint = `https://graph.facebook.com/${apiVersion}/${channel.phone_number_id}/messages`;

	await insertMessageEvent(admin, {
		workspaceId: job.workspace_id,
		messageId: message.id,
		eventType: "provider.dispatch_requested",
		providerEventId: `${job.id}:dispatch_requested`,
		payload: toJson(payload),
	});

	const response = await fetch(endpoint, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${accessToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify(payload),
	});

	const rawResponse = (await response.json().catch(() => null)) as unknown;
	const parsedResponse = parseMetaSendResponse(rawResponse);

	if (!response.ok || !parsedResponse) {
		const responseRecord =
			typeof rawResponse === "object" &&
			rawResponse !== null &&
			!Array.isArray(rawResponse)
				? (rawResponse as Record<string, unknown>)
				: null;
		const errorRecord =
			responseRecord &&
			typeof responseRecord.error === "object" &&
			responseRecord.error !== null &&
			!Array.isArray(responseRecord.error)
				? (responseRecord.error as Record<string, unknown>)
				: null;
		const metaErrorCode =
			typeof errorRecord?.code === "number" ? errorRecord.code : null;
		const providerReason = metaErrorCode
			? `meta_${metaErrorCode}`
			: "meta_dispatch_failed";

		// BORD-291: Tag rate-limit errors so the worker can apply backoff
		// instead of permanently failing the job.
		if (metaErrorCode === 131056 || metaErrorCode === 131042) {
			const err = new Error(
				`Meta rate limit (${metaErrorCode}): ${typeof errorRecord?.message === "string" ? errorRecord.message : response.statusText}`,
			) as Error & { metaRateLimitCode: number };
			err.metaRateLimitCode = metaErrorCode;
			throw err;
		}

		await failMessageDispatchInSupabase(admin, job, providerReason);
		throw new Error(
			`Meta dispatch failed: ${typeof errorRecord?.message === "string" ? errorRecord.message : response.statusText}`,
		);
	}

	const providerMessage = parsedResponse.messages[0];
	const acceptedStatus = mapProviderMessageStatus(
		providerMessage.message_status ?? "accepted",
	);
	const updateResult = await admin
		.from("messages")
		.update({
			provider_message_id: providerMessage.id,
			status: acceptedStatus,
			error_code: null,
			payload: mergeMessagePayload(message.payload, {
				dispatchRequest: toJson(payload),
				dispatchResponse: toJson(rawResponse),
				lastProviderStatus: providerMessage.message_status ?? "accepted",
			}),
		})
		.eq("id", message.id)
		.select("*")
		.single();

	const updatedMessage = expectData(
		updateResult.data,
		updateResult.error,
		`update message after dispatch ${message.id}`,
	);

	await insertMessageEvent(admin, {
		workspaceId: job.workspace_id,
		messageId: message.id,
		eventType: "provider.dispatch_accepted",
		providerEventId: providerMessage.id,
		payload: toJson(rawResponse),
	});
	await insertAuditLog(admin, {
		workspaceId: job.workspace_id,
		actorType: "system",
		action: "message.dispatched",
		entityType: "message",
		entityId: message.id,
		summary: `Dispatched outbound ${message.send_mode} message ${message.id} to Meta.`,
	});

	return {
		message: updatedMessage,
		providerMessageId: providerMessage.id,
		providerStatus: acceptedStatus,
	};
};

export const executeOutboxJobInSupabase = async (
	admin: SupabaseClient<Database>,
	jobId: string,
): Promise<{
	readonly jobType: string;
	readonly summary: string;
}> => {
	const jobResult = await admin
		.from("outbox_jobs")
		.select("*")
		.eq("id", jobId)
		.maybeSingle();

	if (jobResult.error) {
		throw new Error(`load outbox job ${jobId}: ${jobResult.error.message}`);
	}

	const job = jobResult.data;
	if (!job) {
		throw new Error(`outbox job ${jobId} not found`);
	}

	const payload = extractPayloadRecord(job.payload);

	if (job.job_type === "process_webhook_event") {
		const webhookEventId =
			typeof payload?.webhookEventId === "string"
				? payload.webhookEventId
				: null;

		if (!webhookEventId) {
			throw new Error(`outbox job ${jobId} is missing webhookEventId`);
		}

		const result = await processStoredWebhookEventInSupabase(
			admin,
			webhookEventId,
		);

		return {
			jobType: job.job_type,
			summary: `processed ${result.processedMessages} messages, ${result.processedStatuses} statuses, and ${result.processedAccountAlerts} account alerts`,
		};
	}

	if (job.job_type === "webhook.replay") {
		const webhookDeliveryId =
			typeof payload?.webhookDeliveryId === "string"
				? payload.webhookDeliveryId
				: null;

		if (!webhookDeliveryId) {
			throw new Error(`outbox job ${jobId} is missing webhookDeliveryId`);
		}

		const result = await processStoredWebhookEventInSupabase(
			admin,
			webhookDeliveryId,
		);

		return {
			jobType: job.job_type,
			summary: `replayed ${result.processedMessages} messages, ${result.processedStatuses} statuses, and ${result.processedAccountAlerts} account alerts`,
		};
	}

	if (job.job_type === "message.dispatch") {
		const result = await dispatchMessageViaMetaInSupabase(admin, job);
		if (!result) {
			return { jobType: job.job_type, summary: "dispatch failed" };
		}
		return {
			jobType: job.job_type,
			summary: `dispatched message ${result.message.id} as ${result.providerMessageId} (${result.providerStatus})`,
		};
	}

	if (
		job.job_type === "journey_trigger" ||
		job.job_type === "journey.trigger.legacy"
	) {
		// Stub handler: acknowledge journey trigger jobs without crashing the worker.
		// A full journey engine integration should replace this body.
		const contactId =
			typeof payload?.contactId === "string" ? payload.contactId : null;
		const journeyId =
			typeof payload?.journeyId === "string" ? payload.journeyId : null;
		console.info(
			`[executeOutboxJob] journey trigger stub: job=${jobId} type=${job.job_type} contactId=${contactId} journeyId=${journeyId}`,
		);
		await insertAuditLog(admin, {
			workspaceId: job.workspace_id,
			actorType: "system",
			action: "journey_triggered",
			entityType: "outbox_job",
			entityId: jobId,
			summary: `Journey trigger acknowledged for job ${jobId} (${job.job_type}). contactId=${contactId ?? "unknown"} journeyId=${journeyId ?? "unknown"}.`,
		});
		return {
			jobType: job.job_type,
			summary: `journey trigger acknowledged for job ${jobId}`,
		};
	}

	if (job.job_type === "emarsys.event.process") {
		const eventType =
			typeof payload?.eventType === "string" ? payload.eventType : "unknown";
		const contactId =
			typeof payload?.contactId === "string" ? payload.contactId : null;
		const externalId =
			typeof payload?.externalId === "string" ? payload.externalId : null;
		console.info(
			`[executeOutboxJob] emarsys event process: job=${jobId} eventType=${eventType} contactId=${contactId}`,
		);
		// Log the full emarsys payload to audit_logs for traceability
		// Use job.workspace_id directly instead of resolveWorkspaceContext
		const workspaceId = job.workspace_id;
		const auditInsert: TablesInsert<"audit_logs"> = {
			workspace_id: workspaceId,
			actor_type: "integration",
			action: "emarsys.event.process",
			entity_type: "outbox_job",
			entity_id: jobId,
			before_state: null,
			after_state: job.payload ?? null,
			metadata: {
				summary: `Emarsys event processed for job ${jobId}. eventType=${eventType}${contactId ? ` contactId=${contactId}` : ""}${externalId ? ` externalId=${externalId}` : ""}`,
			},
		};
		const auditResult = await admin.from("audit_logs").insert(auditInsert);
		if (auditResult.error) {
			console.warn(
				`[executeOutboxJob] failed to insert audit log for emarsys event job ${jobId}: ${auditResult.error.message}`,
			);
		}
		return {
			jobType: job.job_type,
			summary: `emarsys event processed for job ${jobId} eventType=${eventType}`,
		};
	}

	if (job.job_type === "template.sync") {
		console.info(`[executeOutboxJob] template sync: job=${jobId}`);
		const syncResult = await syncTemplatesFromMetaInSupabase(
			admin,
			job.workspace_id,
		);
		return {
			jobType: job.job_type,
			summary: `template sync: added=${syncResult.added} updated=${syncResult.updated} unchanged=${syncResult.unchanged} total=${syncResult.total}`,
		};
	}

	if (job.job_type === "agent.run") {
		const agentConfigRaw =
			typeof payload?.agentConfig === "object" && payload.agentConfig
				? (payload.agentConfig as Record<string, unknown>)
				: null;
		const conversationId =
			typeof payload?.conversationId === "string"
				? payload.conversationId
				: null;
		const payloadAgentId =
			typeof payload?.agentId === "string" ? payload.agentId : null;
		const payloadMessageId =
			typeof payload?.messageId === "string" ? payload.messageId : null;
		const payloadMode =
			payload?.mode === "auto_send" || payload?.mode === "draft"
				? (payload.mode as "auto_send" | "draft")
				: null;
		const triggerSource =
			typeof payload?.triggerSource === "string" ? payload.triggerSource : null;

		if (!conversationId || (!agentConfigRaw && !payloadAgentId)) {
			throw new Error(
				`agent.run job ${jobId} missing agentConfig/agentId or conversationId`,
			);
		}

		// Load conversation to get workspace context
		const convResult = await admin
			.from("conversations")
			.select(
				"id, workspace_id, channel_id, contact_id, service_window_state, service_window_closes_at",
			)
			.eq("id", conversationId)
			.maybeSingle();

		if (convResult.error || !convResult.data) {
			throw new Error(
				`agent.run job ${jobId}: conversation not found — ${convResult.error?.message ?? "missing"}`,
			);
		}

		const conversation = convResult.data;

		// BORD-192: when triggered by agentId, hydrate config from ai_agents row.
		let agentConfig: Record<string, unknown> | null = agentConfigRaw;
		if (!agentConfig && payloadAgentId) {
			// biome-ignore lint/suspicious/noExplicitAny: ai_agents not yet in generated types
			const agentRow = await (admin as any)
				.from("ai_agents")
				.select(
					"id, name, provider, model, system_prompt, temperature, max_tokens, tools, use_case, is_active",
				)
				.eq("id", payloadAgentId)
				.eq("workspace_id", conversation.workspace_id)
				.maybeSingle();

			if (agentRow?.error || !agentRow?.data) {
				throw new Error(
					`agent.run job ${jobId}: agent ${payloadAgentId} not found — ${agentRow?.error?.message ?? "missing"}`,
				);
			}
			if (agentRow.data.is_active === false) {
				console.warn(
					`[agent.run] agent ${payloadAgentId} is inactive — skipping job ${jobId}`,
				);
				return {
					jobType: job.job_type,
					summary: `agent.run skipped: agent ${payloadAgentId} inactive`,
				};
			}
			agentConfig = {
				id: agentRow.data.id,
				name: agentRow.data.name,
				provider: agentRow.data.provider,
				model: agentRow.data.model,
				systemPrompt: agentRow.data.system_prompt,
				temperature: agentRow.data.temperature,
				maxTokens: agentRow.data.max_tokens,
				tools: agentRow.data.tools,
			};
		}

		if (!agentConfig) {
			throw new Error(`agent.run job ${jobId}: unable to resolve agent config`);
		}

		// Load recent messages for the conversation
		const msgsResult = await admin
			.from("messages")
			.select("id, direction, body, created_at")
			.eq("conversation_id", conversationId)
			.order("created_at", { ascending: false })
			.limit(20);

		if (msgsResult.error) {
			throw new Error(`Failed to load messages: ${msgsResult.error.message}`);
		}

		const conversationMessages = (msgsResult.data ?? []).reverse().map((m) => ({
			id: m.id,
			role: (m.direction === "outbound" || m.direction === "system"
				? "assistant"
				: "user") as "user" | "assistant" | "system",
			content: m.body ?? "",
			createdAt: m.created_at,
		}));

		// Resolve agent config fields
		const agentName =
			typeof agentConfig.name === "string" ? agentConfig.name : "Margaret";
		const provider =
			agentConfig.provider === "openai" ||
			agentConfig.provider === "anthropic" ||
			agentConfig.provider === "openrouter"
				? agentConfig.provider
				: ("openrouter" as const);
		const model =
			typeof agentConfig.model === "string"
				? agentConfig.model
				: "openrouter/anthropic/claude-sonnet-4";
		const systemPrompt =
			typeof agentConfig.systemPrompt === "string"
				? agentConfig.systemPrompt
				: "";
		const temperature =
			typeof agentConfig.temperature === "number"
				? agentConfig.temperature
				: 0.7;
		const maxTokens =
			typeof agentConfig.maxTokens === "number" ? agentConfig.maxTokens : 1024;
		const sendMode =
			payloadMode === "auto_send"
				? "auto_send"
				: payloadMode === "draft"
					? "draft_only"
					: agentConfig.sendMode === "auto_send"
						? "auto_send"
						: "draft_only";

		// Resolve the API key for the agent's provider
		const secretKind =
			provider === "openai"
				? "openai-api-key"
				: provider === "anthropic"
					? "anthropic-api-key"
					: "openrouter-api-key";

		const apiKey = await readWorkspaceSecret({
			workspaceId: conversation.workspace_id,
			kind: secretKind,
			fallbackValue:
				process.env[
					secretKind
						.toUpperCase()
						.replaceAll("-", "_") as keyof NodeJS.ProcessEnv
				],
		});

		if (!apiKey) {
			throw new Error(
				`agent.run job ${jobId}: no API key found for provider ${provider}`,
			);
		}

		// Execute the agent with execution tracking
		const agentIdStr = (
			typeof agentConfig.id === "string" ? agentConfig.id : jobId
		) as string;
		const { executeAgent } = await import("@repo/ai");

		const result = await executeAgent({
			agent: {
				id: agentIdStr,
				name: agentName,
				provider,
				model,
				systemPrompt,
				temperature,
				maxTokens,
				tools: Array.isArray(agentConfig.tools)
					? (agentConfig.tools as import("@repo/ai").AgentToolDef[])
					: [],
				mcpServers: [],
				useCase: "customer_response",
				isActive: true,
				sendMode,
			},
			workspaceId: conversation.workspace_id,
			conversationId,
			messages: conversationMessages,
			apiKey,
			tracking: {
				onStart: async (executionId: string) => {
					try {
						// biome-ignore lint/suspicious/noExplicitAny: ai_agent_executions not yet in generated types
						await (admin as any).from("ai_agent_executions").insert({
							id: executionId,
							workspace_id: conversation.workspace_id,
							agent_id: agentIdStr,
							conversation_id: conversationId,
							trigger_type: "inbound_message",
							status: "running",
						});
					} catch {
						// Non-critical — tracking insert failure should not block execution
					}
				},
			onComplete: async (executionId, agentResult) => {
				try {
					// biome-ignore lint/suspicious/noExplicitAny: ai_agent_executions not yet in generated types
					await (admin as any)
						.from("ai_agent_executions")
						.update({
							status: "completed",
							input_tokens: agentResult.usage.promptTokens,
							output_tokens: agentResult.usage.completionTokens,
							tool_calls: agentResult.toolCalls.map((tc) => ({
								name: tc.name,
								args: tc.args,
								result: tc.result,
								duration_ms: tc.durationMs,
							})),
							result: agentResult.text,
							duration_ms: agentResult.durationMs,
						})
						.eq("id", executionId);
				} catch {
					// Non-critical
				}

				// BORD-219: Record LLM usage telemetry (fail-open)
				try {
					const { recordLlmUsage } = await import("@repo/ai");
					const modelRef =
						typeof model === "string" && typeof provider === "string"
							? `${provider}/${model}`
							: String(model ?? "unknown");
					await recordLlmUsage(
						{
							workspaceId: conversation.workspace_id,
							source: "agent_customer",
							agentId: agentIdStr,
							conversationId,
							provider: String(provider ?? "unknown"),
							model: modelRef,
							requestId: executionId,
						},
						{
							inputTokens: agentResult.usage.promptTokens,
							outputTokens: agentResult.usage.completionTokens,
							totalTokens: agentResult.usage.totalTokens,
							durationMs: agentResult.durationMs,
						},
						"success",
					);
				} catch {
					// Fail-open: telemetry errors must never block the agent pipeline
				}
			},
				onFailure: async (executionId, error, durationMs) => {
					try {
						// biome-ignore lint/suspicious/noExplicitAny: ai_agent_executions not yet in generated types
						await (admin as any)
							.from("ai_agent_executions")
							.update({
								status: "failed",
								error,
								duration_ms: durationMs,
							})
							.eq("id", executionId);
					} catch {
						// Non-critical
					}
				},
			},
		});

		// BORD-192: post-execute policy — handoff, confidence, opt-out, service window.
		// The executor returns `text`, `toolCalls`, `usage`, `finishReason`, `durationMs`.
		// `confidence` and `handoff` are optional forward-compat fields the executor may
		// expose in the future — read them defensively here.
		const resultRecord = result as unknown as Record<string, unknown>;
		const handoff = resultRecord.handoff === true;
		const confidence =
			typeof resultRecord.confidence === "number"
				? resultRecord.confidence
				: undefined;

		// Naive handoff heuristic: agent text explicitly indicates human handoff.
		const handoffKeywords = [
			"[handoff]",
			"[human]",
			"need a human",
			"transferring to a human",
		];
		const textLower = (result.text ?? "").toLowerCase();
		const heuristicHandoff = handoffKeywords.some((k) => textLower.includes(k));
		const needsHandoff = handoff || heuristicHandoff;

		// Load contact for opt-out check (BORD-193 partial landing: tolerate missing columns).
		const contactResult = await admin
			.from("contacts")
			.select("id, subscriber_status")
			.eq("id", conversation.contact_id)
			.maybeSingle();
		const contactRow = contactResult.data;
		const optedOut = contactRow?.subscriber_status === "unsubscribed";
		// TODO(BORD-193): if/when consent_state column lands, also gate on it here.

		// 24h WhatsApp service window check.
		const withinWindow = conversation.service_window_state === "open";

		const confidenceOk = confidence === undefined || confidence >= 0.5;
		const canAutoSend =
			sendMode === "auto_send" &&
			!needsHandoff &&
			confidenceOk &&
			!optedOut &&
			withinWindow;

		const createdAt = nowIso();
		let summary: string;
		let auditAction: string;
		let auditEntityId: string | null = null;

		if (needsHandoff) {
			// biome-ignore lint/suspicious/noExplicitAny: needs_human column may not be in generated types yet
			await (admin as any)
				.from("conversations")
				.update({ needs_human: true })
				.eq("id", conversationId);
		}

		if (canAutoSend) {
			// Auto-send path: append outbound message and queue dispatch.
			const insertResult = await admin
				.from("messages")
				.insert({
					workspace_id: conversation.workspace_id,
					conversation_id: conversationId,
					channel_id: conversation.channel_id,
					contact_id: conversation.contact_id,
					client_message_id: randomUUID(),
					direction: "outbound",
					status: "queued",
					send_mode: "freeform",
					author_label: agentName,
					body: result.text,
					payload: {
						body: result.text,
						sendMode: "freeform",
						agentId: agentConfig.id,
						agentName,
						triggerSource,
						autoReplyMode: payloadMode ?? sendMode,
					} as unknown as Json,
				})
				.select("id")
				.single();

			if (insertResult.error) {
				throw new Error(
					`agent.run: failed to insert message — ${insertResult.error.message}`,
				);
			}

			await admin
				.from("conversations")
				.update({ last_message_at: createdAt })
				.eq("id", conversationId);

			await queueOutboxJobInSupabase(
				admin,
				{
					jobType: "message.dispatch",
					priority: 80,
					dedupeKey: `${conversationId}:${insertResult.data.id}`,
					payload: {
						body: result.text,
						conversationId,
						messageId: insertResult.data.id,
						sendMode: "freeform",
					},
				},
				job.workspace_id,
			);

			auditEntityId = insertResult.data.id;
			auditAction = "agent_executed";
			summary = `Agent ${agentName} auto-sent reply for conversation ${conversationId}`;
		} else {
			// Draft path: insert into message_drafts for human review.
			const draftReason = needsHandoff
				? "handoff"
				: optedOut
					? "opted_out"
					: !withinWindow
						? "service_window_closed"
						: !confidenceOk
							? "low_confidence"
							: "draft_mode";

			// biome-ignore lint/suspicious/noExplicitAny: message_drafts not yet in generated types
			const draftInsert = await (admin as any)
				.from("message_drafts")
				.insert({
					workspace_id: conversation.workspace_id,
					conversation_id: conversationId,
					source: "ai_agent",
					agent_id: agentConfig.id,
					content: result.text,
					status: "pending",
					metadata: {
						reason: draftReason,
						triggerSource,
						inboundMessageId: payloadMessageId,
						confidence,
						handoff: needsHandoff,
						originalMode:
							payloadMode ?? (sendMode === "auto_send" ? "auto_send" : "draft"),
					} as unknown as Json,
				})
				.select("id")
				.single();

			if (draftInsert?.error) {
				throw new Error(
					`agent.run: failed to insert draft — ${draftInsert.error.message}`,
				);
			}

			auditEntityId =
				typeof draftInsert?.data?.id === "string" ? draftInsert.data.id : null;
			auditAction = "agent_draft_created";
			summary = `Agent ${agentName} proposed draft for conversation ${conversationId} (reason=${draftReason})`;
		}

		await insertAuditLog(admin, {
			workspaceId: conversation.workspace_id,
			actorType: "system",
			action: auditAction,
			entityType: canAutoSend ? "message" : "message_draft",
			entityId: auditEntityId ?? conversationId,
			summary,
		});

		return {
			jobType: job.job_type,
			summary,
		};
	}

	if (job.job_type === "campaign.dispatch") {
		const campaignId =
			typeof payload?.campaignId === "string" ? payload.campaignId : null;
		if (!campaignId)
			throw new Error(`campaign.dispatch job ${jobId} missing campaignId`);
		const result = await dispatchCampaignInSupabase(
			admin,
			campaignId,
			job.workspace_id,
		);
		return {
			jobType: job.job_type,
			summary: `campaign dispatch: dispatched=${result.dispatched} failed=${result.failed} skipped=${result.skipped} total=${result.total}`,
		};
	}

	throw new Error(`unsupported outbox job type: ${job.job_type}`);
};

export const ingestMetaWebhookInSupabase = async (
	admin: SupabaseClient<Database>,
	input: RecordWebhookEventInput,
): Promise<{
	readonly accepted: boolean;
	readonly mode: "supabase";
	readonly duplicate: boolean;
	readonly webhookEventId: string;
	readonly processedMessages: number;
	readonly processedStatuses: number;
	readonly processedAccountAlerts: number;
	readonly receivedAt: string;
}> => {
	const existing = await findExistingWebhookEvent(admin, input);
	const row = existing ?? (await recordWebhookEventRowInSupabase(admin, input));
	const payload = extractPayloadRecord(row.payload);
	const parsedPayload = webhookEnvelopeSchema.safeParse(payload);
	const normalized = parsedPayload.success
		? extractMetaWebhookSignals(parsedPayload.data)
		: {
				messages: [],
				statuses: [],
				accountAlerts: [],
			};

	return {
		accepted: true,
		mode: "supabase",
		duplicate: Boolean(existing),
		webhookEventId: row.id,
		processedMessages: normalized.messages.length,
		processedStatuses: normalized.statuses.length,
		processedAccountAlerts: normalized.accountAlerts.length,
		receivedAt: row.received_at,
	};
};

/**
 * BORD-45: Replay a webhook delivery, with workspace-scoping validation.
 * When workspaceId is provided the function verifies the webhook event
 * belongs to that workspace before replaying. This prevents cross-workspace
 * replay in multi-tenant scenarios.
 */
export const replayWebhookDeliveryInSupabase = async (
	admin: SupabaseClient<Database>,
	webhookDeliveryId: string,
	workspaceId: string,
): Promise<{
	readonly delivery: WebhookDelivery;
	readonly job: OutboxJob;
} | null> => {
	const currentResult = await admin
		.from("webhook_events")
		.select("*")
		.eq("id", webhookDeliveryId)
		.maybeSingle();

	if (currentResult.error) {
		throw new Error(`load webhook for replay: ${currentResult.error.message}`);
	}

	const current = currentResult.data;
	if (!current) {
		return null;
	}

	// Verify the webhook event belongs to the caller's workspace
	if (current.workspace_id && current.workspace_id !== workspaceId) {
		console.warn(
			`[replay] workspace scope violation: webhook ${webhookDeliveryId} belongs to workspace ${current.workspace_id}, caller workspace ${workspaceId}`,
		);
		return null;
	}

	const updateResult = await admin
		.from("webhook_events")
		.update({
			attempt_count: current.attempt_count + 1,
			processing_status: "queued",
			last_error: null,
			processed_at: null,
			dead_letter_at: null,
		})
		.eq("id", current.id)
		.select("*")
		.single();
	const row = expectData(
		updateResult.data,
		updateResult.error,
		"replay webhook",
	);
	const job = await queueOutboxJobInSupabase(
		admin,
		{
			jobType: "webhook.replay",
			dedupeKey: `replay:${webhookDeliveryId}:${row.attempt_count}`,
			priority: 10,
			payload: {
				webhookDeliveryId,
			},
		},
		workspaceId,
	);
	await insertAuditLog(admin, {
		workspaceId: row.workspace_id as string,
		actorType: "operator",
		action: "webhook.replayed",
		entityType: "webhook_delivery",
		entityId: row.id,
		summary: `Queued replay for webhook delivery ${webhookDeliveryId}.`,
	});

	return {
		delivery: mapWebhookRow(row),
		job,
	};
};

export const replayWebhookEventInSupabase = async (
	admin: SupabaseClient<Database>,
	webhookId: string,
	workspaceId: string,
): Promise<{
	readonly replayedFromId: string;
	readonly webhookEvent: WebhookDelivery;
	readonly outboxJob: OutboxJob;
} | null> => {
	const replay = await replayWebhookDeliveryInSupabase(
		admin,
		webhookId,
		workspaceId,
	);
	if (!replay) {
		return null;
	}

	return {
		replayedFromId: webhookId,
		webhookEvent: replay.delivery,
		outboxJob: replay.job,
	};
};

// ---------------------------------------------------------------------------
// API key management
// ---------------------------------------------------------------------------

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { ApiKey, ApiKeyCreateResult, ApiKeyScope } from "@repo/domain";

const generateApiKey = (): string => {
	const randomPart = randomBytes(16).toString("hex"); // 32 hex chars
	return `sk_live_${randomPart}`;
};

const hashApiKey = (fullKey: string): string =>
	createHash("sha256").update(fullKey).digest("hex");

interface ApiKeyRow {
	id: string;
	workspace_id: string;
	name: string;
	key_prefix: string;
	key_hash: string;
	scope: string;
	last_used_at: string | null;
	expires_at: string | null;
	revoked_at: string | null;
	created_at: string;
	created_by: string;
}

const mapApiKeyRow = (row: ApiKeyRow): ApiKey => ({
	id: row.id,
	workspaceId: row.workspace_id,
	name: row.name,
	keyPrefix: row.key_prefix,
	scope: row.scope as ApiKeyScope,
	lastUsedAt: row.last_used_at ?? undefined,
	expiresAt: row.expires_at ?? undefined,
	revokedAt: row.revoked_at ?? undefined,
	createdAt: row.created_at,
	createdBy: row.created_by,
});
/**
 * ========== API KEY MANAGEMENT ==========
 */

const apiKeysTable = (admin: SupabaseClient<Database>) =>
	admin.from("api_keys");

export const createApiKeyInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly name: string;
		readonly scope: ApiKeyScope;
		readonly createdBy: string;
		readonly expiresAt?: string;
	},
): Promise<ApiKeyCreateResult> => {
	const fullKey = generateApiKey();
	const keyHash = hashApiKey(fullKey);
	const keyPrefix = fullKey.slice(0, 16); // "sk_live_" + first 8 hex chars

	const { data, error } = await apiKeysTable(admin)
		.insert({
			workspace_id: input.workspaceId,
			name: input.name,
			key_prefix: keyPrefix,
			key_hash: keyHash,
			scope: input.scope,
			created_by: input.createdBy,
			expires_at: input.expiresAt ?? null,
		})
		.select()
		.single();

	if (error || !data) {
		throw new Error(
			`Failed to create API key: ${(error as Error | null)?.message ?? "unknown"}`,
		);
	}

	// BORD-158: Audit log for API key creation
	await writeAuditLogInSupabase(admin, {
		workspaceId: input.workspaceId,
		actorId: input.createdBy,
		action: "api_key.create",
		resourceType: "api_key",
		resourceId: (data as ApiKeyRow).id,
		details: {
			name: input.name,
			scope: input.scope,
		},
	});

	return {
		key: mapApiKeyRow(data as ApiKeyRow),
		fullKey,
	};
};

export const listApiKeysFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<ApiKey[]> => {
	const { data, error } = await apiKeysTable(admin)
		.select("*")
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: false });

	if (error) {
		throw new Error(`Failed to list API keys: ${(error as Error).message}`);
	}

	return ((data ?? []) as ApiKeyRow[]).map(mapApiKeyRow);
};

export const revokeApiKeyInSupabase = async (
	admin: SupabaseClient<Database>,
	keyId: string,
	workspaceId: string,
): Promise<ApiKey> => {
	const { data, error } = await apiKeysTable(admin)
		.update({ revoked_at: nowIso() })
		.eq("id", keyId)
		.eq("workspace_id", workspaceId)
		.select()
		.single();

	if (error || !data) {
		throw new Error(
			`Failed to revoke API key: ${(error as Error | null)?.message ?? "not found"}`,
		);
	}

	// BORD-158: Audit log for API key revocation
	await writeAuditLogInSupabase(admin, {
		workspaceId,
		action: "api_key.revoke",
		resourceType: "api_key",
		resourceId: keyId,
		details: {
			keyPrefix: (data as ApiKeyRow).key_prefix,
		},
	});

	return mapApiKeyRow(data as ApiKeyRow);
};

export const deleteApiKeyFromSupabase = async (
	admin: SupabaseClient<Database>,
	keyId: string,
	workspaceId: string,
): Promise<void> => {
	const { error } = await apiKeysTable(admin)
		.delete()
		.eq("id", keyId)
		.eq("workspace_id", workspaceId);

	if (error) {
		throw new Error(`Failed to delete API key: ${(error as Error).message}`);
	}
};

export const validateApiKeyInSupabase = async (
	admin: SupabaseClient<Database>,
	fullKey: string,
): Promise<ApiKey | null> => {
	const keyPrefix = fullKey.slice(0, 16); // "sk_live_" + first 8 hex chars
	const keyHash = hashApiKey(fullKey);

	// Timing-safe lookup: query by key_prefix first (narrow result set),
	// then verify the full hash with timingSafeEqual in application code.
	// This prevents timing attacks that could leak the key hash through
	// response-time analysis on the DB equality check.
	const { data, error } = await apiKeysTable(admin)
		.select("*")
		.eq("key_prefix", keyPrefix);

	if (error || !data || data.length === 0) {
		return null;
	}

	// Exactly one row should match a given key_prefix; if multiple rows
	// are returned (shouldn't happen in practice), check all of them.
	const row = data.find((r: ApiKeyRow) => {
		const a = Buffer.from(keyHash, "utf8");
		const b = Buffer.from(r.key_hash, "utf8");
		// Buffers must be equal length for timingSafeEqual
		if (a.length !== b.length) return false;
		return timingSafeEqual(a, b);
	}) as ApiKeyRow | undefined;

	if (!row) {
		return null;
	}

	// Check if revoked
	if (row.revoked_at) {
		return null;
	}

	// Check if expired
	if (row.expires_at && new Date(row.expires_at) < new Date()) {
		return null;
	}

	// Update last_used_at (fire-and-forget)
	void apiKeysTable(admin).update({ last_used_at: nowIso() }).eq("id", row.id);

	return mapApiKeyRow(row);
};

export type UsageStats = {
	messagesSentThisMonth: number;
	messagesSentLast30Days: number;
	outboxJobsSuccess: number;
	outboxJobsFailed: number;
	outboxJobsPending: number;
};

// ---------------------------------------------------------------------------
// GDPR: Contact data export and erasure
// ---------------------------------------------------------------------------

export type ContactDataExport = {
	exportedAt: string;
	contact: {
		id: string;
		phoneNumber: string | null;
		displayName: string | null;
		createdAt: string;
	};
	conversations: Array<{
		id: string;
		status: string | null;
		created_at: string;
		last_message_at: string | null;
	}>;
	messages: Array<{
		id: string;
		direction: string | null;
		body: string | null;
		created_at: string;
		delivery_status: string | null;
	}>;
};

/**
 * GDPR Article 15/20: Export all personal data for a contact.
 * Returns a structured JSON of all data held for this contact.
 */
export const exportContactDataFromSupabase = async (
	admin: SupabaseClient<Database>,
	contactId: string,
	workspaceId: string,
): Promise<ContactDataExport> => {
	// Verify contact belongs to workspace
	const { data: contact } = await admin
		.from("contacts")
		.select("*")
		.eq("id", contactId)
		.eq("workspace_id", workspaceId)
		.single();
	if (!contact) throw new Error("contact_not_found");

	// Get conversations
	const { data: conversations } = await admin
		.from("conversations")
		.select("id, status, created_at, last_message_at")
		.eq("contact_id", contactId)
		.eq("workspace_id", workspaceId);

	// Get messages
	const conversationIds = (conversations ?? []).map((c) => c.id);
	const { data: messages } =
		conversationIds.length > 0
			? await admin
					.from("messages")
					.select("id, direction, body, created_at, status")
					.in("conversation_id", conversationIds)
			: { data: [] };

	return {
		exportedAt: new Date().toISOString(),
		contact: {
			id: contact.id,
			phoneNumber: contact.phone_e164,
			displayName: contact.name,
			createdAt: contact.created_at,
		},
		conversations: (conversations ?? []).map((c) => ({
			id: c.id,
			status: c.status,
			created_at: c.created_at,
			last_message_at: c.last_message_at,
		})),
		messages: (messages ?? []).map((m) => ({
			id: m.id,
			direction: m.direction,
			body: m.body,
			created_at: m.created_at,
			delivery_status: m.status,
		})),
	};
};

/**
 * GDPR Article 17: Right to Erasure.
 * Soft-deletes the contact and anonymizes PII.
 * Hard cascade via FK to conversations/messages is handled by DB.
 */
export const eraseContactDataFromSupabase = async (
	admin: SupabaseClient<Database>,
	contactId: string,
	workspaceId: string,
	requestedBy: string,
): Promise<void> => {
	// Verify ownership
	const { data: contact } = await admin
		.from("contacts")
		.select("id")
		.eq("id", contactId)
		.eq("workspace_id", workspaceId)
		.single();
	if (!contact) throw new Error("contact_not_found");

	const now = new Date().toISOString();

	// Anonymize PII in place (keep record for audit, remove identifying data)
	// The new GDPR columns (deleted_at, deletion_requested_at, deletion_reason)
	// are added by migration 20260415000000_data_retention.sql and are not yet
	// reflected in the generated types, so we cast through unknown for those fields.
	const contactUpdate = {
		phone_e164: `ERASED_${contactId.slice(0, 8)}`,
		name: "Erased Contact",
		deleted_at: now,
		deletion_requested_at: now,
		deletion_reason: `GDPR erasure requested by operator ${requestedBy}`,
	} as unknown as TablesUpdate<"contacts">;
	await admin.from("contacts").update(contactUpdate).eq("id", contactId);

	// Anonymize message bodies — get conversation IDs first
	const { data: convs } = await admin
		.from("conversations")
		.select("id")
		.eq("contact_id", contactId);

	if (convs && convs.length > 0) {
		const convIds = convs.map((c) => c.id);
		await admin
			.from("messages")
			.update({ body: "[Content erased per GDPR Art.17]" })
			.in("conversation_id", convIds);
	}

	// Audit log
	await admin.from("audit_logs").insert({
		workspace_id: workspaceId,
		actor_user_id: requestedBy,
		actor_type: "operator",
		action: "contact.gdpr_erasure",
		entity_type: "contact",
		entity_id: contactId,
		metadata: {
			reason: "gdpr_art17",
			summary: `GDPR Art.17 erasure for contact ${contactId} requested by operator ${requestedBy}`,
		},
	});
};

export const getUsageStatsFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<UsageStats> => {
	const now = new Date();
	const startOfMonth = new Date(
		now.getFullYear(),
		now.getMonth(),
		1,
	).toISOString();
	const thirtyDaysAgo = new Date(
		Date.now() - 30 * 24 * 60 * 60 * 1000,
	).toISOString();

	const monthlyQuery = admin
		.from("messages")
		.select("id", { count: "exact", head: true })
		.gte("created_at", startOfMonth)
		.eq("direction", "outbound")
		.eq("workspace_id", workspaceId);

	const last30Query = admin
		.from("messages")
		.select("id", { count: "exact", head: true })
		.gte("created_at", thirtyDaysAgo)
		.eq("direction", "outbound")
		.eq("workspace_id", workspaceId);

	const jobQuery = admin
		.from("outbox_jobs")
		.select("status")
		.limit(1000)
		.eq("workspace_id", workspaceId);

	const [monthlyMessages, last30Messages, jobStats] = await Promise.all([
		monthlyQuery,
		last30Query,
		jobQuery,
	]);

	const jobs = jobStats.data ?? [];
	return {
		messagesSentThisMonth: monthlyMessages.count ?? 0,
		messagesSentLast30Days: last30Messages.count ?? 0,
		outboxJobsSuccess: jobs.filter((j) => j.status === "completed").length,
		outboxJobsFailed: jobs.filter((j) => j.status === "failed").length,
		outboxJobsPending: jobs.filter((j) => j.status === "pending").length,
	};
};

// ---------------------------------------------------------------------------
// BORD-193: Consent ledger
// ---------------------------------------------------------------------------
export type ConsentEventType =
	| "opted_in"
	| "opted_out"
	| "reconfirmed"
	| "expired";
export type ConsentEventSource = "keyword" | "api" | "import" | "ui";
export type ConsentStateValue = "unknown" | "opted_in" | "opted_out";

export interface ConsentEventRecord {
	readonly id: string;
	readonly workspaceId: string;
	readonly contactId: string;
	readonly channelId: string | null;
	readonly eventType: ConsentEventType;
	readonly source: ConsentEventSource;
	readonly actor: string | null;
	readonly metadata: Record<string, unknown>;
	readonly createdAt: string;
}

const mapConsentEventRow = (row: {
	id: string;
	workspace_id: string;
	contact_id: string;
	channel_id: string | null;
	event_type: string;
	source: string;
	actor: string | null;
	metadata: Json;
	created_at: string;
}): ConsentEventRecord => ({
	id: row.id,
	workspaceId: row.workspace_id,
	contactId: row.contact_id,
	channelId: row.channel_id,
	eventType: row.event_type as ConsentEventType,
	source: row.source as ConsentEventSource,
	actor: row.actor,
	metadata:
		row.metadata &&
		typeof row.metadata === "object" &&
		!Array.isArray(row.metadata)
			? (row.metadata as Record<string, unknown>)
			: {},
	createdAt: row.created_at,
});

/**
 * Insert a row into consent_events. The AFTER-INSERT trigger keeps
 * contacts.consent_state in sync.
 *
 * NOTE: `consent_events` is not yet present in the generated Database types;
 * we use `(admin as any)` here. TODO: regenerate types.generated.ts.
 */
export const recordConsentEventInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
		readonly channelId?: string | null;
		readonly eventType: ConsentEventType;
		readonly source: ConsentEventSource;
		readonly actor?: string | null;
		readonly metadata?: Record<string, unknown>;
	},
): Promise<ConsentEventRecord> => {
	const row = {
		workspace_id: input.workspaceId,
		contact_id: input.contactId,
		channel_id: input.channelId ?? null,
		event_type: input.eventType,
		source: input.source,
		actor: input.actor ?? null,
		metadata: (input.metadata ?? {}) as Json,
	};

	// biome-ignore lint/suspicious/noExplicitAny: consent_events not yet in generated types
	const result = await (admin as any)
		.from("consent_events")
		.insert(row)
		.select("*")
		.single();

	if (result.error) {
		throw new Error(`insert consent_event: ${result.error.message}`);
	}

	return mapConsentEventRow(result.data);
};

/**
 * Return the latest consent_state for a contact, reading directly from
 * contacts.consent_state (maintained by the trigger).
 */
export const getConsentStateInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
	},
): Promise<ConsentStateValue> => {
	// biome-ignore lint/suspicious/noExplicitAny: consent_state column not yet in generated types
	const result = await (admin as any)
		.from("contacts")
		.select("consent_state")
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.contactId)
		.maybeSingle();

	if (result.error) {
		throw new Error(`getConsentState: ${result.error.message}`);
	}
	const value = result.data?.consent_state;
	if (value === "opted_in" || value === "opted_out") return value;
	return "unknown";
};

export const listConsentHistoryInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly contactId: string;
		readonly limit?: number;
	},
): Promise<readonly ConsentEventRecord[]> => {
	const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
	// biome-ignore lint/suspicious/noExplicitAny: consent_events not yet in generated types
	const result = await (admin as any)
		.from("consent_events")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("contact_id", input.contactId)
		.order("created_at", { ascending: false })
		.limit(limit);

	if (result.error) {
		throw new Error(`listConsentHistory: ${result.error.message}`);
	}
	// biome-ignore lint/suspicious/noExplicitAny: row is loosely typed due to (admin as any)
	return ((result.data ?? []) as any[]).map(mapConsentEventRow);
};

// ---------------------------------------------------------------------------
// Contact CRUD — create, update, delete (BORD-NEW-1/2/3)
// ---------------------------------------------------------------------------

export type ContactInput = {
	readonly displayName: string;
	readonly phoneE164: string;
	readonly tags?: readonly string[];
};

export type ContactPatch = {
	readonly displayName?: string;
	readonly phoneE164?: string;
	readonly tags?: readonly string[];
};

/**
 * Creates a new contact in the workspace.
 * Tags are stored as metadata.tags (string array) for simple operator-managed tags.
 */
export const createContactInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	input: ContactInput,
): Promise<Contact> => {
	const metadata: Record<string, unknown> = {};
	if (input.tags && input.tags.length > 0) {
		metadata.tags = input.tags;
	}
	const { data, error } = await (admin as any)
		.from("contacts")
		.insert({
			workspace_id: workspaceId,
			phone_e164: input.phoneE164,
			name: input.displayName,
			metadata,
			locale: "en",
		})
		.select("*")
		.single();
	if (error) {
		if (error.code === "23505") {
			throw new Error("contact_phone_duplicate");
		}
		throw new Error(`create contact: ${error.message}`);
	}
	return mapContactRow(data, []);
};

/**
 * Updates an existing contact. Only provided fields are changed.
 * Tags replace the full metadata.tags list.
 */
export const updateContactInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactId: string,
	patch: ContactPatch,
): Promise<Contact> => {
	// First fetch the current row to merge metadata
	const { data: existing, error: fetchError } = await admin
		.from("contacts")
		.select("*")
		.eq("id", contactId)
		.eq("workspace_id", workspaceId)
		.single();
	if (fetchError || !existing) {
		throw new Error("contact_not_found");
	}

	const currentMetadata =
		typeof existing.metadata === "object" && existing.metadata !== null
			? (existing.metadata as Record<string, unknown>)
			: {};
	const newMetadata = {
		...currentMetadata,
		...(patch.tags !== undefined ? { tags: patch.tags } : {}),
	};

	const updatePayload: {
		name?: string;
		phone_e164?: string;
		metadata?: Record<string, unknown>;
		updated_at?: string;
	} = { updated_at: new Date().toISOString(), metadata: newMetadata };
	if (patch.displayName !== undefined) updatePayload.name = patch.displayName;
	if (patch.phoneE164 !== undefined) updatePayload.phone_e164 = patch.phoneE164;

	const { data, error } = await (admin as any)
		.from("contacts")
		.update(updatePayload)
		.eq("id", contactId)
		.eq("workspace_id", workspaceId)
		.select("*")
		.single();
	if (error) {
		if (error.code === "23505") {
			throw new Error("contact_phone_duplicate");
		}
		throw new Error(`update contact: ${error.message}`);
	}
	return mapContactRow(data, []);
};

/**
 * Hard-deletes a contact by ID (workspace-scoped for security).
 * Note: this is distinct from GDPR erasure which anonymises rather than deletes.
 */
export const deleteContactInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactId: string,
): Promise<void> => {
	const { error } = await admin
		.from("contacts")
		.delete()
		.eq("id", contactId)
		.eq("workspace_id", workspaceId);
	if (error) {
		throw new Error(`delete contact: ${error.message}`);
	}
};

/**
 * Add or remove tag associations for contacts via the contact_tag_links table.
 * BORD-234: Used by the AI assistant tagContacts tool.
 */
export const tagContactsInSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	contactIds: readonly string[],
	tagIds: readonly string[],
	action: "add" | "remove",
): Promise<{ contactsAffected: number }> => {
	if (contactIds.length === 0 || tagIds.length === 0) {
		return { contactsAffected: 0 };
	}

	// Verify all contacts belong to the workspace
	const contactsResult = await admin
		.from("contacts")
		.select("id")
		.eq("workspace_id", workspaceId)
		.in("id", [...contactIds]);
	const validContactIds = new Set(
		(expectData(contactsResult.data, contactsResult.error, "tagContacts: verify contacts") ?? []).map(
			(c) => c.id,
		),
	);

	// Verify all tags belong to the workspace
	const tagsResult = await admin
		.from("tags")
		.select("id")
		.eq("workspace_id", workspaceId)
		.in("id", [...tagIds]);
	const validTagIds = new Set(
		(expectData(tagsResult.data, tagsResult.error, "tagContacts: verify tags") ?? []).map(
			(t) => t.id,
		),
	);

	const filteredContactIds = contactIds.filter((id) => validContactIds.has(id));
	const filteredTagIds = tagIds.filter((id) => validTagIds.has(id));

	if (filteredContactIds.length === 0 || filteredTagIds.length === 0) {
		return { contactsAffected: 0 };
	}

	if (action === "add") {
		// Build rows to insert, skipping duplicates
		const rows = filteredContactIds.flatMap((contactId) =>
			filteredTagIds.map((tagId) => ({
				contact_id: contactId,
				tag_id: tagId,
			})),
		);
		// Use upsert to handle potential duplicates gracefully
		const { error } = await admin
			.from("contact_tag_links")
			.upsert(rows, { onConflict: "contact_id,tag_id" });
		if (error) {
			throw new Error(`tagContacts add: ${error.message}`);
		}
	} else {
		// Remove: delete matching rows
		const { error } = await admin
			.from("contact_tag_links")
			.delete()
			.in("contact_id", filteredContactIds)
			.in("tag_id", filteredTagIds);
		if (error) {
			throw new Error(`tagContacts remove: ${error.message}`);
		}
	}

	return { contactsAffected: filteredContactIds.length };
};
