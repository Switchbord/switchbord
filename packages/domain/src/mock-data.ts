import type {
	AuditLogEntry,
	BillingSettings,
	Campaign,
	ChannelSettingsSummary,
	Contact,
	Conversation,
	CustomerDataSettings,
	DeveloperSettings,
	Journey,
	OnboardingStatus,
	OutboxJob,
	RuntimeStatus,
	SettingsOverview,
	Tag,
	Template,
	WebhookDelivery,
	WorkspaceAccessSettings,
	WorkspaceContext,
} from "./types";

const tags = {
	vip: { id: "tag-vip", label: "VIP", tone: "accent" },
	payments: { id: "tag-payments", label: "Payments", tone: "warning" },
	support: { id: "tag-support", label: "Support", tone: "neutral" },
	checkout: { id: "tag-checkout", label: "Checkout", tone: "warning" },
	blocked: { id: "tag-blocked", label: "Blocked", tone: "danger" },
} satisfies Record<string, Tag>;

export const mockContacts: readonly Contact[] = [
	{
		id: "contact-ava",
		externalReferenceId: "twenty-person-1001",
		name: "Ava Callahan",
		phoneNumber: "+15551230001",
		email: "ava@example.com",
		locale: "en-US",
		subscriberStatus: "subscribed",
		totalOrders: 18,
		lifetimeValue: 8200,
		lastInboundAt: "2026-03-22T09:21:00Z",
		lastOutboundAt: "2026-03-22T09:24:00Z",
		notes: [
			{
				id: "note-ava-1",
				authorName: "Nadia",
				createdAt: "2026-03-21T15:42:00Z",
				body: "Prefers invoice links over PDF attachments.",
			},
		],
		tags: [tags.vip, tags.payments],
	},
	{
		id: "contact-rey",
		externalReferenceId: "twenty-person-1002",
		name: "Rey Carter",
		phoneNumber: "+15551230002",
		email: "rey@example.com",
		locale: "en-GB",
		subscriberStatus: "subscribed",
		totalOrders: 3,
		lifetimeValue: 540,
		lastInboundAt: "2026-03-22T09:16:00Z",
		lastOutboundAt: "2026-03-22T09:15:00Z",
		notes: [
			{
				id: "note-rey-1",
				authorName: "Amir",
				createdAt: "2026-03-22T09:18:00Z",
				body: "Checkout failures concentrated on mobile Safari.",
			},
		],
		tags: [tags.support, tags.checkout],
	},
	{
		id: "contact-lina",
		externalReferenceId: "twenty-person-1003",
		name: "Lina Duarte",
		phoneNumber: "+5511999999999",
		email: "lina@example.com",
		locale: "pt-BR",
		subscriberStatus: "blocked",
		totalOrders: 1,
		lifetimeValue: 72,
		lastInboundAt: "2026-03-22T08:52:00Z",
		notes: [
			{
				id: "note-lina-1",
				authorName: "System",
				createdAt: "2026-03-22T08:53:00Z",
				body: "STOP received. Contact suppressed from marketing sends.",
			},
		],
		tags: [tags.blocked],
	},
];

export const mockTemplates: readonly Template[] = [
	{
		id: "template-1",
		name: "billing_followup_v3",
		category: "utility",
		locale: "en-US",
		status: "approved",
		variables: ["customer_name", "checkout_url"],
		preview: "Hi {{customer_name}}, your secure invoice link is ready.",
		lastSyncedAt: "2026-03-22T08:00:00Z",
	},
	{
		id: "template-2",
		name: "cart_recovery_v2",
		category: "marketing",
		locale: "pt-BR",
		status: "approved",
		variables: ["first_name", "discount_code"],
		preview: "Ola {{first_name}}, finalize seu pedido com 10% off.",
		lastSyncedAt: "2026-03-22T08:00:00Z",
	},
	{
		id: "template-3",
		name: "otp_login_v1",
		category: "authentication",
		locale: "en-US",
		status: "approved",
		variables: ["code"],
		preview: "Your login code is {{code}}.",
		lastSyncedAt: "2026-03-22T08:00:00Z",
	},
];

export const mockWorkspaceContext: WorkspaceContext = {
	id: "workspace-default",
	slug: "gb-whatsapp-platform",
	name: "GB WhatsApp Platform",
	locale: "en-GB",
	timezone: "Europe/Rome",
};

export const mockChannelSettings: ChannelSettingsSummary = {
	id: "channel-default",
	provider: "meta_whatsapp_cloud",
	displayName: "GB Passenger Support",
	phoneNumberE164: "+15551230000",
	qualityRating: "GREEN",
	throughputTier: "STANDARD",
	isActive: true,
};

export const mockCustomerDataSettings: CustomerDataSettings = {
	retentionWindowDays: 365,
	exportCadence: "weekly",
	deletionRequestEmail: "privacy@gb.example",
	piiAccess: "standard",
	allowCsvExports: true,
};

