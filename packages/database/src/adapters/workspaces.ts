import type {
	BillingSettings,
	CustomerDataSettings,
	DeveloperEndpoint,
	IntegrationInstall,
	OnboardingMethod,
	OnboardingStatus,
	OperatorAccessState,
	SettingsOverview,
	WorkspaceContext,
	WorkspaceMemberRole,
} from "@repo/domain";
import {
	EMBEDDED_SIGNUP_MARKER_ACTIONS,
	EMBEDDED_SIGNUP_MARKER_SOURCE,
	WILDIX_CLICK_TO_CALL_INTEGRATION_ID,
	WILDIX_CLICK_TO_CALL_INTEGRATION_NAME,
	WILDIX_CLICK_TO_CALL_INTEGRATION_NOTES,
} from "@repo/domain";
import { resolveMediaDisplayUrl } from "@repo/storage/media-url";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import {
	// biome-ignore lint/correctness/noUnusedImports: re-exported below for backward-compat
	ensureDefaultChannel,
	listWorkspaceChannels,
	readPrimaryChannel,
	resolvePlatformCredentialStatuses,
	resolveWorkspaceCredentialStatuses,
	WORKSPACE_CHANNEL_NOT_FOUND_ERROR,
} from "./channels";
import {
	acceptMatchingInviteInSupabase,
	applyWorkspaceMemberProfileFromMetadata,
	getWorkspaceAccessSettingsFromSupabase,
	upsertWorkspaceMembership,
} from "./members";
import { insertAuditLog } from "./messages";
import { listWhatsappProviderAccounts } from "./provider-accounts";
import {
	extractPayloadRecord,
	parseBoolean,
	parseIntegrationCategory,
	parseIntegrationStatus,
	parsePositiveNumber,
	parseString,
	resolvePublicUrl,
	toJson,
} from "./shared";

// ─── WORKSPACES domain ───

// Re-export from domain modules for backward compatibility
export {
	buildCredentialStatus,
	createWorkspaceChannel,
	deactivateWorkspaceChannel,
	ensureDefaultChannel,
	listWorkspaceChannels,
	readPrimaryChannel,
	readPrimaryChannelIdentifiers,
	resolvePlatformCredentialStatuses,
	resolveWorkspaceChannel,
	resolveWorkspaceCredentialStatuses,
	resolveWorkspaceSecretInSupabase,
	setDefaultWorkspaceChannel,
	updateChannelSettingsInSupabase,
	updateWorkspaceChannel,
	upsertWorkspaceSecretsInSupabase,
	validateWorkspaceSecretsInSupabase,
	workspaceSecretDescriptors,
} from "./channels";

export {
	_countWorkspaceMembersInSupabase,
	_readWorkspaceMembership,
	acceptMatchingInviteInSupabase,
	createWorkspaceInviteInSupabase,
	ensureOwnerDemotionSafe,
	ensureWorkspaceRoleCanMutateMembers,
	getWorkspaceAccessSettingsFromSupabase,
	listWorkspaceInvitesInSupabase,
	listWorkspaceMembersInSupabase,
	loadWorkspaceMemberRole,
	mapWorkspaceInviteRow,
	removeWorkspaceMemberFromSupabase,
	resolveUserEmailById,
	revokeWorkspaceInviteInSupabase,
	updateWorkspaceMemberRoleInSupabase,
	upsertWorkspaceMembership,
} from "./members";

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
	planName: "Beta",
	billingEmail: `finance@${workspace.slug}.local`,
	billingInterval: "monthly",
	invoiceReference: workspace.slug.toUpperCase(),
	purchaseOrderNumber: "",
	taxId: "",
	businessName: workspace.name,
	taxCode: "",
	addressLine1: "",
	addressLine2: "",
	city: "",
	region: "",
	postalCode: "",
	country: "",
	stripeCustomerId: "",
	stripeSubscriptionId: "",
	stripeSubscriptionStatus: "not_started",
	stripePriceId: "",
	stripeCurrentPeriodEnd: "",
	lastInvoiceUrl: "",
	lastInvoicePdfUrl: "",
	lastInvoiceStatus: "",
	billingPortalEnabled: false,
});

