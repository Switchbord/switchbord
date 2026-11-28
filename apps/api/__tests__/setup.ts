import { randomUUID } from "node:crypto";
import { vi } from "vitest";

// Mock @repo/security so tests don't need ARCJET_KEY
vi.mock("@repo/security", () => ({
	secure: vi.fn().mockResolvedValue(undefined),
	secureWebhook: vi.fn().mockResolvedValue(undefined),
	securePublicApi: vi.fn().mockResolvedValue(undefined),
	secureApiWithWorkspaceLimit: vi.fn().mockResolvedValue(undefined),
}));

// Mock @repo/database at module level so all tests get fake implementations
// instead of trying to hit a real Supabase instance.
vi.mock("@repo/database", () => {
	const nowIso = () => new Date().toISOString();

	const mockWebhookDelivery = (overrides: Record<string, unknown> = {}) => ({
		id: randomUUID(),
		source: "meta",
		direction: "inbound" as const,
		topic: "messages",
		deliveryId: undefined,
		dedupeKey: undefined,
		signatureValid: true,
		processingStatus: "processed" as const,
		attemptCount: 1,
		lastError: undefined,
		receivedAt: nowIso(),
		processedAt: nowIso(),
		payloadSummary: { object: "whatsapp_business_account", entryCount: 1 },
		...overrides,
	});

	const mockOutboxJob = (overrides: Record<string, unknown> = {}) => ({
		id: randomUUID(),
		jobType: "process_webhook_event",
		status: "pending" as const,
		priority: 100,
		scheduledAt: nowIso(),
		attemptCount: 0,
		maxAttempts: 10,
		dedupeKey: undefined,
		payloadSummary: "No payload",
		...overrides,
	});

	const mockAuditEntry = (overrides: Record<string, unknown> = {}) => ({
		id: randomUUID(),
		createdAt: nowIso(),
		actorType: "system",
		action: "webhook.accepted",
		entityType: "webhook_delivery",
		entityId: randomUUID(),
		summary: "Recorded webhook.",
		...overrides,
	});

	return {
		createAdminClient: vi.fn().mockReturnValue({
			from: () => ({
				select: () => ({
					order: () => ({
						limit: () => ({
							maybeSingle: async () => ({
								data: { id: "ws-test" },
								error: null,
							}),
						}),
					}),
				}),
			}),
		}),
		createAnonClient: vi.fn(),
		listContacts: vi.fn().mockResolvedValue([]),
		listTemplates: vi.fn().mockResolvedValue([]),
		listCampaigns: vi.fn().mockResolvedValue([]),
		createCampaign: vi
			.fn()
			.mockRejectedValue(new Error("not implemented in test")),
		launchCampaign: vi
			.fn()
			.mockRejectedValue(new Error("not implemented in test")),
		pauseCampaign: vi
			.fn()
			.mockRejectedValue(new Error("not implemented in test")),
		syncTemplatesFromMeta: vi.fn().mockResolvedValue({ synced: 0, errors: [] }),
		listJourneys: vi.fn().mockResolvedValue([]),
		listConversations: vi.fn().mockResolvedValue([]),
		getRuntimeIdentity: vi.fn().mockReturnValue({
			buildVersion: "test",
			environment: "development",
		}),
		getRuntimeStatus: vi.fn().mockResolvedValue({
			buildVersion: "test",
			environment: "development",
			providerApiVersion: "v25.0",
			webhookMode: "supabase",
			queueBacklog: 0,
			failedWebhookCount: 0,
			activeCampaigns: 0,
		}),
		getWorkspaceContext: vi.fn().mockResolvedValue({
			id: "ws-test",
			slug: "default",
			name: "Test Workspace",
			locale: "en-US",
			timezone: "UTC",
		}),
		getWorkspaceAccessSettings: vi.fn().mockResolvedValue({
			provisioningMode: "invite_only",
			invites: [],
			members: [],
		}),
		resolveOperatorWorkspaceAccess: vi.fn().mockResolvedValue({
			status: "active",
			workspace: {
				id: "ws-test",
				slug: "default",
				name: "Test Workspace",
				locale: "en-US",
				timezone: "UTC",
			},
			role: "owner",
			provisioningMode: "invite_only",
			nextStep: "Continue to workspace setup.",
		}),
		getSettingsOverview: vi.fn().mockResolvedValue({
			workspace: { name: "Test", locale: "en-US", timezone: "UTC" },
			channel: {
				displayName: "Test",
				phoneNumberE164: "+1555",
				isActive: true,
			},
			customerData: { retentionDays: 90 },
			billing: { plan: "free" },
			developer: { credentials: [], integrations: [] },
			access: { provisioningMode: "invite_only", invites: [], members: [] },
			onboarding: {
				complete: false,
				completedCount: 0,
				totalCount: 5,
				nextStep: "Setup",
				checklist: [],
			},
		}),
		getWorkspaceRole: vi.fn().mockResolvedValue("owner"),
		createWorkspaceInvite: vi.fn().mockResolvedValue({}),
		revokeWorkspaceInvite: vi.fn().mockResolvedValue({}),
		updateWorkspaceProfile: vi.fn().mockResolvedValue({}),
		updateChannelSettings: vi.fn().mockResolvedValue({}),
		updateCustomerDataSettings: vi.fn().mockResolvedValue({}),
		updateBillingSettings: vi.fn().mockResolvedValue({}),
		updateDeveloperIntegrations: vi.fn().mockResolvedValue({}),
		updateWorkspaceSecrets: vi.fn().mockResolvedValue({}),
		validateWorkspaceSecrets: vi.fn().mockResolvedValue({}),
		readWorkspaceSecret: vi
			.fn()
			.mockImplementation(async ({ kind }: { kind: string }) => {
				if (kind === "widget-identity-secret") return "widget-secret-123456";
				if (kind === "webhook-signing-secret")
					return process.env.WEBHOOK_SIGNATURE_SECRET;
				if (kind === "meta-verify-token")
					return process.env.META_WEBHOOK_VERIFY_TOKEN;
				return process.env.WHATSAPP_META_ACCESS_TOKEN;
			}),
		resolveWorkspaceSecret: vi.fn().mockImplementation(async (kind: string) => {
			if (kind === "widget-identity-secret") return "widget-secret-123456";
			if (kind === "webhook-signing-secret") {
				return process.env.WEBHOOK_SIGNATURE_SECRET;
			}
			if (kind === "meta-verify-token") {
				return process.env.META_WEBHOOK_VERIFY_TOKEN;
			}
			return process.env.WHATSAPP_META_ACCESS_TOKEN;
		}),
		resolveWorkspaceByPhoneNumberId: vi.fn().mockResolvedValue("ws-test"),
		resolveWorkspaceByWabaId: vi.fn().mockResolvedValue("ws-test"),
		// BORD-1131: tri-state lookups used by Meta webhook ingest.
		lookupWorkspaceByPhoneNumberId: vi
			.fn()
			.mockResolvedValue({ kind: "found", workspaceId: "ws-test" }),
		lookupWorkspaceByWabaId: vi
			.fn()
			.mockResolvedValue({ kind: "found", workspaceId: "ws-test" }),
		// Every workspace owning a WABA (ingress refuses a delivery naming one
		// owned by another workspace). No owners by default.
		listActiveWorkspacesOwningWabas: vi
			.fn()
			.mockResolvedValue({ kind: "ok", workspaceIds: [] }),
		// Fail-safe single-tenant decision (hosted unless a test says otherwise).
		isSingleTenantSelfHosted: vi.fn().mockResolvedValue(false),
		resolveDeploymentMode: vi.fn().mockResolvedValue("hosted"),
		// Pinned storage's phone rule, used by ingest's D-7 check.
		lookupPinnedPhoneRouting: vi.fn().mockResolvedValue({ kind: "owned" }),
		listWebhookDeliveries: vi.fn().mockResolvedValue([
			mockWebhookDelivery(),
			mockWebhookDelivery({
				processingStatus: "failed",
				signatureValid: false,
			}),
		]),
		listWebhookEvents: vi.fn().mockResolvedValue([mockWebhookDelivery()]),
		validateApiKey: vi.fn().mockResolvedValue(null),
		getWebsiteWidgetChannelBySlugForWorkspace: vi.fn().mockResolvedValue(null),
		getWebsiteWidgetChannelPublicBySlug: vi.fn().mockResolvedValue(null),
		createWebsiteWidgetSessionForWorkspace: vi
			.fn()
			.mockRejectedValue(new Error("not implemented in test")),
		updateWebsiteWidgetVisitorIdentityForWorkspace: vi
			.fn()
			.mockRejectedValue(new Error("not implemented in test")),
		appendWebsiteWidgetVisitorMessageForWorkspace: vi
			.fn()
			.mockRejectedValue(new Error("not implemented in test")),
		readWebsiteWidgetSessionByTokenForWorkspace: vi.fn().mockResolvedValue({
			id: "11111111-1111-4111-8111-111111111111",
			workspace_id: "ws-1",
			channel_id: "channel-widget-1",
			visitor_id: "visitor-row-1",
			conversation_id: "conversation-1",
			contact_id: "contact-1",
			identity_state: "anonymous",
		}),
		listWebsiteWidgetMessagesForWorkspace: vi.fn().mockResolvedValue([]),
		processInboundWebhook: vi.fn().mockResolvedValue(null),
		signInboundWebhookPayload: vi.fn(),
		createApiKey: vi.fn().mockResolvedValue({}),
		listApiKeys: vi.fn().mockResolvedValue([]),
		revokeApiKey: vi.fn().mockResolvedValue({}),
		deleteApiKey: vi.fn().mockResolvedValue(undefined),
		listWebhookRejections: vi.fn().mockResolvedValue([]),
		listOutboxJobs: vi
			.fn()
			.mockResolvedValue([
				mockOutboxJob(),
				mockOutboxJob({ status: "completed" }),
			]),
		listAccountAlerts: vi.fn().mockResolvedValue([
			{
				id: randomUUID(),
				severity: "high",
				status: "open",
				type: "webhook.failed",
				description: "Webhook processing failed",
				createdAt: nowIso(),
			},
		]),
		claimNextOutboxJob: vi.fn().mockResolvedValue(
			mockOutboxJob({
				status: "running",
				startedAt: nowIso(),
				attemptCount: 1,
			}),
		),
		completeOutboxJob: vi.fn().mockImplementation(async (jobId: string) => ({
			...mockOutboxJob({ status: "completed", finishedAt: nowIso() }),
			id: jobId,
		})),
		failOutboxJob: vi
			.fn()
			.mockImplementation(async (jobId: string, errorMessage: string) => ({
				...mockOutboxJob({
					status: "failed",
					finishedAt: nowIso(),
					lastError: errorMessage,
				}),
				id: jobId,
			})),
		executeOutboxJob: vi.fn().mockImplementation(async (jobId: string) => ({
			jobType: "process_webhook_event",
			summary: `executed ${jobId}`,
		})),
		// BORD-616: tests that import OUTBOX_PRIORITY from "@repo/database"
		// (e.g. apps/api/lib/meta-webhook.ts) need it available on the mock.
		OUTBOX_PRIORITY: {
			WEBHOOK_INGEST: 10,
			WEBHOOK_REPLAY: 10,
			OPERATOR_DISPATCH: 10,
			TEMPLATE_DISPATCH: 40,
		},
		listAuditLogEntries: vi.fn().mockResolvedValue([mockAuditEntry()]),
		getOperationsSnapshot: vi.fn().mockResolvedValue({
			webhookQueueDepth: 0,
			pendingOutboxJobs: 1,
			failedOutboxJobs: 0,
			unresolvedWebhookFailures: 0,
			auditEntriesLast24Hours: 1,
			noTrafficDiagnostics: {
				lookbackWindowHours: 24,
				latestWebhookReceivedAt: nowIso(),
				webhooksReceivedInLookbackWindow: 1,
				validSignaturesInLookbackWindow: 1,
				invalidSignaturesInLookbackWindow: 0,
				workspaceName: "Test Workspace",
				workspaceSlug: "default",
				channelResolved: true,
				channelId: "channel-test",
				channelDisplayName: "Primary channel",
				channelPhoneNumberId: "phone-1",
				channelWabaId: "waba-1",
				channelIsActive: true,
			},
		}),
		getConversationById: vi.fn().mockResolvedValue(null),
		listConversationMessagesByOffset: vi.fn().mockResolvedValue(null),
		getInboxSummary: vi.fn().mockResolvedValue({
			totalConversations: 0,
			openConversations: 0,
			pendingConversations: 0,
			templateOnlyConversations: 0,
			resolvedConversations: 0,
			unreadMessages: 0,
			contactCount: 0,
			templateCount: 0,
			activeCampaignCount: 0,
		}),
		queueOutboxJob: vi
			.fn()
			.mockImplementation(async (input: Record<string, unknown>) => ({
				...mockOutboxJob(),
				jobType: input.jobType ?? "unknown",
				dedupeKey: input.dedupeKey,
				priority: input.priority ?? 100,
			})),
		appendOutboundMessage: vi.fn().mockResolvedValue(null),
		sendTransactionalTemplate: vi
			.fn()
			.mockImplementation(async (input: Record<string, unknown>) => ({
				contactId: "contact-template-send",
				conversationId: "conversation-template-send",
				messageId: "message-template-send",
				clientMessageId:
					input.clientMessageId ??
					input.idempotencyKey ??
					"generated-client-id",
				status: "queued" as const,
				reused: false,
				idempotent: Boolean(input.clientMessageId ?? input.idempotencyKey),
			})),
		syncContact: vi
			.fn()
			.mockImplementation(async (input: Record<string, unknown>) => ({
				mode: "updated" as const,
				contact: {
					id: randomUUID(),
					externalReferenceId: input.externalReferenceId ?? "ext-1",
					name: input.displayName ?? "Test Contact",
					phoneNumber: input.phoneNumber ?? "+1555",
					email: input.email,
					locale: input.locale ?? "en-US",
					subscriberStatus: input.subscriberStatus ?? "subscribed",
					totalOrders: 0,
					lifetimeValue: 0,
					notes: [],
					tags: [],
				},
			})),
		recordWebhookDelivery: vi
			.fn()
			.mockImplementation(async (input: Record<string, unknown>) =>
				mockWebhookDelivery({
					source: input.source,
					signatureValid: input.signatureValid,
					processingStatus: input.processingStatus,
				}),
			),
		recordWebhookEvent: vi
			.fn()
			.mockImplementation(async (input: Record<string, unknown>) => ({
				id: randomUUID(),
				source: input.source ?? "meta",
				topic: input.topic,
				signatureValid: input.signatureValid ?? false,
				receivedAt: nowIso(),
				payload: input.payload ?? {},
				phoneNumberId: input.phoneNumberId,
				wabaId: input.wabaId,
			})),
		getWebhookEventById: vi.fn().mockResolvedValue(null),
		ingestMetaWebhook: vi.fn().mockImplementation(async () => ({
			accepted: true,
			mode: "supabase" as const,
			duplicate: false,
			webhookEventId: randomUUID(),
			processedMessages: 1,
			processedStatuses: 0,
			receivedAt: nowIso(),
		})),
		replayWebhookDelivery: vi
			.fn()
			.mockImplementation(async (webhookDeliveryId: string) => ({
				delivery: mockWebhookDelivery({
					id: webhookDeliveryId,
					processingStatus: "queued",
					attemptCount: 2,
				}),
				job: mockOutboxJob({ jobType: "webhook.replay" }),
			})),
		replayWebhookEvent: vi
			.fn()
			.mockImplementation(async (webhookId: string) => ({
				replayedFromId: webhookId,
				webhookEvent: mockWebhookDelivery({
					processingStatus: "queued",
					attemptCount: 2,
				}),
				outboxJob: mockOutboxJob({ jobType: "webhook.replay" }),
			})),
	};
});
