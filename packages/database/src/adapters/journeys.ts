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

import { expectData } from "./shared";
import { resolveWorkspaceContext } from "./workspaces";

// ─── JOURNEYS domain ───

export const mapJourneyStatus = (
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