export const defaultDeveloperIntegrations =
	(): readonly IntegrationInstall[] => [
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
		{
			id: WILDIX_CLICK_TO_CALL_INTEGRATION_ID,
			name: WILDIX_CLICK_TO_CALL_INTEGRATION_NAME,
			category: "support",
			status: "planned",
			enabled: false,
			endpointUrl: "",
			notes: WILDIX_CLICK_TO_CALL_INTEGRATION_NOTES,
		},
	];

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

export const resolveOnboardingStatus = (input: {
	readonly channel: import("@repo/domain").ChannelSettingsSummary;
	readonly credentials: readonly import("@repo/domain").CredentialStatus[];
	readonly workspace: WorkspaceContext;
	readonly method?: OnboardingMethod;
	readonly methodLookupFailed?: boolean;
}): OnboardingStatus => {
	const credentialMap = new Map(
		input.credentials.map((credential) => [credential.id, credential]),
	);
	const method: OnboardingMethod = input.method ?? "manual";
	// Embedded Signup numbers live on Switchbord's Meta app, whose App Secret
	// signs their webhooks: the workspace has no App Secret of its own to save.
	const embeddedSignup = method === "embedded_signup";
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
				input.channel.provider === "meta_whatsapp_cloud" &&
					input.channel.phoneNumberE164?.trim() &&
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
			description: embeddedSignup
				? "Webhooks are signed by Switchbord's Meta app (Embedded Signup)."
				: "Inbound webhook signature validation is configured.",
			complete:
				embeddedSignup ||
				Boolean(credentialMap.get("webhook-signing-secret")?.configured),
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
		method,
		...(input.methodLookupFailed ? { methodLookupFailed: true } : {}),
	};
};

/**
 * Embedded Signup always stores the access token and never an App Secret, and
 * the method changes the checklist only when the App Secret is missing. Any
 * other workspace keeps the manual checklist without a lookup.
 */
export const mayBeEmbeddedSignupWorkspace = (
	credentials: readonly import("@repo/domain").CredentialStatus[],
): boolean => {
	const byId = new Map(
		credentials.map((credential) => [credential.id, credential]),
	);
	return (
		byId.get("meta-access-token")?.configured === true &&
		byId.get("webhook-signing-secret")?.configured !== true
	);
};

/**
 * How the workspace's default number was connected, from `audit_logs` only.
 * Members cannot write that table (BORD-1085 revoked client DML), unlike
 * `onboarding_events`, whose member-writable `embedded_signup_completed`
 * telemetry is deliberately ignored. The marker is scoped to the default
 * number, so it stops applying once the workspace sends from another number.
 * Returns null when the read fails: the caller falls back to "manual" and
 * flags the overview so it is not cached.
 */
