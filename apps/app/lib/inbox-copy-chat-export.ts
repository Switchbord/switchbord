import type { Conversation, Message, Template } from "@repo/domain";
import { buildConversationHandoffUrl } from "@/lib/inbox-conversation-links";
import { getFlowResponseEntries } from "@/lib/inbox-flow-response";

type ComposerSendMode = "enter" | "ctrl-enter";

type PendingComposerFile = {
	readonly name: string;
	readonly type: string;
	readonly size: number;
	readonly lastModified: number;
};

type ComposerSnapshot = {
	readonly text: string;
	readonly sendMode: ComposerSendMode;
	readonly selectedTemplateId?: string | null;
	readonly selectedTemplate?: Pick<
		Template,
		"category" | "id" | "locale" | "name" | "prettyName" | "preview" | "status"
	> | null;
	readonly attachedFile?: PendingComposerFile | null;
	readonly stagedReply?: Message | null;
};

type PendingDraftSnapshot = {
	readonly id: string;
	readonly source?: string;
	readonly agent_id?: string | null;
	readonly content: string;
	readonly proposed_at: string;
	readonly status: string;
	readonly route?: string | null;
	readonly intent?: string | null;
	readonly confidence?: number | null;
	readonly handoff_reason?: string | null;
};

// A snapshot of the GB-Agent "Draft with me" run for this conversation,
// sourced from the conversation-keyed runs store. Captured into the clipboard
// export so operators can grab the generated draft AND its debug trail (status,
// phase, fallback usage, handoff reason, reasoning trace, and any error code/
// message) for on-the-fly issue review without opening devtools.
type DraftWithMeTraceEvent = {
	readonly label: string;
	readonly detailType: "event" | "decision";
	readonly status?: "ok" | "warn";
};

type DraftWithMeSnapshot = {
	readonly status: string;
	readonly phase: string;
	readonly usedFallback: boolean;
	readonly finalDraftText: string;
	readonly handoffReason: string | null;
	// Soft-end (PR B): included in the debug export so an operator reporting
	// "the agent said nothing" can paste the exact terminal disposition + reason.
	readonly terminalDisposition?: string | null;
	readonly noReplyReason?: string | null;
	readonly inboundMessageId: string | null;
	readonly sessionId: string | null;
	readonly traceEvents?: readonly DraftWithMeTraceEvent[];
	readonly lastError?: {
		readonly message: string;
		readonly recoverable?: boolean;
		readonly detail?: string;
		readonly at: string;
	} | null;
};

type InboxChatClipboardJsonInput = {
	readonly conversation: Conversation;
	readonly messages: readonly Message[];
	readonly origin: string;
	readonly workspaceId?: string | null;
	readonly generatedAt?: string;
	readonly composer: ComposerSnapshot;
	readonly pendingDrafts?: readonly PendingDraftSnapshot[];
	readonly draftWithMe?: DraftWithMeSnapshot | null;
};

const isEmptyObject = (value: unknown): boolean =>
	typeof value === "object" &&
	value !== null &&
	!Array.isArray(value) &&
	Object.keys(value as Record<string, unknown>).length === 0;

const compactObject = <T extends Record<string, unknown>>(value: T): T => {
	const entries = Object.entries(value).filter(([, entry]) => {
		if (entry === undefined) return false;
		if (entry === null) return false;
		if (isEmptyObject(entry)) return false;
		return true;
	});
	return Object.fromEntries(entries) as T;
};

const mapMessageReference = (message: Message) =>
	compactObject({
		messageId: message.id,
		providerMessageId: message.providerMessageId,
		direction: message.direction,
		authorLabel: message.authorLabel,
		body: message.body,
		createdAt: message.createdAt,
	});

const mapMessage = (message: Message) => {
	const flowEntries = getFlowResponseEntries(message);
	return compactObject({
		id: message.id,
		providerMessageId: message.providerMessageId,
		direction: message.direction,
		deliveryStatus: message.deliveryStatus,
		sendMode: message.sendMode,
		authorLabel: message.authorLabel,
		body: message.body,
		createdAt: message.createdAt,
		templateName: message.templateName,
		media: message.media,
		interactive: compactObject({
			replyKind: message.meta?.replyKind,
			interactiveReplyId: message.meta?.interactiveReplyId,
			interactiveReplyTitle: message.meta?.interactiveReplyTitle,
			interactiveReplyDescription: message.meta?.interactiveReplyDescription,
		}),
		flowResponse:
			flowEntries.length > 0
				? {
						entries: flowEntries,
					}
				: undefined,
		adContext: message.meta?.ctwaReferral,
		error: compactObject({
			errorCode: message.meta?.errorCode,
			unsupported: message.meta?.unsupported,
			flowResponseParseError: message.meta?.flowResponseParseError,
		}),
		deletedAt: message.meta?.deletedAt,
		reaction: compactObject({
			emoji: message.meta?.reactionEmoji,
			targetProviderMessageId: message.meta?.reactionTargetProviderMessageId,
		}),
		quotedProviderMessageId: message.meta?.quotedProviderMessageId,
	});
};

