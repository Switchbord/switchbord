import { randomUUID } from "node:crypto";
import {
	type AuditLogEntry,
	type BillingSettings,
	type Campaign,
	type Contact,
	type Conversation,
	type CustomerDataSettings,
	type IntegrationInstall,
	type Journey,
	type Message,
	mockAuditLogEntries,
	mockCampaigns,
	mockContacts,
	mockConversations,
	mockJourneys,
	mockOutboxJobs,
	mockRuntimeStatus,
	mockSettingsOverview,
	mockTemplates,
	mockWebhookDeliveries,
	mockWorkspaceAccessSettings,
	mockWorkspaceContext,
	type OperationsSnapshot,
	type OperatorAccessState,
	type OutboxJob,
	type RuntimeStatus,
	type SettingsOverview,
	type Template,
	type WebhookDelivery,
	type WorkspaceAccessSettings,
	type WorkspaceContext,
	type WorkspaceMemberRole,
} from "@repo/domain";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
	keys,
	resolveSupabasePublicKey,
	resolveSupabaseServerKey,
} from "../keys";
import type { Database, Json, RecordWebhookEventInput } from "../types";
import {
	appendOutboundMessageInSupabase,
	claimNextOutboxJobFromSupabase,
	completeOutboxJobInSupabase,
	createCampaignInSupabase,
	createWorkspaceInviteInSupabase,
	executeOutboxJobInSupabase,
	failOutboxJobInSupabase,
	getConversationByIdFromSupabase,
	getInboxSummaryFromSupabase,
	getOperationsSnapshotFromSupabase,
	getRuntimeStatusFromSupabase,
	getSettingsOverviewFromSupabase,
	getWebhookEventByIdFromSupabase,
	getWorkspaceAccessSettingsFromSupabase,
	getWorkspaceContextFromSupabase,
	ingestMetaWebhookInSupabase,
	launchCampaignInSupabase,
	listAuditLogsFromSupabase,
	listCampaignsFromSupabase,
	listContactsFromSupabase,
	listConversationsFromSupabase,
	listJourneysFromSupabase,
	listOutboxJobsFromSupabase,
	listTemplatesFromSupabase,
	listWebhookDeliveriesFromSupabase,
	listWebhookRejectionsFromSupabase,
	pauseCampaignInSupabase,
	queueOutboxJobInSupabase,
	recordWebhookDeliveryInSupabase,
	recordWebhookEventInSupabase,
	replayWebhookDeliveryInSupabase,
	replayWebhookEventInSupabase,
	resolveOperatorAccessInSupabase,
	resolveWorkspaceSecretInSupabase,
	revokeWorkspaceInviteInSupabase,
	syncContactInSupabase,
	syncTemplatesFromMetaInSupabase,
	updateBillingSettingsInSupabase,
	updateChannelSettingsInSupabase,
	updateCustomerDataSettingsInSupabase,
	updateDeveloperIntegrationsInSupabase,
	updateWorkspaceProfileInSupabase,
	upsertWorkspaceSecretsInSupabase,
	validateWorkspaceSecretsInSupabase,
} from "./supabase-adapter";

export const createAdminClient = (): SupabaseClient<Database> => {
	const env = keys();
	return createClient<Database>(
		env.NEXT_PUBLIC_SUPABASE_URL,
		resolveSupabaseServerKey(env),
	);
};

export const createAnonClient = (): SupabaseClient<Database> => {
	const env = keys();
	return createClient<Database>(
		env.NEXT_PUBLIC_SUPABASE_URL,
		resolveSupabasePublicKey(env),
	);
};

const clone = <T>(value: T): T => structuredClone(value);
const nowIso = () => new Date().toISOString();
const addHours = (timestamp: string, hours: number) =>
	new Date(Date.parse(timestamp) + hours * 60 * 60 * 1000).toISOString();

const detectRuntimeEnvironment = (): RuntimeStatus["environment"] => {
	if (process.env.VERCEL_ENV === "production") {
		return "production";
	}

	if (process.env.VERCEL_ENV === "preview") {
		return "preview";
	}

	const railwayEnvironment =
		process.env.RAILWAY_ENVIRONMENT_NAME?.toLowerCase() ?? "";

	if (railwayEnvironment.includes("prod")) {
		return "production";
	}

	if (
		railwayEnvironment.includes("preview") ||
		railwayEnvironment.includes("staging")
	) {
		return "preview";
	}

	return process.env.NODE_ENV === "production" ? "production" : "development";
};

const resolveBuildVersion = () =>
	process.env.BUILD_VERSION ??
	process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 12) ??
	process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 12) ??
	process.env.GITHUB_SHA?.slice(0, 12) ??
	process.env.npm_package_version ??
	mockRuntimeStatus.buildVersion;