export const readOnboardingMethod = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	phoneNumberId: string | null | undefined,
): Promise<OnboardingMethod | null> => {
	const phone = phoneNumberId?.trim() ?? "";
	if (!/^\d{5,30}$/.test(phone)) return "manual";
	try {
		// biome-ignore lint/suspicious/noExplicitAny: JSON-path filters are not in the generated query types.
		const result = await (admin as any)
			.from("audit_logs")
			.select("id")
			.eq("workspace_id", workspaceId)
			.in("action", EMBEDDED_SIGNUP_MARKER_ACTIONS)
			.eq("resource_id", phone)
			.eq("metadata->>source", EMBEDDED_SIGNUP_MARKER_SOURCE)
			.limit(1);
		if (result.error || !Array.isArray(result.data)) return null;
		return result.data.length > 0 ? "embedded_signup" : "manual";
	} catch {
		return null;
	}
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
			businessName: parseString(
				billingRecord.businessName,
				defaultBilling.businessName,
			),
			taxCode:
				typeof billingRecord.taxCode === "string"
					? billingRecord.taxCode
					: defaultBilling.taxCode,
			addressLine1:
				typeof billingRecord.addressLine1 === "string"
					? billingRecord.addressLine1
					: defaultBilling.addressLine1,
			addressLine2:
				typeof billingRecord.addressLine2 === "string"
					? billingRecord.addressLine2
					: defaultBilling.addressLine2,
			city:
				typeof billingRecord.city === "string"
					? billingRecord.city
					: defaultBilling.city,
			region:
				typeof billingRecord.region === "string"
					? billingRecord.region
					: defaultBilling.region,
			postalCode:
				typeof billingRecord.postalCode === "string"
					? billingRecord.postalCode
					: defaultBilling.postalCode,
			country:
				typeof billingRecord.country === "string"
					? billingRecord.country
					: defaultBilling.country,
			stripeCustomerId:
				typeof billingRecord.stripeCustomerId === "string"
					? billingRecord.stripeCustomerId
					: defaultBilling.stripeCustomerId,
			stripeSubscriptionId:
				typeof billingRecord.stripeSubscriptionId === "string"
					? billingRecord.stripeSubscriptionId
					: defaultBilling.stripeSubscriptionId,
			stripeSubscriptionStatus:
				typeof billingRecord.stripeSubscriptionStatus === "string"
					? billingRecord.stripeSubscriptionStatus
					: defaultBilling.stripeSubscriptionStatus,
			stripePriceId:
				typeof billingRecord.stripePriceId === "string"
					? billingRecord.stripePriceId
					: defaultBilling.stripePriceId,
			stripeCurrentPeriodEnd:
				typeof billingRecord.stripeCurrentPeriodEnd === "string"
					? billingRecord.stripeCurrentPeriodEnd
					: defaultBilling.stripeCurrentPeriodEnd,
			lastInvoiceUrl:
				typeof billingRecord.lastInvoiceUrl === "string"
					? billingRecord.lastInvoiceUrl
					: defaultBilling.lastInvoiceUrl,
			lastInvoicePdfUrl:
				typeof billingRecord.lastInvoicePdfUrl === "string"
					? billingRecord.lastInvoicePdfUrl
					: defaultBilling.lastInvoicePdfUrl,
			lastInvoiceStatus:
				typeof billingRecord.lastInvoiceStatus === "string"
					? billingRecord.lastInvoiceStatus
					: defaultBilling.lastInvoiceStatus,
			billingPortalEnabled: parseBoolean(
				billingRecord.billingPortalEnabled,
				defaultBilling.billingPortalEnabled,
			),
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
	update: {
		readonly billing?: Partial<BillingSettings>;
		readonly customerData?: SettingsOverview["customerData"];
		readonly integrations?: readonly IntegrationInstall[];
		readonly activeChannelId?: string;
	},
): Json => {
	const metadataRecord = extractPayloadRecord(existingMetadata) ?? {};
	const existingBilling =
		extractPayloadRecord((metadataRecord.billing as Json) ?? null) ?? {};

	return toJson({
		...metadataRecord,
		...(update.customerData ? { customerData: update.customerData } : {}),
		...(update.billing
			? { billing: { ...existingBilling, ...update.billing } }
			: {}),
		...(update.integrations ? { integrations: update.integrations } : {}),
		...(update.activeChannelId
			? { activeChannelId: update.activeChannelId }
			: {}),
	});
};

