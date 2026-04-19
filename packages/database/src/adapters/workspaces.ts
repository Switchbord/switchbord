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
	WorkspaceSecretKind,
	WorkspaceMemberSummary,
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
} from "../../keys";
import type {
	Database,
	Json,
	RecordWebhookEventInput,
	Row,
	TablesInsert,
	TablesUpdate,
} from "../../types";
import {
	listWorkspaceSecretBindings,
	readWorkspaceSecret,
	storeWorkspaceSecret,
	updateWorkspaceSecretValidation,
} from "../vault-store";

import { addHours, expectData, extractPayloadRecord, nowIso, parseBoolean, parseIntegrationCategory, parseIntegrationStatus, parsePositiveNumber, parseString, resolveEffectiveProviderApiVersion, resolvePublicUrl, toJson } from "./shared";
import { insertAuditLog, writeAuditLogInSupabase } from "./messages";

// ─── WORKSPACES domain ───

export const normalizeEmail = (value: string) => value.trim().toLowerCase();


export const formatWorkspaceNameFromSlug = (slug: string) =>
	slug
		.split(/[-_\s]+/)
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");


export const defaultCustomerDataSettings = (
	workspace: Pick<WorkspaceContext, "slug">,
): CustomerDataSettings => ({
	retentionWindowDays: 365,
	exportCadence: "weekly",
	deletionRequestEmail: `privacy@${workspace.slug}.local`,
	piiAccess: "standard",
	allowCsvExports: true,
});


export const defaultBillingSettings = (
	workspace: Pick<WorkspaceContext, "slug" | "name">,
): BillingSettings => ({
	planName: "Internal migration",
	billingEmail: `finance@${workspace.slug}.local`,
	billingInterval: "monthly",
	invoiceReference: workspace.slug.toUpperCase(),
	purchaseOrderNumber: "",
	taxId: "",
});


export const defaultDeveloperIntegrations = (): readonly IntegrationInstall[] => [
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


export const workspaceSecretDescriptors: ReadonlyArray<{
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


export const resolveDeveloperEndpoints = (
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


export const buildCredentialStatus = (input: {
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


export const resolvePlatformCredentialStatuses = (): readonly CredentialStatus[] => {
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


export const resolveWorkspaceCredentialStatuses = async (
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


export const resolveOnboardingStatus = (input: {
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


export const readSettingsMetadata = async (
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


export const mergeWorkspaceMetadata = (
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


export const _readWorkspaceMembership = async (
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


export const resolveUserEmailById = async (
	admin: SupabaseClient<Database>,
	userId: string,
): Promise<string> => {
	const response = await admin.auth.admin.getUserById(userId);

	if (response.error) {
		return userId;
	}

	return response.data.user.email ?? userId;
};


export const upsertWorkspaceMembership = async (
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


export const listWorkspaceMembersInSupabase = async (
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


export const ensureWorkspaceRoleCanMutateMembers = async (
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


export const loadWorkspaceMemberRole = async (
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


export const ensureOwnerDemotionSafe = async (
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


export const _countWorkspaceMembersInSupabase = async (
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


export const mapWorkspaceInviteRow = (
	row: Row<"workspace_invites">,
): WorkspaceInviteSummary => ({
	id: row.id,
	email: row.email,
	role: row.role as WorkspaceMemberRole,
	status: row.status as WorkspaceInviteStatus,
	createdAt: row.created_at,
	expiresAt: row.expires_at ?? undefined,
});


export const listWorkspaceInvitesInSupabase = async (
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


export const acceptMatchingInviteInSupabase = async (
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


export const readPrimaryChannel = async (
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


export const ensureDefaultChannel = async (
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


export const resolveWorkspaceContext = async (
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


export const readPrimaryChannelIdentifiers = async (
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