export const mockBillingSettings: BillingSettings = {
	planName: "Internal migration",
	billingEmail: "finance@gb.example",
	billingInterval: "monthly",
	invoiceReference: "GB-WAP-INT",
	purchaseOrderNumber: "PO-CHARLES-BCP",
	taxId: "GB-INT-001",
};

export const mockDeveloperSettings: DeveloperSettings = {
	endpoints: [
		{
			id: "app",
			label: "Operator app",
			kind: "app",
			purpose: "Primary operator surface for inbox, runtime, and settings.",
			url: "http://localhost:3000",
		},
		{
			id: "api",
			label: "Control plane API",
			kind: "api",
			purpose: "Management and compatibility ingress for the platform.",
			url: "http://localhost:3002",
		},
		{
			id: "meta-webhook",
			label: "Meta webhook",
			kind: "webhook",
			purpose: "Inbound provider status and message ingress.",
			url: "http://localhost:3002/webhooks/meta",
		},
		{
			id: "docs",
			label: "Docs",
			kind: "docs",
			purpose: "Mintlify docs surface for operators and developers.",
			url: "http://localhost:3004",
		},
	],
	credentials: [
		{
			id: "supabase-publishable",
			label: "Supabase publishable key",
			description: "Browser-safe auth bootstrap key.",
			configured: true,
			source: "environment",
			managedBy: "platform",
			validationStatus: "valid",
		},
		{
			id: "supabase-server",
			label: "Supabase server key",
			description: "Privileged server-side access for app and workers.",
			configured: true,
			source: "environment",
			managedBy: "platform",
			validationStatus: "valid",
		},
		{
			id: "meta-access-token",
			label: "Meta access token",
			description: "Outbound provider dispatch token.",
			configured: false,
			source: "missing",
			managedBy: "workspace",
			validationStatus: "unknown",
		},
		{
			id: "webhook-signing-secret",
			label: "Webhook signing secret",
			description: "Inbound webhook signature validation secret.",
			configured: false,
			source: "missing",
			managedBy: "workspace",
			validationStatus: "unknown",
		},
		{
			id: "meta-verify-token",
			label: "Meta verify token",
			description: "Webhook verification challenge token.",
			configured: false,
			source: "missing",
			managedBy: "workspace",
			validationStatus: "unknown",
		},
	],
	integrations: [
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
			endpointUrl: "https://crm.gb.example",
			notes: "Custom contact and trigger integration.",
		},
		{
			id: "emarsys",
			name: "Emarsys",
			category: "marketing",
			status: "planned",
			enabled: false,
			endpointUrl: "",
			notes: "Partner event ingestion for special occasions and audience sync.",
		},
		{
			id: "zendesk",
			name: "Zendesk",
			category: "support",
			status: "attention",
			enabled: false,
			endpointUrl: "",
			notes: "Service-desk handoff path not yet wired.",
		},
	],
};

export const mockOnboardingStatus: OnboardingStatus = {
	complete: false,
	completedCount: 2,
	totalCount: 5,
	nextStep:
		"Add Meta provider credentials and validate the channel connection.",
	checklist: [
		{
			id: "workspace-profile",
			label: "Workspace profile",
			description: "Workspace name, locale, and timezone are set.",
			complete: true,
			actionLabel: "Review general settings",
		},
		{
			id: "channel-identity",
			label: "Channel identity",
			description: "A WhatsApp channel is attached to the workspace.",
			complete: true,
			actionLabel: "Review general settings",
		},
		{
			id: "meta-access-token",
			label: "Meta access token",
			description: "Store a workspace-managed token for outbound sends.",
			complete: false,
			actionLabel: "Add token",
		},
		{
			id: "webhook-signing-secret",
			label: "Webhook signing secret",
			description:
				"Store the x-hub-signature validation secret for inbound webhooks.",
			complete: false,
			actionLabel: "Add secret",
		},
		{
			id: "meta-verify-token",
			label: "Meta verify token",
			description:
				"Store the challenge token used during Meta webhook verification.",
			complete: false,
			actionLabel: "Add token",
		},
	],
};

export const mockWorkspaceAccessSettings: WorkspaceAccessSettings = {
	provisioningMode: "first_claim",
	members: [
		{
			userId: "operator-owner",
			email: "owner@gb.example",
			role: "owner",
			joinedAt: "2026-03-20T08:00:00Z",
		},
		{
			userId: "operator-dev",
			email: "dev@gb.example",
			role: "developer",
			joinedAt: "2026-03-21T10:30:00Z",
		},
	],
	invites: [
		{
			id: "invite-ops-1",
			email: "ops@gb.example",
			role: "agent",
			status: "pending",
			createdAt: "2026-03-24T12:00:00Z",
			expiresAt: "2026-04-07T12:00:00Z",
		},
	],
};