export const buildInboxChatClipboardJson = ({
	conversation,
	messages,
	origin,
	workspaceId,
	generatedAt = new Date().toISOString(),
	composer,
	pendingDrafts = [],
	draftWithMe = null,
}: InboxChatClipboardJsonInput): string => {
	const link = buildConversationHandoffUrl(conversation.id, origin);
	const exportPayload = compactObject({
		schema: "switchbord.inbox.chat_export.v1",
		generatedAt,
		workspaceId,
		conversation: compactObject({
			id: conversation.id,
			uuid: conversation.id,
			link,
			subject: conversation.subject,
			status: conversation.status,
			assignmentStatus: conversation.assignmentStatus,
			queue: conversation.queue,
			unreadCount: conversation.unreadCount,
			lastMessageAt: conversation.lastMessageAt,
			channel: conversation.channel,
			serviceWindow: {
				state: conversation.serviceWindowState,
				closesAt: conversation.serviceWindowClosesAt,
			},
			assignee: conversation.assignee,
			assignees: conversation.assignees,
			tags: conversation.tags,
			notes: conversation.notes,
			quickActions: conversation.quickActions,
			campaign: conversation.campaign,
			review: conversation.review,
			isGroup: conversation.isGroup,
			group: conversation.group
				? compactObject({
						id: conversation.group.id,
						name: conversation.group.name,
						participantCount: conversation.group.participantCount,
					})
				: undefined,
		}),
		client: compactObject({
			id: conversation.contact.id,
			externalReferenceId: conversation.contact.externalReferenceId,
			name: conversation.contact.name,
			phoneNumber: conversation.contact.phoneNumber,
			email: conversation.contact.email,
			locale: conversation.contact.locale,
			subscriberStatus: conversation.contact.subscriberStatus,
			consentState: conversation.contact.consentState,
			waId: conversation.contact.waId,
			lastInboundAt: conversation.contact.lastInboundAt,
			lastOutboundAt: conversation.contact.lastOutboundAt,
			lastSeenAt: conversation.contact.lastSeenAt,
			tags: conversation.contact.tags,
		}),
		adContext: {
			conversation: conversation.attribution ?? null,
			messages: messages
				.map((message) =>
					message.meta?.ctwaReferral
						? {
								messageId: message.id,
								createdAt: message.createdAt,
								referral: message.meta.ctwaReferral,
							}
						: null,
				)
				.filter((entry): entry is NonNullable<typeof entry> => entry != null),
		},
		clientContext: conversation.clientContext,
		messages: messages.map(mapMessage),
		pendingDrafts: pendingDrafts.map((draft) =>
			compactObject({
				id: draft.id,
				content: draft.content,
				proposedAt: draft.proposed_at,
				status: draft.status,
			}),
		),
		// GB-Agent "Draft with me" run for THIS conversation, including its debug
		// trail. Only emitted when a run actually happened (status !== idle), so
		// conversations the operator never drafted for stay clean. Carries the
		// generated text, lifecycle (status/phase), whether the deterministic
		// fallback was used, the handoff reason, the reasoning trace, and any
		// captured error (message / recoverable / timestamp) so issues can be
		// reviewed straight off the clipboard.
		draftWithMe:
			draftWithMe && draftWithMe.status !== "idle"
				? compactObject({
						status: draftWithMe.status,
						phase: draftWithMe.phase,
						usedFallback: draftWithMe.usedFallback,
						finalDraftText: draftWithMe.finalDraftText || undefined,
						handoffReason: draftWithMe.handoffReason,
						terminalDisposition: draftWithMe.terminalDisposition,
						noReplyReason: draftWithMe.noReplyReason,
						inboundMessageId: draftWithMe.inboundMessageId,
						sessionId: draftWithMe.sessionId,
						traceEvents:
							draftWithMe.traceEvents && draftWithMe.traceEvents.length > 0
								? draftWithMe.traceEvents.map((event) =>
										compactObject({
											label: event.label,
											detailType: event.detailType,
											status: event.status,
										}),
									)
								: undefined,
						lastError: draftWithMe.lastError
							? compactObject({
									message: draftWithMe.lastError.message,
									recoverable: draftWithMe.lastError.recoverable,
									detail: draftWithMe.lastError.detail,
									at: draftWithMe.lastError.at,
								})
							: undefined,
					})
				: undefined,
		composer: compactObject({
			text: composer.text,
			sendMode: composer.sendMode,
			selectedTemplateId: composer.selectedTemplateId,
			selectedTemplate: composer.selectedTemplate
				? {
						id: composer.selectedTemplate.id,
						name: composer.selectedTemplate.name,
						prettyName: composer.selectedTemplate.prettyName,
						category: composer.selectedTemplate.category,
						locale: composer.selectedTemplate.locale,
						status: composer.selectedTemplate.status,
						preview: composer.selectedTemplate.preview,
					}
				: undefined,
			attachedFile: composer.attachedFile
				? {
						name: composer.attachedFile.name,
						type: composer.attachedFile.type,
						size: composer.attachedFile.size,
						lastModified: composer.attachedFile.lastModified,
					}
				: undefined,
			stagedReply: composer.stagedReply
				? mapMessageReference(composer.stagedReply)
				: undefined,
		}),
	});

	return JSON.stringify(exportPayload, null, 2);
};