let contacts: Contact[] = clone(mockContacts) as Contact[];
let conversations: Conversation[] = clone(mockConversations) as Conversation[];
let webhookDeliveries: WebhookDelivery[] = clone(
	mockWebhookDeliveries,
) as WebhookDelivery[];
let outboxJobs: OutboxJob[] = clone(mockOutboxJobs) as OutboxJob[];
let auditLogEntries: AuditLogEntry[] = clone(
	mockAuditLogEntries,
) as AuditLogEntry[];
let settingsOverview: SettingsOverview = clone(mockSettingsOverview);
let workspaceAccessSettings: WorkspaceAccessSettings = clone(
	mockWorkspaceAccessSettings,
);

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

const appendAuditLog = (entry: Omit<AuditLogEntry, "id" | "createdAt">) => {
	auditLogEntries = [
		{
			id: randomUUID(),
			createdAt: nowIso(),
			...entry,
		},
		...auditLogEntries,
	];
};

const appendOutboxJob = (job: Omit<OutboxJob, "id">): OutboxJob => {
	const createdJob: OutboxJob = {
		id: randomUUID(),
		...job,
	};
	outboxJobs = [createdJob, ...outboxJobs];
	return clone(createdJob);
};

const isSupabaseMode = () => {
	assertProductionDataMode();
	return keys().WHATSAPP_PLATFORM_DATA_MODE === "supabase";
};

// Module-level production guard: runs once when this module is first imported.
// Throws immediately if production traffic could silently use the mock data layer.
// Lazily-checked production guard — runs on first data access, not at build time.
// next build evaluates modules at build time with NODE_ENV=production, so we
// must NOT throw at module scope. The guard fires on the first real request.
let _productionGuardChecked = false;
const assertProductionDataMode = () => {
	if (_productionGuardChecked) return;
	_productionGuardChecked = true;
	if (
		process.env.NODE_ENV === "production" &&
		process.env.WHATSAPP_PLATFORM_DATA_MODE !== "supabase" &&
		// Allow build-time page data collection to proceed
		typeof globalThis.Request === "undefined"
	) {
		throw new Error(
			'[FATAL] WHATSAPP_PLATFORM_DATA_MODE must be "supabase" in production. ' +
				"Set this environment variable to opt into the real data layer.",
		);
	}
};