export const mockSettingsOverview: SettingsOverview = {
	workspace: mockWorkspaceContext,
	channel: mockChannelSettings,
	customerData: mockCustomerDataSettings,
	billing: mockBillingSettings,
	developer: mockDeveloperSettings,
	onboarding: mockOnboardingStatus,
	access: mockWorkspaceAccessSettings,
};

export const mockConversations: readonly Conversation[] = [
	{
		id: "conv-ava",
		contact: mockContacts[0],
		subject: "Invoice follow-up",
		assignmentStatus: "assigned",
		status: "open",
		assignee: {
			id: "operator-nadia",
			name: "Nadia",
			email: "nadia@example.com",
			role: "agent",
		},
		queue: "Billing",
		unreadCount: 2,
		lastMessageAt: "2026-03-22T09:24:00Z",
		serviceWindowClosesAt: "2026-03-23T09:21:00Z",
		serviceWindowState: "open",
		tags: [tags.vip, tags.payments],
		notes: mockContacts[0].notes,
		quickActions: [
			{
				id: "quick-billing-link",
				label: "Send invoice link",
				description: "Dispatch approved utility template with checkout link.",
				tone: "success",
				templateId: "template-1",
			},
		],
		messages: [
			{
				id: "msg-ava-1",
				direction: "inbound",
				deliveryStatus: "read",
				authorLabel: "Ava Callahan",
				body: "Please send me the latest invoice.",
				createdAt: "2026-03-22T09:21:00Z",
			},
			{
				id: "msg-ava-2",
				direction: "outbound",
				deliveryStatus: "delivered",
				sendMode: "freeform",
				authorLabel: "Nadia",
				body: "Invoice is on its way now.",
				createdAt: "2026-03-22T09:23:00Z",
			},
		],
	},
	{
		id: "conv-rey",
		contact: mockContacts[1],
		subject: "Checkout support",
		assignmentStatus: "assigned",
		status: "pending",
		assignee: {
			id: "operator-amir",
			name: "Amir",
			email: "amir@example.com",
			role: "agent",
		},
		queue: "Support",
		unreadCount: 0,
		lastMessageAt: "2026-03-22T09:16:00Z",
		serviceWindowClosesAt: "2026-03-23T09:16:00Z",
		serviceWindowState: "open",
		tags: [tags.support, tags.checkout],
		notes: mockContacts[1].notes,
		quickActions: [
			{
				id: "quick-escalate-checkout",
				label: "Escalate to engineering",
				description: "Hand off checkout issue to engineering queue.",
				tone: "warning",
			},
		],
		messages: [
			{
				id: "msg-rey-1",
				direction: "outbound",
				deliveryStatus: "sent",
				sendMode: "freeform",
				authorLabel: "Amir",
				body: "What happened when you submitted?",
				createdAt: "2026-03-22T09:15:00Z",
			},
			{
				id: "msg-rey-2",
				direction: "inbound",
				deliveryStatus: "read",
				authorLabel: "Rey Carter",
				body: "The payment stage crashed.",
				createdAt: "2026-03-22T09:16:00Z",
			},
		],
	},
	{
		id: "conv-lina",
		contact: mockContacts[2],
		subject: "Compliance suppression",
		assignmentStatus: "unassigned",
		status: "resolved",
		queue: "Compliance",
		unreadCount: 0,
		lastMessageAt: "2026-03-22T08:52:00Z",
		serviceWindowClosesAt: "2026-03-23T08:52:00Z",
		serviceWindowState: "template_only",
		draftError:
			"Contact is blocked after STOP. Only compliance-safe actions allowed.",
		tags: [tags.blocked],
		notes: mockContacts[2].notes,
		quickActions: [
			{
				id: "quick-view-suppression",
				label: "View suppression audit",
				description: "Open opt-out audit history for this contact.",
				tone: "neutral",
			},
		],
		messages: [
			{
				id: "msg-lina-1",
				direction: "inbound",
				deliveryStatus: "read",
				authorLabel: "Lina Duarte",
				body: "STOP",
				createdAt: "2026-03-22T08:52:00Z",
			},
		],
	},
];

export const mockCampaigns: readonly Campaign[] = [
	{
		id: "campaign-1",
		name: "Spring VIP Recovery",
		audience: "VIP cart abandoners",
		status: "running",
		sendStartAt: "2026-03-22T10:00:00Z",
		messageTemplate: "cart_recovery_v2",
		sentCount: 812,
		deliveredCount: 786,
		failedCount: 7,
	},
	{
		id: "campaign-2",
		name: "Review Request March",
		audience: "Post-purchase +14 days",
		status: "scheduled",
		sendStartAt: "2026-03-22T18:00:00Z",
		messageTemplate: "review_request_v1",
		sentCount: 0,
		deliveredCount: 0,
		failedCount: 0,
	},
];