export async function resolveCallerWorkspaceFromSupabase(
	admin: SupabaseClient<Database>,
	userId: string,
	targetWorkspaceId?: string,
): Promise<{ id: string; slug: string; name: string }> {
	// If a specific workspace is requested, verify membership and return it
	if (targetWorkspaceId) {
		const { data, error } = await admin
			.from("workspace_members")
			.select("workspace_id, workspaces!inner(id, slug, name)")
			.eq("user_id", userId)
			.eq("workspace_id", targetWorkspaceId)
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

	// Fallback: return the first workspace (backward compatible)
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

// ─── BORD-276: Lightweight workspace list for switcher ───

export type UserWorkspaceEntry = {
	readonly workspaceId: string;
	readonly name: string;
	readonly slug: string;
	readonly role: WorkspaceMemberRole;
	readonly logoUrl: string | null;
};

export async function listUserWorkspaces(
	admin: SupabaseClient<Database>,
	userId: string,
): Promise<readonly UserWorkspaceEntry[]> {
	// Only metadata.logoUrl is needed: select that JSON path, not the whole
	// metadata column, for every membership.
	const { data, error } = await admin
		.from("workspace_members")
		.select(
			"role, workspace_id, workspaces!inner(id, slug, name, metadata_logo_url:metadata->logoUrl)",
		)
		.eq("user_id", userId)
		.order("created_at", { ascending: true });

	if (error) throw new Error(`List user workspaces failed: ${error.message}`);
	if (!data) return [];

	return data.map((row) => {
		const ws = row.workspaces as unknown as {
			id: string;
			slug: string;
			name: string;
			metadata_logo_url?: Json | null;
		};
		// BORD-1128: authorized /api/media path under STORAGE_PRIVATE_MEDIA.
		const logoUrl = resolveMediaDisplayUrl(
			typeof ws.metadata_logo_url === "string" ? ws.metadata_logo_url : null,
		);

		return {
			workspaceId: ws.id,
			name: ws.name,
			slug: ws.slug,
			role: row.role as WorkspaceMemberRole,
			logoUrl,
		};
	});
}

/**
 * BORD-1128: workspaces.logo_url / logo_thumb_url hold the canonical storage
 * URL, a private object under STORAGE_PRIVATE_MEDIA. They are mapped once
 * here, the boundary that feeds the operator-access workspace, the app shell
 * sidebar and the workspace switcher, to the authorized /api/media path.
 * External URLs and flag off are unchanged; absent columns stay absent.
 */
const withWorkspaceLogoDisplayUrls = (workspace: unknown): WorkspaceContext => {
	const row = workspace as
		| (WorkspaceContext & {
				readonly logo_url?: string | null;
				readonly logo_thumb_url?: string | null;
		  })
		| null;
	if (!row) return row as unknown as WorkspaceContext;
	return {
		...row,
		...("logo_url" in row
			? { logo_url: resolveMediaDisplayUrl(row.logo_url) }
			: {}),
		...("logo_thumb_url" in row
			? { logo_thumb_url: resolveMediaDisplayUrl(row.logo_thumb_url) }
			: {}),
	};
};

export const getUserWorkspacesFromSupabase = async (
	admin: SupabaseClient<Database>,
	userId: string,
): Promise<
	Array<{ workspace: WorkspaceContext; role: WorkspaceMemberRole }>
> => {
	// Runs on every authenticated request (operator access + AppShell). The
	// legacy metadata.logoUrl is the only part of workspaces.metadata anyone
	// reads here (AppShell's logo fallback), so select that JSON path instead
	// of the whole column for every membership. It arrives as
	// `metadata_logo_url`, the raw JSON value of the key (null when absent).
	const result = await admin
		.from("workspace_members")
		.select(
			"role, created_at, workspaces(id, slug, name, locale, timezone, logo_url, logo_thumb_url, metadata_logo_url:metadata->logoUrl)",
		)
		.eq("user_id", userId)
		.order("created_at", { ascending: true });

	if (result.error) throw result.error;

	return (result.data ?? []).map((row) => ({
		workspace: withWorkspaceLogoDisplayUrls(row.workspaces),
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
		readonly existingMembershipOnly?: boolean;
		readonly preferredWorkspaceId?: string | null;
		readonly userMetadata?: Record<string, unknown> | null;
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
		// When the browser has no workspace cookie, default to the most recent
		// membership. Older seed/demo memberships can carry stale setup data and
		// crash root/login redirects before operators can choose the real workspace.
		const selected =
			preferredMembership ??
			memberships[memberships.length - 1] ??
			memberships[0];
		return {
			status: "active",
			workspace: selected.workspace,
			role: selected.role,
			nextStep: "Continue to workspace setup and operational validation.",
		};
	}

	// Invite resolution below can accept or expire an invite and update a member profile.
	if (input.existingMembershipOnly) {
		return {
			status: "no_workspace",
			nextStep: "An existing workspace membership is required.",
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
				await applyWorkspaceMemberProfileFromMetadata(admin, {
					metadata: input.userMetadata,
					userId: input.userId,
					workspaceId: invite.workspace_id,
				});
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
			// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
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
			// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
			return r.data!;
		});
	const workspaceContext: WorkspaceContext = {
		id: workspace.id,
		slug: workspace.slug,
		name: workspace.name,
		locale: workspace.locale,
		timezone: workspace.timezone,
	};
	// The row above is the only workspaces read: its metadata goes to the
	// channel helpers so they do not read the row again (null, not undefined,
	// when the column is empty: undefined would mean "not read yet").
	const workspaceMetadata = workspace.metadata ?? null;
	const [channel, channels, providerAccounts, metadata, access] =
		await Promise.all([
			readPrimaryChannel(admin, workspace.id, workspaceMetadata),
			listWorkspaceChannels(admin, workspace.id, workspaceMetadata),
			listWhatsappProviderAccounts(admin, workspace.id),
			readSettingsMetadata(workspaceContext, workspace.metadata),
			getWorkspaceAccessSettingsFromSupabase(admin, workspace.id),
		]);
	// One extra read, and only for the workspaces it can change.
	const methodRead = mayBeEmbeddedSignupWorkspace(
		metadata.developer.credentials,
	)
		? await readOnboardingMethod(admin, workspace.id, channel.phoneNumberId)
		: "manual";
	const onboarding = resolveOnboardingStatus({
		channel,
		credentials: metadata.developer.credentials,
		workspace: workspaceContext,
		method: methodRead ?? "manual",
		methodLookupFailed: methodRead === null,
	});

	return {
		workspace: workspaceContext,
		channel,
		channels,
		providerAccounts,
		customerData: metadata.customerData,
		billing: metadata.billing,
		developer: metadata.developer,
		onboarding,
		access,
	};
};

export const resolveWorkspaceContext = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId?: string;
	},
) => {
	if (input.channelId) {
		// Only the id is used: the same scope check resolveWorkspaceChannel
		// applies to an explicit channel (this workspace, active), without its
		// workspaces.metadata read and full channel row. Webhook ingest and
		// processing call this for every delivery.
		const channel = await admin
			.from("channels")
			.select("id")
			.eq("id", input.channelId)
			.eq("workspace_id", input.workspaceId)
			.eq("is_active", true)
			.maybeSingle();
		if (channel.error) {
			throw new Error(`resolve explicit channel: ${channel.error.message}`);
		}
		if (!channel.data) {
			throw new Error(WORKSPACE_CHANNEL_NOT_FOUND_ERROR);
		}
		return {
			workspaceId: input.workspaceId,
			channelId: channel.data.id,
		};
	}

	// BORD-574 canonical default resolution is exposed through
	// resolveWorkspaceChannel/readPrimaryChannel. Keep resolveWorkspaceContext
	// backward-compatible for workspace-only call sites; many adapters and tests
	// call it only to assert workspace scope before operations that do not need a
	// channel.
	return {
		workspaceId: input.workspaceId,
		channelId: "",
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
			// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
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
			// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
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
			// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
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

export const patchBillingSettingsInSupabase = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly billing: Partial<BillingSettings>;
	},
): Promise<SettingsOverview> => {
	const workspace = await admin
		.from("workspaces")
		.select("id, slug, name, locale, timezone, metadata")
		.eq("id", input.workspaceId)
		.single()
		.then((r) => {
			if (r.error) throw new Error(`read workspace by id: ${r.error.message}`);
			// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
			return r.data!;
		});
	const update = await admin
		.from("workspaces")
		.update({
			metadata: mergeWorkspaceMetadata(workspace.metadata, {
				billing: input.billing,
			}),
		})
		.eq("id", workspace.id);

	if (update.error) {
		throw new Error(`patch billing settings: ${update.error.message}`);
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
			// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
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