const recalculateMockOnboarding = () => {
	const credentialMap = new Map(
		settingsOverview.developer.credentials.map((credential) => [
			credential.id,
			credential,
		]),
	);
	const checklist = [
		{
			id: "workspace-profile",
			label: "Workspace profile",
			description: "Workspace name, locale, and timezone are set.",
			complete: Boolean(
				settingsOverview.workspace.name.trim() &&
					settingsOverview.workspace.locale.trim() &&
					settingsOverview.workspace.timezone.trim(),
			),
			actionLabel: "Review general settings",
		},
		{
			id: "channel-identity",
			label: "Channel identity",
			description: "A WhatsApp number is attached to this workspace.",
			complete: Boolean(
				settingsOverview.channel.displayName.trim() &&
					settingsOverview.channel.phoneNumberE164.trim(),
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
	] as const;
	const completedCount = checklist.filter((item) => item.complete).length;
	const totalCount = checklist.length;
	const metaToken = credentialMap.get("meta-access-token");

	settingsOverview = {
		...settingsOverview,
		onboarding: {
			complete:
				completedCount === totalCount &&
				metaToken?.validationStatus === "valid",
			completedCount,
			totalCount,
			nextStep:
				completedCount === totalCount && metaToken?.validationStatus === "valid"
					? "Open the inbox and run a live send validation."
					: "Finish the remaining setup items and get a valid Meta token check before routing production traffic.",
			checklist,
		},
	};
};

export const listContacts = async (
	limit = 50,
	offset = 0,
): Promise<Contact[]> => {
	if (isSupabaseMode()) {
		return listContactsFromSupabase(createAdminClient(), limit, offset);
	}

	return clone(contacts);
};
export const listTemplates = async (
	limit = 50,
	offset = 0,
): Promise<Template[]> =>
	isSupabaseMode()
		? listTemplatesFromSupabase(createAdminClient(), limit, offset)
		: (clone(mockTemplates) as Template[]);
export const listCampaigns = async (): Promise<Campaign[]> =>
	isSupabaseMode()
		? listCampaignsFromSupabase(createAdminClient())
		: (clone(mockCampaigns) as Campaign[]);

export const createCampaign = async (input: {
	readonly workspaceId?: string;
	readonly channelId?: string;
	readonly name: string;
	readonly templateId?: string | null;
	readonly audience?: string;
	readonly sendStartAt?: string | null;
	readonly metadata?: Record<string, unknown>;
}): Promise<Campaign> => {
	if (isSupabaseMode()) {
		return createCampaignInSupabase(createAdminClient(), input);
	}
	// Mock implementation
	const campaign: Campaign = {
		id: randomUUID(),
		name: input.name,
		audience: input.audience ?? "all",
		status: "draft",
		sendStartAt: input.sendStartAt ?? undefined,
		messageTemplate: "Unmapped template",
		sentCount: 0,
		deliveredCount: 0,
		failedCount: 0,
	};
	return clone(campaign);
};

export const launchCampaign = async (campaignId: string): Promise<Campaign> => {
	if (isSupabaseMode()) {
		return launchCampaignInSupabase(createAdminClient(), campaignId);
	}
	// Mock implementation
	const campaign = (clone(mockCampaigns) as Campaign[]).find((c) => c.id === campaignId);
	if (!campaign) {
		throw new Error(`campaign ${campaignId} not found`);
	}
	return { ...campaign, status: "scheduled" };
};

export const pauseCampaign = async (campaignId: string): Promise<Campaign> => {
	if (isSupabaseMode()) {
		return pauseCampaignInSupabase(createAdminClient(), campaignId);
	}
	// Mock implementation
	const campaign = (clone(mockCampaigns) as Campaign[]).find((c) => c.id === campaignId);
	if (!campaign) {
		throw new Error(`campaign ${campaignId} not found`);
	}
	return { ...campaign, status: "paused" };
};

export const syncTemplatesFromMeta = async (
	channelId: string,
): Promise<{ synced: number; errors: string[] }> => {
	if (isSupabaseMode()) {
		return syncTemplatesFromMetaInSupabase(createAdminClient(), channelId);
	}
	return { synced: 0, errors: ["syncTemplatesFromMeta not supported in mock mode"] };
};

export const listJourneys = async (): Promise<Journey[]> =>
	isSupabaseMode()
		? listJourneysFromSupabase(createAdminClient())
		: (clone(mockJourneys) as Journey[]);
export const listConversations = async (
	limit = 50,
	offset = 0,
): Promise<Conversation[]> => {
	if (isSupabaseMode()) {
		return listConversationsFromSupabase(createAdminClient(), limit, offset);
	}

	return clone(conversations);
};

export const getRuntimeStatus = async (): Promise<RuntimeStatus> => {
	if (isSupabaseMode()) {
		return getRuntimeStatusFromSupabase(
			createAdminClient(),
			resolveBuildVersion(),
			detectRuntimeEnvironment(),
		);
	}

	return {
		...clone(mockRuntimeStatus),
		buildVersion: resolveBuildVersion(),
		environment: detectRuntimeEnvironment(),
		queueBacklog: outboxJobs.filter(
			({ status }) => status === "pending" || status === "running",
		).length,
		failedWebhookCount: webhookDeliveries.filter(
			({ processingStatus }) =>
				processingStatus === "failed" || processingStatus === "dead_letter",
		).length,
	};
};

export const getWorkspaceContext = async (): Promise<WorkspaceContext> => {
	if (isSupabaseMode()) {
		return getWorkspaceContextFromSupabase(createAdminClient());
	}

	return clone(mockWorkspaceContext);
};

export const getWorkspaceAccessSettings =
	async (): Promise<WorkspaceAccessSettings> => {
		if (isSupabaseMode()) {
			return getWorkspaceAccessSettingsFromSupabase(createAdminClient());
		}

		return clone(workspaceAccessSettings);
	};

export const resolveOperatorWorkspaceAccess = async (input: {
	readonly userId: string;
	readonly email?: string | null;
	readonly emailConfirmed?: boolean;
}): Promise<OperatorAccessState> => {
	if (!isSupabaseMode()) {
		return {
			status: "active",
			workspace: clone(mockWorkspaceContext),
			role: "owner",
			provisioningMode: workspaceAccessSettings.provisioningMode,
			nextStep: "Continue to workspace setup and operational validation.",
		};
	}

	return resolveOperatorAccessInSupabase(createAdminClient(), input);
};

export const getSettingsOverview = async (): Promise<SettingsOverview> => {
	if (isSupabaseMode()) {
		return getSettingsOverviewFromSupabase(createAdminClient());
	}

	settingsOverview = {
		...settingsOverview,
		access: clone(workspaceAccessSettings),
	};

	return clone(settingsOverview);
};

export const getWorkspaceRole = async (
	userId: string,
): Promise<
	"admin" | "agent" | "analyst" | "developer" | "owner" | "viewer" | null
> => {
	if (!isSupabaseMode()) {
		return "owner";
	}

	const workspace = await getWorkspaceContextFromSupabase(createAdminClient());
	const result = await createAdminClient()
		.from("workspace_members")
		.select("role")
		.eq("workspace_id", workspace.id)
		.eq("user_id", userId)
		.maybeSingle();

	if (result.error) {
		throw result.error;
	}

	const membership = result.data as {
		readonly role:
			| "admin"
			| "agent"
			| "analyst"
			| "developer"
			| "owner"
			| "viewer";
	} | null;

	return membership?.role ?? null;
};

export const createWorkspaceInvite = async (input: {
	readonly actorUserId: string;
	readonly email: string;
	readonly role: Exclude<WorkspaceMemberRole, "owner">;
	readonly expiresInDays?: number;
}): Promise<SettingsOverview> => {
	if (isSupabaseMode()) {
		const access = await createWorkspaceInviteInSupabase(
			createAdminClient(),
			input,
		);
		const overview = await getSettingsOverviewFromSupabase(createAdminClient());
		return {
			...overview,
			access,
		};
	}

	const now = nowIso();
	workspaceAccessSettings = {
		...workspaceAccessSettings,
		invites: [
			{
				id: randomUUID(),
				email: input.email.trim().toLowerCase(),
				role: input.role,
				status: "pending",
				createdAt: now,
				expiresAt: addHours(now, (input.expiresInDays ?? 14) * 24),
			},
			...workspaceAccessSettings.invites,
		],
	};
	settingsOverview = {
		...settingsOverview,
		access: clone(workspaceAccessSettings),
	};
	return clone(settingsOverview);
};

export const revokeWorkspaceInvite = async (input: {
	readonly actorUserId: string;
	readonly inviteId: string;
}): Promise<SettingsOverview> => {
	if (isSupabaseMode()) {
		const access = await revokeWorkspaceInviteInSupabase(
			createAdminClient(),
			input,
		);
		const overview = await getSettingsOverviewFromSupabase(createAdminClient());
		return {
			...overview,
			access,
		};
	}

	workspaceAccessSettings = {
		...workspaceAccessSettings,
		invites: workspaceAccessSettings.invites.map((invite) =>
			invite.id === input.inviteId
				? {
						...invite,
						status: "revoked",
					}
				: invite,
		),
	};
	settingsOverview = {
		...settingsOverview,
		access: clone(workspaceAccessSettings),
	};
	return clone(settingsOverview);
};

export const updateWorkspaceProfile = async (input: {
	readonly name: string;
	readonly locale: string;
	readonly timezone: string;
}): Promise<SettingsOverview> => {
	if (isSupabaseMode()) {
		return updateWorkspaceProfileInSupabase(createAdminClient(), input);
	}

	settingsOverview = {
		...settingsOverview,
		workspace: {
			...settingsOverview.workspace,
			name: input.name,
			locale: input.locale,
			timezone: input.timezone,
		},
	};
	recalculateMockOnboarding();

	return clone(settingsOverview);
};

export const updateChannelSettings = async (input: {
	readonly displayName: string;
	readonly isActive: boolean;
}): Promise<SettingsOverview> => {
	if (isSupabaseMode()) {
		return updateChannelSettingsInSupabase(createAdminClient(), input);
	}

	settingsOverview = {
		...settingsOverview,
		channel: {
			...settingsOverview.channel,
			displayName: input.displayName,
			isActive: input.isActive,
		},
	};
	recalculateMockOnboarding();

	return clone(settingsOverview);
};

export const updateCustomerDataSettings = async (
	input: CustomerDataSettings,
): Promise<SettingsOverview> => {
	if (isSupabaseMode()) {
		return updateCustomerDataSettingsInSupabase(createAdminClient(), input);
	}

	settingsOverview = {
		...settingsOverview,
		customerData: clone(input),
	};

	return clone(settingsOverview);
};

export const updateBillingSettings = async (
	input: BillingSettings,
): Promise<SettingsOverview> => {
	if (isSupabaseMode()) {
		return updateBillingSettingsInSupabase(createAdminClient(), input);
	}

	settingsOverview = {
		...settingsOverview,
		billing: clone(input),
	};

	return clone(settingsOverview);
};

export const updateDeveloperIntegrations = async (
	input: readonly IntegrationInstall[],
): Promise<SettingsOverview> => {
	if (isSupabaseMode()) {
		return updateDeveloperIntegrationsInSupabase(createAdminClient(), input);
	}

	settingsOverview = {
		...settingsOverview,
		developer: {
			...settingsOverview.developer,
			integrations: clone(input),
		},
	};

	return clone(settingsOverview);
};

export const updateWorkspaceSecrets = async (input: {
	readonly actorUserId?: string;
	readonly secrets: ReadonlyArray<{
		readonly kind:
			| "meta-access-token"
			| "meta-verify-token"
			| "webhook-signing-secret";
		readonly value: string;
	}>;
}): Promise<SettingsOverview> => {
	if (isSupabaseMode()) {
		return upsertWorkspaceSecretsInSupabase(createAdminClient(), input);
	}

	settingsOverview = {
		...settingsOverview,
		developer: {
			...settingsOverview.developer,
			credentials: settingsOverview.developer.credentials.map((credential) => {
				const update = input.secrets.find(
					(secret) => secret.kind === credential.id,
				);

				if (!update) {
					return credential;
				}

				return {
					...credential,
					configured: true,
					source: "vault",
					managedBy: "workspace",
					maskedValue:
						update.value.trim().length > 4
							? `••••${update.value.trim().slice(-4)}`
							: "••••",
					validationStatus: "unknown",
					lastErrorCode: undefined,
				};
			}),
		},
	};
	recalculateMockOnboarding();

	return clone(settingsOverview);
};

export const validateWorkspaceSecrets = async (): Promise<SettingsOverview> => {
	if (isSupabaseMode()) {
		return validateWorkspaceSecretsInSupabase(createAdminClient());
	}

	settingsOverview = {
		...settingsOverview,
		developer: {
			...settingsOverview.developer,
			credentials: settingsOverview.developer.credentials.map((credential) =>
				credential.id === "meta-access-token" && credential.configured
					? {
							...credential,
							validationStatus: "valid",
							lastValidatedAt: nowIso(),
							lastErrorCode: undefined,
						}
					: credential.managedBy === "workspace" && credential.configured
						? {
								...credential,
								validationStatus: "unknown",
								lastValidatedAt: nowIso(),
								lastErrorCode: undefined,
							}
						: credential,
			),
		},
	};
	recalculateMockOnboarding();

	return clone(settingsOverview);
};

export const resolveWorkspaceSecret = async (
	kind: "meta-access-token" | "meta-verify-token" | "webhook-signing-secret",
): Promise<string | undefined> => {
	if (isSupabaseMode()) {
		return resolveWorkspaceSecretInSupabase(createAdminClient(), {
			kind,
			fallbackValue:
				kind === "meta-access-token"
					? keys().WHATSAPP_META_ACCESS_TOKEN
					: kind === "webhook-signing-secret"
						? process.env.WEBHOOK_SIGNATURE_SECRET
						: process.env.META_WEBHOOK_VERIFY_TOKEN,
		});
	}

	return kind === "meta-access-token"
		? keys().WHATSAPP_META_ACCESS_TOKEN
		: kind === "webhook-signing-secret"
			? process.env.WEBHOOK_SIGNATURE_SECRET
			: process.env.META_WEBHOOK_VERIFY_TOKEN;
};

export const listWebhookDeliveries = async (
	limit = 25,
): Promise<WebhookDelivery[]> => {
	if (isSupabaseMode()) {
		return listWebhookDeliveriesFromSupabase(createAdminClient(), limit);
	}

	return clone(webhookDeliveries.slice(0, limit));
};
export const listWebhookEvents = listWebhookDeliveries;
export const listWebhookRejections = async (): Promise<WebhookDelivery[]> => {
	if (isSupabaseMode()) {
		return listWebhookRejectionsFromSupabase(createAdminClient());
	}

	return clone(
		webhookDeliveries.filter(({ signatureValid }) => !signatureValid),
	);
};
export const listOutboxJobs = async (limit = 25): Promise<OutboxJob[]> => {
	if (isSupabaseMode()) {
		return listOutboxJobsFromSupabase(createAdminClient(), limit);
	}

	return clone(outboxJobs.slice(0, limit));
};

export const claimNextOutboxJob = async (): Promise<OutboxJob | null> => {
	if (isSupabaseMode()) {
		return claimNextOutboxJobFromSupabase(createAdminClient());
	}

	const next = [...outboxJobs]
		.filter(({ status }) => status === "pending")
		.sort((left, right) => {
			if (left.priority !== right.priority) {
				return left.priority - right.priority;
			}

			return Date.parse(left.scheduledAt) - Date.parse(right.scheduledAt);
		})[0];

	if (!next) {
		return null;
	}

	const claimed: OutboxJob = {
		...next,
		status: "running",
		startedAt: nowIso(),
		attemptCount: next.attemptCount + 1,
	};

	outboxJobs = outboxJobs.map((job) => (job.id === claimed.id ? claimed : job));
	return clone(claimed);
};

export const completeOutboxJob = async (
	jobId: string,
): Promise<OutboxJob | null> => {
	if (isSupabaseMode()) {
		return completeOutboxJobInSupabase(createAdminClient(), jobId);
	}

	const current = outboxJobs.find((job) => job.id === jobId) ?? null;
	if (!current) {
		return null;
	}

	const completed: OutboxJob = {
		...current,
		status: "completed",
		finishedAt: nowIso(),
		lastError: undefined,
	};

	outboxJobs = outboxJobs.map((job) => (job.id === jobId ? completed : job));
	return clone(completed);
};

export const failOutboxJob = async (
	jobId: string,
	errorMessage: string,
	scheduledAt?: string,
): Promise<OutboxJob | null> => {
	if (isSupabaseMode()) {
		return failOutboxJobInSupabase(
			createAdminClient(),
			jobId,
			errorMessage,
			scheduledAt,
		);
	}

	const current = outboxJobs.find((job) => job.id === jobId) ?? null;
	if (!current) {
		return null;
	}

	const failed: OutboxJob = {
		...current,
		status: "failed",
		finishedAt: nowIso(),
		lastError: errorMessage,
	};

	outboxJobs = outboxJobs.map((job) => (job.id === jobId ? failed : job));
	return clone(failed);
};

export const executeOutboxJob = async (
	jobId: string,
): Promise<{
	readonly jobType: string;
	readonly summary: string;
} | null> => {
	if (isSupabaseMode()) {
		return executeOutboxJobInSupabase(createAdminClient(), jobId);
	}

	const job = outboxJobs.find((entry) => entry.id === jobId) ?? null;
	if (!job) {
		return null;
	}

	return {
		jobType: job.jobType,
		summary: "processed in mock mode",
	};
};

export const listAuditLogEntries = async (
	limit = 25,
): Promise<AuditLogEntry[]> => {
	if (isSupabaseMode()) {
		return listAuditLogsFromSupabase(createAdminClient(), limit);
	}

	return clone(auditLogEntries.slice(0, limit));
};

export const getOperationsSnapshot = async (): Promise<OperationsSnapshot> => {
	if (isSupabaseMode()) {
		return getOperationsSnapshotFromSupabase(createAdminClient());
	}

	const last24HoursCutoff = Date.now() - 24 * 60 * 60 * 1000;
	return {
		webhookQueueDepth: webhookDeliveries.filter(
			({ processingStatus }) =>
				processingStatus === "received" || processingStatus === "queued",
		).length,
		pendingOutboxJobs: outboxJobs.filter(
			({ status }) => status === "pending" || status === "running",
		).length,
		failedOutboxJobs: outboxJobs.filter(({ status }) => status === "failed")
			.length,
		unresolvedWebhookFailures: webhookDeliveries.filter(
			({ processingStatus }) =>
				processingStatus === "failed" || processingStatus === "dead_letter",
		).length,
		auditEntriesLast24Hours: auditLogEntries.filter(
			(entry) => Date.parse(entry.createdAt) >= last24HoursCutoff,
		).length,
	};
};

export const getConversationById = async (
	conversationId: string,
): Promise<Conversation | null> => {
	if (isSupabaseMode()) {
		return getConversationByIdFromSupabase(createAdminClient(), conversationId);
	}

	return clone(
		conversations.find((entry) => entry.id === conversationId) ?? null,
	);
};

export interface InboxSummary {
	readonly totalConversations: number;
	readonly openConversations: number;
	readonly pendingConversations: number;
	readonly templateOnlyConversations: number;
	readonly resolvedConversations: number;
	readonly unreadMessages: number;
	readonly contactCount: number;
	readonly templateCount: number;
	readonly activeCampaignCount: number;
}

export const getInboxSummary = async (): Promise<InboxSummary> => {
	if (isSupabaseMode()) {
		return getInboxSummaryFromSupabase(createAdminClient());
	}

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
		contactCount: contacts.length,
		templateCount: mockTemplates.length,
		activeCampaignCount: mockCampaigns.filter(
			({ status }) => status === "running",
		).length,
	};
};

export interface AppendOutboundMessageInput {
	readonly body: string;
	readonly sendMode: Message["sendMode"];
	readonly templateName?: string;
}

export interface ContactSyncInput {
	readonly externalReferenceId?: string;
	readonly phoneNumber: string;
	readonly displayName?: string;
	readonly email?: string;
	readonly locale?: string;
	readonly subscriberStatus?: Contact["subscriberStatus"];
}

export const queueOutboxJob = async (input: {
	readonly jobType: string;
	readonly priority?: number;
	readonly scheduledAt?: string;
	readonly dedupeKey?: string;
	readonly payload?: Json;
	readonly maxAttempts?: number;
}): Promise<OutboxJob> => {
	if (isSupabaseMode()) {
		return queueOutboxJobInSupabase(createAdminClient(), input);
	}

	const job = appendOutboxJob({
		jobType: input.jobType,
		status: "pending",
		priority: input.priority ?? 100,
		scheduledAt: input.scheduledAt ?? nowIso(),
		attemptCount: 0,
		maxAttempts: input.maxAttempts ?? 10,
		dedupeKey: input.dedupeKey,
		payloadSummary: summarizeJobPayload(input.payload),
	});
	appendAuditLog({
		actorType: "system",
		action: "outbox.queued",
		entityType: "outbox_job",
		entityId: job.id,
		summary: `Queued outbox job ${job.id} (${job.jobType}).`,
	});
	return job;
};

export const appendOutboundMessage = async (
	conversationId: string,
	input: AppendOutboundMessageInput,
): Promise<Message | null> => {
	if (isSupabaseMode()) {
		return appendOutboundMessageInSupabase(
			createAdminClient(),
			conversationId,
			input,
		);
	}

	const conversation = conversations.find(
		(entry) => entry.id === conversationId,
	);
	if (!conversation) {
		return null;
	}
	const createdAt = nowIso();
	const message: Message = {
		id: randomUUID(),
		direction: "outbound",
		deliveryStatus: "queued",
		sendMode: input.sendMode,
		authorLabel: "Operator",
		body: input.body,
		createdAt,
		templateName: input.templateName,
	};
	conversations = conversations.map((entry) =>
		entry.id === conversationId
			? {
					...entry,
					lastMessageAt: createdAt,
					messages: [...entry.messages, message],
				}
			: entry,
	);
	await queueOutboxJob({
		jobType: "message.dispatch",
		priority: input.sendMode === "template" ? 40 : 80,
		dedupeKey: `${conversationId}:${message.id}`,
		payload: {
			body: input.body,
			conversationId,
			sendMode: input.sendMode,
			templateName: input.templateName,
		},
	});
	appendAuditLog({
		actorType: "operator",
		action: "message.queued",
		entityType: "message",
		entityId: message.id,
		summary:
			input.sendMode === "template"
				? `Queued template send in conversation ${conversationId}.`
				: `Queued freeform reply in conversation ${conversationId}.`,
	});
	return clone(message);
};

export const syncContact = async (
	input: ContactSyncInput,
): Promise<{
	readonly mode: "created" | "updated";
	readonly contact: Contact;
}> => {
	if (isSupabaseMode()) {
		return syncContactInSupabase(createAdminClient(), input);
	}

	const existing =
		contacts.find(
			(contact) =>
				contact.externalReferenceId === input.externalReferenceId ||
				contact.phoneNumber === input.phoneNumber,
		) ?? null;
	if (existing) {
		const updatedContact: Contact = {
			...existing,
			externalReferenceId:
				input.externalReferenceId ?? existing.externalReferenceId,
			name: input.displayName ?? existing.name,
			phoneNumber: input.phoneNumber,
			email: input.email ?? existing.email,
			locale: input.locale ?? existing.locale,
			subscriberStatus: input.subscriberStatus ?? existing.subscriberStatus,
		};
		contacts = contacts.map((contact) =>
			contact.id === existing.id ? updatedContact : contact,
		);
		conversations = conversations.map((conversation) =>
			conversation.contact.id === existing.id
				? { ...conversation, contact: updatedContact }
				: conversation,
		);
		appendAuditLog({
			actorType: "integration",
			action: "contact.updated",
			entityType: "contact",
			entityId: existing.id,
			summary: `Updated contact ${existing.externalReferenceId ?? existing.phoneNumber} from compatibility sync.`,
		});
		return { mode: "updated", contact: clone(updatedContact) };
	}
	const contact: Contact = {
		id: randomUUID(),
		externalReferenceId:
			input.externalReferenceId ?? `twenty-contact-${Date.now()}`,
		name: input.displayName ?? "Unknown contact",
		phoneNumber: input.phoneNumber,
		email: input.email,
		locale: input.locale ?? "en-US",
		subscriberStatus: input.subscriberStatus ?? "pending",
		totalOrders: 0,
		lifetimeValue: 0,
		notes: [],
		tags: [],
	};
	contacts = [contact, ...contacts];
	appendAuditLog({
		actorType: "integration",
		action: "contact.created",
		entityType: "contact",
		entityId: contact.id,
		summary: `Created contact ${contact.externalReferenceId} from compatibility sync.`,
	});
	return { mode: "created", contact: clone(contact) };
};

export const recordWebhookDelivery = async (input: {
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
}): Promise<WebhookDelivery> => {
	if (isSupabaseMode()) {
		return recordWebhookDeliveryInSupabase(createAdminClient(), input);
	}

	const timestamp = nowIso();
	const delivery: WebhookDelivery = {
		id: randomUUID(),
		source: input.source ?? "meta",
		direction: input.direction ?? "inbound",
		topic: input.topic,
		deliveryId: input.deliveryId,
		dedupeKey: input.dedupeKey,
		signatureValid: input.signatureValid ?? false,
		processingStatus: input.processingStatus ?? "received",
		attemptCount: input.attemptCount ?? 1,
		lastError: input.lastError,
		receivedAt: timestamp,
		processedAt: input.processingStatus === "processed" ? timestamp : undefined,
		payloadSummary: summarizePayload(input.payload),
	};
	webhookDeliveries = [delivery, ...webhookDeliveries];
	appendAuditLog({
		actorType: "system",
		action: delivery.signatureValid ? "webhook.accepted" : "webhook.rejected",
		entityType: "webhook_delivery",
		entityId: delivery.id,
		summary: delivery.signatureValid
			? `Recorded ${delivery.source} webhook for topic ${delivery.topic ?? "unknown"}.`
			: `Rejected ${delivery.source} webhook because signature validation failed.`,
	});
	return clone(delivery);
};

export const recordWebhookEvent = async (
	input: RecordWebhookEventInput,
): Promise<{
	readonly id: string;
	readonly source: string;
	readonly topic?: string;
	readonly signatureValid: boolean;
	readonly receivedAt: string;
	readonly payload: Json;
}> => {
	if (isSupabaseMode()) {
		return recordWebhookEventInSupabase(createAdminClient(), input);
	}

	const payload =
		input.payload &&
		typeof input.payload === "object" &&
		!Array.isArray(input.payload)
			? (input.payload as Record<string, unknown>)
			: null;
	const delivery = await recordWebhookDelivery({
		source: input.source,
		direction: input.direction,
		topic: input.topic,
		deliveryId: input.deliveryId ?? undefined,
		dedupeKey: input.dedupeKey ?? undefined,
		signatureValid: input.signatureValid,
		processingStatus:
			input.processingStatus ?? (input.signatureValid ? "processed" : "failed"),
		attemptCount: input.attemptCount,
		lastError:
			input.lastError ??
			(input.signatureValid ? undefined : "invalid_signature"),
		payload,
	});
	return {
		id: delivery.id,
		source: delivery.source,
		topic: delivery.topic,
		signatureValid: delivery.signatureValid,
		receivedAt: delivery.receivedAt,
		payload: input.payload,
	};
};

export const getWebhookEventById = async (
	webhookId: string,
): Promise<WebhookDelivery | null> => {
	if (isSupabaseMode()) {
		return getWebhookEventByIdFromSupabase(createAdminClient(), webhookId);
	}

	return clone(webhookDeliveries.find(({ id }) => id === webhookId) ?? null);
};

export interface IngestMetaWebhookResult {
	readonly accepted: boolean;
	readonly mode: "mock" | "supabase";
	readonly duplicate: boolean;
	readonly webhookEventId: string;
	readonly processedMessages: number;
	readonly processedStatuses: number;
	readonly receivedAt: string;
}

export const ingestMetaWebhook = async (
	input: RecordWebhookEventInput,
): Promise<IngestMetaWebhookResult> => {
	if (isSupabaseMode()) {
		return ingestMetaWebhookInSupabase(
			createAdminClient(),
			input,
		) as Promise<IngestMetaWebhookResult>;
	}

	const event = await recordWebhookEvent(input);
	return {
		accepted: true,
		mode: "mock",
		duplicate: false,
		webhookEventId: event.id,
		processedMessages:
			input.payload &&
			typeof input.payload === "object" &&
			!Array.isArray(input.payload)
				? summarizePayload(input.payload as Record<string, unknown>).entryCount
				: 0,
		processedStatuses: 0,
		receivedAt: event.receivedAt,
	};
};

export const replayWebhookDelivery = async (
	webhookDeliveryId: string,
): Promise<{
	readonly delivery: WebhookDelivery;
	readonly job: OutboxJob;
} | null> => {
	if (isSupabaseMode()) {
		return replayWebhookDeliveryInSupabase(
			createAdminClient(),
			webhookDeliveryId,
		);
	}

	const existing = webhookDeliveries.find(({ id }) => id === webhookDeliveryId);
	if (!existing) {
		return null;
	}
	const replayedDelivery: WebhookDelivery = {
		...existing,
		attemptCount: existing.attemptCount + 1,
		lastError: undefined,
		processingStatus: "queued",
		receivedAt: nowIso(),
	};
	webhookDeliveries = webhookDeliveries.map((delivery) =>
		delivery.id === webhookDeliveryId ? replayedDelivery : delivery,
	);
	const job = await queueOutboxJob({
		jobType: "webhook.replay",
		dedupeKey: `replay:${webhookDeliveryId}:${replayedDelivery.attemptCount}`,
		priority: 10,
		payload: { webhookDeliveryId },
	});
	appendAuditLog({
		actorType: "operator",
		action: "webhook.replayed",
		entityType: "webhook_delivery",
		entityId: webhookDeliveryId,
		summary: `Queued replay for webhook delivery ${webhookDeliveryId}.`,
	});
	return { delivery: clone(replayedDelivery), job };
};

export const replayWebhookEvent = async (
	webhookId: string,
): Promise<{
	readonly replayedFromId: string;
	readonly webhookEvent: WebhookDelivery;
	readonly outboxJob: OutboxJob;
} | null> => {
	if (isSupabaseMode()) {
		return replayWebhookEventInSupabase(createAdminClient(), webhookId);
	}

	const replay = await replayWebhookDelivery(webhookId);

	if (!replay) {
		return null;
	}

	return {
		replayedFromId: webhookId,
		webhookEvent: replay.delivery,
		outboxJob: replay.job,
	};
};

export type { Database } from "../types";