export const mockJourneys: readonly Journey[] = [
	{
		id: "journey-1",
		name: "Abandoned Cart Recovery",
		trigger: "cart.abandoned",
		version: 12,
		status: "active",
		lastPublishedAt: "2026-03-20T08:00:00Z",
	},
	{
		id: "journey-2",
		name: "Opt-out Compliance",
		trigger: "message.stop_received",
		version: 4,
		status: "active",
		lastPublishedAt: "2026-03-18T14:00:00Z",
	},
	{
		id: "journey-3",
		name: "Payment Follow-up",
		trigger: "invoice.pending",
		version: 2,
		status: "draft",
	},
];

export const mockRuntimeStatus: RuntimeStatus = {
	buildVersion: "0.1.0-dev",
	environment: "development",
	providerApiVersion: "v23.0",
	webhookMode: "mock",
	queueBacklog: 16,
	failedWebhookCount: 1,
	activeCampaigns: 1,
	providerLatencyMsP50: 280,
	providerLatencyMsP95: 740,
};

export const mockWebhookDeliveries: readonly WebhookDelivery[] = [
	{
		id: "wh-accepted-1",
		source: "meta",
		direction: "inbound",
		topic: "messages",
		deliveryId: "wamid.del.001",
		dedupeKey: "meta:wamid.del.001",
		signatureValid: true,
		processingStatus: "processed",
		attemptCount: 1,
		receivedAt: "2026-03-22T09:24:11Z",
		processedAt: "2026-03-22T09:24:12Z",
		payloadSummary: {
			object: "whatsapp_business_account",
			entryCount: 1,
		},
	},
	{
		id: "wh-queued-1",
		source: "meta",
		direction: "inbound",
		topic: "message_status",
		deliveryId: "wamid.del.002",
		dedupeKey: "meta:wamid.del.002",
		signatureValid: true,
		processingStatus: "queued",
		attemptCount: 1,
		receivedAt: "2026-03-22T09:25:41Z",
		payloadSummary: {
			object: "whatsapp_business_account",
			entryCount: 1,
		},
	},
	{
		id: "wh-failed-1",
		source: "meta",
		direction: "inbound",
		topic: "messages",
		deliveryId: "wamid.del.003",
		dedupeKey: "meta:wamid.del.003",
		signatureValid: false,
		processingStatus: "failed",
		attemptCount: 3,
		lastError: "signature_mismatch",
		receivedAt: "2026-03-22T08:59:09Z",
		payloadSummary: {
			object: "whatsapp_business_account",
			entryCount: 1,
		},
	},
];

export const mockOutboxJobs: readonly OutboxJob[] = [
	{
		id: "job-send-template-1",
		jobType: "message.dispatch",
		status: "pending",
		priority: 80,
		scheduledAt: "2026-03-22T09:26:00Z",
		attemptCount: 0,
		maxAttempts: 10,
		dedupeKey: "conversation:conv-ava:template-1",
		payloadSummary: "Dispatch approved utility template to contact-ava.",
	},
	{
		id: "job-sync-status-1",
		jobType: "message.status-reconcile",
		status: "running",
		priority: 50,
		scheduledAt: "2026-03-22T09:24:30Z",
		startedAt: "2026-03-22T09:24:31Z",
		attemptCount: 1,
		maxAttempts: 5,
		payloadSummary:
			"Reconcile provider delivery events for the last 5 minutes.",
	},
	{
		id: "job-replay-1",
		jobType: "webhook.replay",
		status: "failed",
		priority: 20,
		scheduledAt: "2026-03-22T09:00:00Z",
		finishedAt: "2026-03-22T09:00:05Z",
		attemptCount: 2,
		maxAttempts: 3,
		lastError: "signature_mismatch",
		payloadSummary: "Replay failed delivery wamid.del.003 after manual review.",
	},
];

export const mockAuditLogEntries: readonly AuditLogEntry[] = [
	{
		id: "audit-1",
		actorType: "system",
		action: "webhook.accepted",
		entityType: "webhook_delivery",
		entityId: "wh-accepted-1",
		createdAt: "2026-03-22T09:24:12Z",
		summary: "Accepted inbound Meta webhook and marked it processed.",
	},
	{
		id: "audit-2",
		actorType: "operator",
		action: "message.queued",
		entityType: "message",
		entityId: "msg-ava-2",
		createdAt: "2026-03-22T09:23:00Z",
		summary: "Queued a manual operator reply for Ava Callahan.",
	},
	{
		id: "audit-3",
		actorType: "integration",
		action: "contact.synced",
		entityType: "contact",
		entityId: "contact-rey",
		createdAt: "2026-03-22T09:18:10Z",
		summary: "Synchronized contact profile fields from Twenty CRM.",
	},
];
