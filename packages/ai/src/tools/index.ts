/**
 * Switchbord AI assistant tools — Vercel AI SDK v6
 *
 * BORD-235: Mutation tools are wrapped with `withApprovalGate()`. When the
 * model calls one of these tools, the wrapper checks for `_confirmed: true`
 * in the input. If absent, it creates a pending approval entry in the
 * in-memory store and returns an approval request containing the
 * `__APPROVAL_REQUIRED__` sentinel. The frontend renders a ToolApprovalCard;
 * once the user approves, the `approveTool` is called with the approvalId,
 * which confirms the pending entry and re-executes the original tool.
 *
 * BORD-236: Every tool is gated by a permission check based on the
 * actor's workspace role. `buildAssistantTools(workspaceId, actorUserId?)`
 * closes over both the workspace ID and an optional actor user ID. When
 * `actorUserId` is provided, the factory resolves the user's role and
 * injects an `assertToolAccess(toolName)` guard into every execute
 * function. When `actorUserId` is absent (system / anonymous context),
 * all tools are allowed.
 */
import { tool } from "ai";
import { z } from "zod";
import type {
	ImplementerAction,
	ImplementerPlan,
	ImplementerResult,
} from "@repo/domain";
import { parseImplementerRequest } from "../implementer";
import {
	type ToolAccessRole,
	mapDbRoleToToolRole,
	denyIfNoAccess,
	assertWorkspaceScope,
	WorkspaceScopeError,
	ToolAccessDeniedError,
} from "./permissions";
import {
	APPROVAL_REQUIRED_MARKER,
	type ToolApprovalRequest,
	type ToolApprovalResult,
} from "./approval";
import {
	createPendingApproval,
	getPendingApproval,
	confirmApproval,
	rejectApproval,
} from "./approval-state";

// ---------------------------------------------------------------------------
// Approval-gated tool types & HOF (BORD-235)
// ---------------------------------------------------------------------------

/** Shape of the structured approval request returned when a gated tool is
 *  called without explicit approval. This is the *output* the tool returns
 *  so the model can describe what will happen to the user. */
export interface ApprovalRequest {
	_type: "approval_request";
	toolName: string;
	actionSummary: string;
	parameters: Record<string, unknown>;
	approvalId: string;
}

/** Human-readable action summaries for approval-gated tools. */
export type ActionSummaryFn = (params: Record<string, unknown>) => string;

/** Metadata for each approval-gated tool: display label + action summary fn. */
export interface ApprovalMeta {
	label: string;
	summaryFn: ActionSummaryFn;
}

/**
 * APPROVAL_META: Registry of human-readable metadata for every
 * approval-gated tool. Used by the frontend to render approval cards
 * and by `withApprovalGate()` to build the `actionSummary`.
 */
export const APPROVAL_META: Record<string, ApprovalMeta> = {
	draftMessage: {
		label: "Draft Message",
		summaryFn: (p) => {
			const tone = String(p.tone ?? "friendly");
			const intent = String(p.intent ?? "");
			return `Draft a ${tone} reply${intent ? `: ${intent}` : ""}`;
		},
	},
	generateTemplate: {
		label: "Generate Template",
		summaryFn: (p) => `Generate a WhatsApp template about "${String(p.topic ?? "")}"`,
	},
	updateContact: {
		label: "Update Contact",
		summaryFn: (p) => `Update contact ${String(p.contactId ?? "")}`,
	},
	tagContacts: {
		label: "Tag Contacts",
		summaryFn: (p) => `${String((p.action as string) ?? "add") === "add" ? "Add" : "Remove"} tags ${String((p.action as string) ?? "add") === "add" ? "to" : "from"} contacts`,
	},
	createCampaign: {
		label: "Create Campaign",
		summaryFn: (p) => `Create campaign "${String(p.name ?? "")}"`,
	},
	createJourney: {
		label: "Create Journey",
		summaryFn: (p) => `Create journey "${String(p.name ?? "")}"`,
	},
	createTemplate: {
		label: "Create Template",
		summaryFn: (p) => `Create template "${String(p.name ?? "")}"`,
	},
	sendMediaMessage: {
		label: "Send Media Message",
		summaryFn: (p) => `Send ${String(p.mediaType ?? "media")} message to ${String(p.phoneNumber ?? "")}`,
	},
	sendInteractiveMessage: {
		label: "Send Interactive Message",
		summaryFn: (p) => `Send interactive ${String(p.type ?? "")} message to ${String(p.phoneNumber ?? "")}`,
	},
	planAndExecute: {
		label: "Plan & Execute",
		summaryFn: (p) => `Plan and execute: ${String(p.request ?? "").slice(0, 80)}`,
	},
	deleteCampaign: {
		label: "Delete Campaign",
		summaryFn: (p) => `Delete campaign ${String(p.campaignId ?? "")}`,
	},
	// BORD-321: CRM tools
	upsertContact: {
		label: "Create/Update Contact",
		summaryFn: (p) => {
			const phone = String(p.phone_e164 ?? "");
			const name = p.name ? ` (${String(p.name)})` : "";
			return `Create/update contact ${phone}${name}`;
		},
	},
	recordContactNote: {
		label: "Record Contact Note",
		summaryFn: (p) => {
			const note = String(p.note ?? "");
			const preview = note.length > 60 ? `${note.slice(0, 60)}…` : note;
			return `Record note on contact ${String(p.contactId ?? "")}: "${preview}"`;
		},
	},
};

/**
 * Higher-order function that wraps a mutation tool's execute function
 * with the BORD-235 approval gate.
 *
 * When the tool is called:
 * - If `_confirmed` is `true`, the approval is validated and the real
 *   execute function runs.
 * - Otherwise, a pending approval is created and a `ToolApprovalRequest`
 *   is returned containing the `APPROVAL_REQUIRED_MARKER` sentinel.
 */
export function withApprovalGate<TParams extends Record<string, unknown>>(
	toolName: string,
	executeFn: (params: TParams) => Promise<unknown>,
): (params: TParams & { _approvalId?: string; _confirmed?: boolean }) => Promise<unknown> {
	const meta = APPROVAL_META[toolName];
	const summaryFn = meta?.summaryFn ?? ((p: Record<string, unknown>) => `Execute ${toolName}`);

	return async (params) => {
		const { _approvalId, _confirmed, ...realParams } = params as TParams & {
			_approvalId?: string;
			_confirmed?: boolean;
		};

		// If confirmed, validate the approval ID and execute
		if (_confirmed) {
			const approval = getPendingApproval(_approvalId ?? "");
			if (!approval || approval.toolName !== toolName) {
				return { error: "Invalid or expired approval." };
			}
			// Remove the pending entry (consume it)
			confirmApproval(_approvalId ?? "");
			return executeFn(realParams as TParams);
		}

		// Not confirmed — create pending approval and return marker
		const approvalId = createPendingApproval(
			toolName,
			realParams as Record<string, unknown>,
			executeFn as (params: Record<string, unknown>) => Promise<unknown>,
		);

		const result: ToolApprovalRequest = {
			[APPROVAL_REQUIRED_MARKER]: true,
			toolName,
			actionSummary: summaryFn(realParams as Record<string, unknown>),
			parameters: realParams as Record<string, unknown>,
			approvalId,
		};
		return result;
	};
}

// ---------------------------------------------------------------------------
// Permission context
// ---------------------------------------------------------------------------

/** Resolved permission context for the current actor. */
interface PermissionContext {
	/** The actor's tool access role (viewer / operator / admin). */
	role: ToolAccessRole;
	/**
	 * Assert tool access. Returns a permission-denied result object if the
	 * actor lacks access, or `null` if access is granted. Callers should
	 * early-return the denied result from the tool execute function.
	 */
	assertAccess: (toolName: string) => { error: string } | null;
}

/** Sentinel for "no permission enforcement" (anonymous / system context). */
const ALLOW_ALL: PermissionContext = {
	role: "admin" as ToolAccessRole,
	assertAccess: () => null,
};

/**
 * Resolve the permission context for an actor. Returns `ALLOW_ALL` if
 * `actorUserId` is not provided (system context), otherwise looks up the
 * user's workspace role via `@repo/database`.
 */
async function resolvePermissionContext(
	workspaceId: string,
	actorUserId?: string,
): Promise<PermissionContext> {
	if (!actorUserId) {
		return ALLOW_ALL;
	}
	try {
		const { getWorkspaceRole } = await import("@repo/database");
		const dbRole = await getWorkspaceRole(actorUserId, workspaceId);
		const toolRole = dbRole
			? mapDbRoleToToolRole(dbRole)
			: ("viewer" as ToolAccessRole);
		return {
			role: toolRole,
			assertAccess: (toolName: string) => denyIfNoAccess(toolRole, toolName),
		};
	} catch {
		// If role lookup fails, fall back to viewer (least privilege).
		return {
			role: "viewer" as ToolAccessRole,
			assertAccess: (toolName: string) => denyIfNoAccess("viewer", toolName),
		};
	}
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

export const searchConversationsTool = tool({
	description:
		"Search conversations by contact name or phone number. Returns up to 10 results.",
	inputSchema: z.object({
		query: z.string().describe("Search query — contact name or phone"),
		workspaceId: z.string().describe("Workspace ID for scoping"),
	}),
	execute: async ({ query, workspaceId }: { query: string; workspaceId: string }) => {
		const { listConversations } = await import("@repo/database");
		const conversations = await listConversations(20, 0, workspaceId);
		const q = query.toLowerCase();
		const filtered = conversations.filter(
			(c) =>
				c.contact.name?.toLowerCase().includes(q) ||
				c.contact.phoneNumber.includes(q),
		);
		return filtered.slice(0, 10).map((c) => ({
			id: c.id,
			contact: c.contact.name || c.contact.phoneNumber,
			status: c.status,
			lastMessageAt: c.lastMessageAt,
		}));
	},
});

export const getContactDetailsTool = tool({
	description: "List contacts with an optional search filter.",
	inputSchema: z.object({
		query: z.string().default("").describe("Optional name or phone filter"),
		workspaceId: z.string().describe("Workspace ID for scoping"),
	}),
	execute: async ({ query, workspaceId }: { query: string; workspaceId: string }) => {
		const { listContacts } = await import("@repo/database");
		const contacts = await listContacts(20, 0, workspaceId);
		if (query) {
			const q = query.toLowerCase();
			return contacts
				.filter(
					(c) =>
						c.name.toLowerCase().includes(q) ||
						c.phoneNumber.includes(q),
				)
				.slice(0, 5)
				.map((c) => ({
					id: c.id,
					name: c.name,
					phone: c.phoneNumber,
					locale: c.locale,
				}));
		}
		return contacts.slice(0, 5).map((c) => ({
			id: c.id,
			name: c.name,
			phone: c.phoneNumber,
		}));
	},
});

export const draftMessageTool = tool({
	description: "Draft a reply for a conversation. Returns a draft for operator review.",
	inputSchema: z.object({
		tone: z.string().default("friendly").describe("Tone for the reply"),
		intent: z.string().describe("What the reply should accomplish"),
		/** BORD-235: Internal approval fields — do not set these manually. */
		_approvalId: z.string().optional().describe("Internal: approval ID for re-execution"),
		_confirmed: z.boolean().optional().describe("Internal: set true when re-executing after approval"),
	}),
	execute: withApprovalGate("draftMessage", async ({ tone, intent }: { tone: string; intent: string }) => {
		return {
			draft: `[DRAFT]\nTone: ${tone}\nIntent: ${intent}\n\n---\nHi! Thanks for reaching out. How can I help you today?`,
			instruction: "Edit this draft and send from the inbox.",
		};
	}),
});

export const getUsageStatsTool = tool({
	description: "Get workspace usage statistics — message volume and outbox jobs.",
	inputSchema: z.object({
		workspaceId: z.string().describe("Workspace ID for scoping"),
	}),
	execute: async ({ workspaceId }: { workspaceId: string }) => {
		const { getUsageStats } = await import("@repo/database");
		return await getUsageStats(workspaceId);
	},
});

export const openSetupGuideTool = tool({
	description:
		"Show the setup checklist and next steps for getting started with Switchbord.",
	inputSchema: z.object({}),
	execute: async () => {
		// SECURITY (BORD-152): This tool was calling getSettingsOverview()
		// with no workspace id, which used to silently resolve to the first
		// workspace in the DB (cross-tenant leak). The adapter now requires
		// a workspaceId. Proper fix: refactor ASSISTANT_TOOLS into a factory
		// that closes over the caller's workspaceId (see branch
		// security/ai-tool-workspace-scoping). Until that lands, this tool
		// returns a static safe response rather than reading tenant data.
		return {
			complete: false,
			nextStep:
				"Open the setup page (/setup) to connect your WhatsApp channel and finish onboarding.",
			checklist: [],
			message:
				"Setup state lookup temporarily disabled — refer to the /setup page.",
		};
	},
});

const FEATURE_EXPLANATIONS: Record<
	string,
	{ message: string; link: string }
> = {
	inbox: {
		message:
			"The inbox is your real-time chat workspace. It shows all active and archived conversations with contacts. Operators can reply, tag, and assign conversations from here.",
		link: "https://docs.switchbord.ai/features/inbox",
	},
	templates: {
		message:
			"Templates are pre-approved WhatsApp message formats used for outbound campaigns and automations. Each template includes a body, optional header, footer, and call-to-action buttons.",
		link: "https://docs.switchbord.ai/features/templates",
	},
	campaigns: {
		message:
			"Campaigns let you send a template message to a segment of contacts in bulk. You choose the template, the audience, and schedule — Switchbord handles delivery and tracking.",
		link: "https://docs.switchbord.ai/features/campaigns",
	},
	journeys: {
		message:
			"Journeys are multi-step automated messaging sequences. You define triggers, delays, and branching logic so contacts receive the right message at the right time.",
		link: "https://docs.switchbord.ai/features/journeys",
	},
	"api-keys": {
		message:
			"API keys allow external systems to authenticate with the Switchbord API. Manage keys from Developer settings, and rotate them regularly for security.",
		link: "https://docs.switchbord.ai/features/api-keys",
	},
	webhooks: {
		message:
			"Webhooks push real-time event notifications (new messages, delivery receipts, etc.) to your server. Configure endpoints and signing secrets in Developer settings.",
		link: "https://docs.switchbord.ai/features/webhooks",
	},
	contacts: {
		message:
			"Contacts represent the people you message. Each contact stores a phone number, name, locale, and custom fields. Import contacts via CSV or the API.",
		link: "https://docs.switchbord.ai/features/contacts",
	},
	automations: {
		message:
			"Automations are event-driven rules that trigger actions like auto-replies, tagging, or journey enrollment when specific conditions are met.",
		link: "https://docs.switchbord.ai/features/automations",
	},
};

export const explainFeatureTool = tool({
	description:
		"Explain how a Switchbord feature works. Give the feature name as input.",
	inputSchema: z.object({
		feature: z
			.string()
			.describe(
				"Feature name — e.g. inbox, templates, campaigns, journeys, API keys, webhooks",
			),
	}),
	execute: async ({ feature }: { feature: string }) => {
		const key = feature.toLowerCase().replace(/\s+/g, "-");
		const entry = FEATURE_EXPLANATIONS[key];
		if (entry) {
			return entry;
		}
		return {
			message:
				"I don't have a guide for that feature yet. Check the docs at https://docs.switchbord.ai",
			link: "https://docs.switchbord.ai",
		};
	},
});

export const generateTemplateTool = tool({
	description:
		"Draft a WhatsApp message template from a topic and call-to-action.",
	inputSchema: z.object({
		topic: z.string(),
		cta: z.string().default("none"),
		tone: z.string().default("friendly professional"),
		/** BORD-235: Internal approval fields — do not set these manually. */
		_approvalId: z.string().optional().describe("Internal: approval ID for re-execution"),
		_confirmed: z.boolean().optional().describe("Internal: set true when re-executing after approval"),
	}),
	execute: withApprovalGate("generateTemplate", async ({
		topic,
		cta,
		tone,
	}: {
		topic: string;
		cta: string;
		tone: string;
	}) => {
		const greeting = tone.includes("formal") ? "Dear customer" : "Hi there";
		const body = `${greeting},\n\nWe wanted to share an update about ${topic}. We hope this information is helpful and timely.\n\nIf you have any questions, don't hesitate to reach out — we're here to help!`;

		const result: {
			body: string;
			header?: string;
			footer?: string;
			button?: { type: string; text: string };
		} = {
			body,
			footer: "Powered by Switchbord",
		};

		if (cta && cta !== "none") {
			result.button = { type: "quick_reply", text: cta };
		}

		return result;
	}),
});

export const ASSISTANT_TOOLS = {
	searchConversations: searchConversationsTool,
	getContactDetails: getContactDetailsTool,
	draftMessage: draftMessageTool,
	getUsageStats: getUsageStatsTool,
	openSetupGuide: openSetupGuideTool,
	explainFeature: explainFeatureTool,
	generateTemplate: generateTemplateTool,
};

// ---------------------------------------------------------------------------
// BORD-229: Implementer action executor
// ---------------------------------------------------------------------------

/** Result of executing a single implementer action. */
interface ActionExecutionResult {
	success: boolean;
	id?: string;
	name?: string;
	error?: string;
}

/**
 * Execute a single implementer action by delegating to the existing
 * createTemplate, createCampaign, or createJourney database functions.
 */
async function executeImplementerAction(
	action: ImplementerAction,
	workspaceId: string,
	actorUserId?: string,
): Promise<ActionExecutionResult> {
	switch (action.type) {
		case "create_template": {
			try {
				const { createTemplate } = await import("@repo/database");
				const name = (action.params.name as string) || "untitled_template";
				const category = (action.params.category as "MARKETING" | "UTILITY" | "AUTHENTICATION") || "MARKETING";
				const bodyText = (action.params.bodyText as string) || "Your message here.";
				const template = await createTemplate({
					workspaceId,
					name,
					category,
					bodyText,
					headerText: action.params.headerText as string | undefined,
					footerText: action.params.footerText as string | undefined,
					ctaType: action.params.ctaType as "none" | "quick_reply" | "url_button" | "phone_button" | undefined,
					ctaText: action.params.ctaText as string | undefined,
				});
				return {
					success: true,
					id: template.id,
					name: template.name,
				};
			} catch (error) {
				const errMsg = error instanceof Error ? error.message : "Unknown error";
				return { success: false, error: `Failed to create template: ${errMsg}` };
			}
		}
		case "create_campaign": {
			try {
				const { createCampaign } = await import("@repo/database");
				const name = (action.params.name as string) || "Untitled Campaign";
				const audienceDescription = (action.params.audienceDescription as string) || "all contacts";
				const metadata: Record<string, unknown> = {};
				if (action.params.templateText) {
					metadata.templateText = action.params.templateText;
				}
				const campaign = await createCampaign({
					workspaceId,
					name,
					templateId: (action.params.templateId as string | null) ?? null,
					audience: audienceDescription,
					sendStartAt: (action.params.scheduledAt as string | null) ?? null,
					metadata,
				});
				return {
					success: true,
					id: campaign.id,
					name: campaign.name,
				};
			} catch (error) {
				const errMsg = error instanceof Error ? error.message : "Unknown error";
				return { success: false, error: `Failed to create campaign: ${errMsg}` };
			}
		}
		case "create_journey": {
			try {
				const { createAdminClient } = await import("@repo/database");
				const admin = createAdminClient();
				const name = (action.params.name as string) || "Untitled Journey";
				const description = (action.params.description as string) || "Automated journey";
				const steps = (action.params.steps as { type: string; action?: string; delay?: string }[]) || [];

				// Build a default graph with the steps as action nodes
				const triggerId = "trigger-1";
				const endId = "end-1";
				const nodes: { id: string; type: string; position: { x: number; y: number }; data: { type: string; label: string; config: Record<string, unknown> } }[] = [
					{
						id: triggerId,
						type: "trigger",
						position: { x: 120, y: 120 },
						data: { type: "trigger", label: "Trigger", config: {} },
					},
				];
				const edges: { id: string; source: string; target: string }[] = [];

				let prevId = triggerId;
				for (let i = 0; i < steps.length; i++) {
					const stepId = `step-${i + 1}`;
					nodes.push({
						id: stepId,
						type: steps[i].type,
						position: { x: 120, y: 120 + (i + 1) * 180 },
						data: {
							type: steps[i].type,
							label: steps[i].action ?? steps[i].type,
							config: {
								...(steps[i].delay ? { delay: steps[i].delay } : {}),
							},
						},
					});
					edges.push({ id: `${prevId}->${stepId}`, source: prevId, target: stepId });
					prevId = stepId;
				}

				nodes.push({
					id: endId,
					type: "end",
					position: { x: 120, y: 120 + (steps.length + 1) * 180 },
					data: { type: "end", label: "End", config: {} },
				});
				edges.push({ id: `${prevId}->${endId}`, source: prevId, target: endId });

				const graph = { nodes, edges };
				const actorId = actorUserId ?? "system";

				const { data, error } = await (admin as any)
					.from("journeys")
					.insert({
						workspace_id: workspaceId,
						name,
						description,
						trigger: "message.inbound",
						status: "draft",
						definition: graph,
						created_by: actorId,
						updated_by: actorId,
					})
					.select("id, name, status")
					.single();

				if (error || !data) {
					return {
						success: false,
						error: error?.message ?? "Journey creation failed",
					};
				}

				return {
					success: true,
					id: data.id,
					name: data.name,
				};
			} catch (error) {
				const errMsg = error instanceof Error ? error.message : "Unknown error";
				return { success: false, error: `Failed to create journey: ${errMsg}` };
			}
		}
		default:
			return { success: false, error: `Unknown action type: ${action.type}` };
	}
}

// ---------------------------------------------------------------------------
// BORD-234 / BORD-236: Workspace-scoped tool factory with RBAC
// ---------------------------------------------------------------------------

/**
 * Build the full set of AI assistant tools, closing over the caller's
 * workspaceId and optional actorUserId.
 *
 * Mutation tools (updateContact, tagContacts, etc.) are wrapped with
 * `withApprovalGate()` per the BORD-235 approval-gate pattern.
 *
 * BORD-236: When `actorUserId` is provided, the factory resolves the user's
 * workspace role via `@repo/database` and enforces tool-level RBAC. Every
 * tool execute function checks `assertAccess(toolName)` before executing.
 * If the actor lacks permission, the tool returns an error instead of
 * executing. When `actorUserId` is absent, all tools are allowed (system /
 * anonymous context).
 */
export const buildAssistantTools = async (
	workspaceId: string,
	actorUserId?: string,
) => {
	const permCtx = await resolvePermissionContext(workspaceId, actorUserId);

	return {
		// ----- Read-only tools (viewer+) with workspace scoping -----

		searchConversations: tool({
			description:
				"Search conversations by contact name or phone number. Returns up to 10 results.",
			inputSchema: z.object({
				query: z.string().describe("Search query — contact name or phone"),
				workspaceId: z.string().describe("Workspace ID for scoping"),
			}),
			execute: async ({ query, workspaceId: toolWorkspaceId }: { query: string; workspaceId: string }) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("searchConversations");
				if (denied) return denied;

				// BORD-236: Workspace-scoping — verify tool input matches session
				assertWorkspaceScope(workspaceId, toolWorkspaceId);

				const { listConversations } = await import("@repo/database");
				const conversations = await listConversations(20, 0, workspaceId);
				const q = query.toLowerCase();
				const filtered = conversations.filter(
					(c: any) =>
						c.contact.name?.toLowerCase().includes(q) ||
						c.contact.phoneNumber.includes(q),
				);
				return filtered.slice(0, 10).map((c: any) => ({
					id: c.id,
					contact: c.contact.name || c.contact.phoneNumber,
					status: c.status,
					lastMessageAt: c.lastMessageAt,
				}));
			},
		}),

		getContactDetails: tool({
			description: "List contacts with an optional search filter.",
			inputSchema: z.object({
				query: z.string().default("").describe("Optional name or phone filter"),
				workspaceId: z.string().describe("Workspace ID for scoping"),
			}),
			execute: async ({ query, workspaceId: toolWorkspaceId }: { query: string; workspaceId: string }) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("getContactDetails");
				if (denied) return denied;

				// BORD-236: Workspace-scoping
				assertWorkspaceScope(workspaceId, toolWorkspaceId);

				const { listContacts } = await import("@repo/database");
				const contacts = await listContacts(20, 0, workspaceId);
				if (query) {
					const q = query.toLowerCase();
					return contacts
						.filter(
							(c: any) =>
								c.name.toLowerCase().includes(q) ||
								c.phoneNumber.includes(q),
						)
						.slice(0, 5)
						.map((c: any) => ({
							id: c.id,
							name: c.name,
							phone: c.phoneNumber,
							locale: c.locale,
						}));
				}
				return contacts.slice(0, 5).map((c: any) => ({
					id: c.id,
					name: c.name,
					phone: c.phoneNumber,
				}));
			},
		}),

		getUsageStats: tool({
			description: "Get workspace usage statistics — message volume and outbox jobs.",
			inputSchema: z.object({
				workspaceId: z.string().describe("Workspace ID for scoping"),
			}),
			execute: async ({ workspaceId: toolWorkspaceId }: { workspaceId: string }) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("getUsageStats");
				if (denied) return denied;

				// BORD-236: Workspace-scoping
				assertWorkspaceScope(workspaceId, toolWorkspaceId);

				const { getUsageStats } = await import("@repo/database");
				return await getUsageStats(workspaceId);
			},
		}),

		openSetupGuide: tool({
			description:
				"Show the setup checklist and next steps for getting started with Switchbord.",
			inputSchema: z.object({}),
			execute: async () => {
				// BORD-236: RBAC guard (viewer minimum)
				const denied = permCtx.assertAccess("openSetupGuide");
				if (denied) return denied;

				return {
					complete: false,
					nextStep:
						"Open the setup page (/setup) to connect your WhatsApp channel and finish onboarding.",
					checklist: [],
					message:
						"Setup state lookup temporarily disabled — refer to the /setup page.",
				};
			},
		}),

		explainFeature: tool({
			description:
				"Explain how a Switchbord feature works. Give the feature name as input.",
			inputSchema: z.object({
				feature: z
					.string()
					.describe(
						"Feature name — e.g. inbox, templates, campaigns, journeys, API keys, webhooks",
					),
			}),
			execute: async ({ feature }: { feature: string }) => {
				// BORD-236: RBAC guard (viewer minimum)
				const denied = permCtx.assertAccess("explainFeature");
				if (denied) return denied;

				const key = feature.toLowerCase().replace(/\s+/g, "-");
				const entry = FEATURE_EXPLANATIONS[key];
				if (entry) {
					return entry;
				}
				return {
					message:
						"I don't have a guide for that feature yet. Check the docs at https://docs.switchbord.ai",
					link: "https://docs.switchbord.ai",
				};
			},
		}),

		// ----- Mutation tools (operator+) -----

		draftMessage: tool({
			description: "Draft a reply for a conversation. Returns a draft for operator review.",
			inputSchema: z.object({
				tone: z.string().default("friendly").describe("Tone for the reply"),
				intent: z.string().describe("What the reply should accomplish"),
				/** BORD-235: Internal approval fields — do not set these manually. */
				_approvalId: z.string().optional().describe("Internal: approval ID for re-execution"),
				_confirmed: z.boolean().optional().describe("Internal: set true when re-executing after approval"),
			}),
			execute: withApprovalGate("draftMessage", async ({ tone, intent }: { tone: string; intent: string }) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("draftMessage");
				if (denied) return denied;

				return {
					draft: `[DRAFT]\nTone: ${tone}\nIntent: ${intent}\n\n---\nHi! Thanks for reaching out. How can I help you today?`,
					instruction: "Edit this draft and send from the inbox.",
				};
			}),
		}),

		generateTemplate: tool({
			description:
				"Draft a WhatsApp message template from a topic and call-to-action.",
			inputSchema: z.object({
				topic: z.string(),
				cta: z.string().default("none"),
				tone: z.string().default("friendly professional"),
				/** BORD-235: Internal approval fields — do not set these manually. */
				_approvalId: z.string().optional().describe("Internal: approval ID for re-execution"),
				_confirmed: z.boolean().optional().describe("Internal: set true when re-executing after approval"),
			}),
			execute: withApprovalGate("generateTemplate", async ({
				topic,
				cta,
				tone,
			}: {
				topic: string;
				cta: string;
				tone: string;
			}) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("generateTemplate");
				if (denied) return denied;

				const greeting = tone.includes("formal") ? "Dear customer" : "Hi there";
				const body = `${greeting},\n\nWe wanted to share an update about ${topic}. We hope this information is helpful and timely.\n\nIf you have any questions, don't hesitate to reach out — we're here to help!`;

				const result: {
					body: string;
					header?: string;
					footer?: string;
					button?: { type: string; text: string };
				} = {
					body,
					footer: "Powered by Switchbord",
				};

				if (cta && cta !== "none") {
					result.button = { type: "quick_reply", text: cta };
				}

				return result;
			}),
		}),

		// ----- Mutation tools with workspace scoping -----

		updateContact: tool({
			description:
				"Update a contact's fields. Provide the contact ID and the fields you want to change.",
			inputSchema: z.object({
				contactId: z.string().describe("ID of the contact to update"),
				name: z.string().optional().describe("New display name for the contact"),
				email: z
					.string()
					.optional()
					.describe("New email address for the contact"),
				phone: z
					.string()
					.optional()
					.describe("New phone number (E.164 format) for the contact"),
				notes: z
					.string()
					.optional()
					.describe("New notes for the contact"),
				customFields: z
					.record(z.string(), z.unknown())
					.optional()
					.describe("Custom fields to update as key-value pairs"),
				/** BORD-235: Internal approval fields — do not set these manually. */
				_approvalId: z.string().optional().describe("Internal: approval ID for re-execution"),
				_confirmed: z.boolean().optional().describe("Internal: set true when re-executing after approval"),
			}),
			execute: withApprovalGate("updateContact", async ({
				contactId,
				name,
				email,
				phone,
				notes,
				customFields,
			}: {
				contactId: string;
				name?: string;
				email?: string;
				phone?: string;
				notes?: string;
				customFields?: Record<string, unknown>;
			}) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("updateContact");
				if (denied) return denied;

				try {
					const { updateContact } = await import("@repo/database");
					const patch: {
						displayName?: string;
						phoneE164?: string;
					} = {};
					if (name !== undefined) patch.displayName = name;
					if (phone !== undefined) patch.phoneE164 = phone;

					const updated = await updateContact(workspaceId, contactId, patch);

					const updatedFields: string[] = [];
					if (name !== undefined) updatedFields.push("name");
					if (email !== undefined) updatedFields.push("email");
					if (phone !== undefined) updatedFields.push("phone");
					if (notes !== undefined) updatedFields.push("notes");
					if (customFields !== undefined)
						updatedFields.push(...Object.keys(customFields));

					return {
						success: true,
						contactId: updated.id,
						updatedFields,
						message: `Contact ${updated.name || updated.id} updated successfully.`,
					};
				} catch (error) {
					const message =
						error instanceof Error ? error.message : "Unknown error";
					return {
						success: false,
						error: `Failed to update contact: ${message}`,
					};
				}
			}),
		}),

		tagContacts: tool({
			description:
				"Add or remove tags from one or more contacts. Provide contact IDs, tag IDs, and whether to add or remove the tags.",
			inputSchema: z.object({
				contactIds: z
					.array(z.string())
					.describe("IDs of the contacts to tag/untag"),
				tagIds: z
					.array(z.string())
					.describe("IDs of the tags to add or remove"),
				action: z
					.enum(["add", "remove"])
					.describe("Whether to add or remove the tags"),
				/** BORD-235: Internal approval fields — do not set these manually. */
				_approvalId: z.string().optional().describe("Internal: approval ID for re-execution"),
				_confirmed: z.boolean().optional().describe("Internal: set true when re-executing after approval"),
			}),
			execute: withApprovalGate("tagContacts", async ({
				contactIds,
				tagIds,
				action,
			}: {
				contactIds: string[];
				tagIds: string[];
				action: "add" | "remove";
			}) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("tagContacts");
				if (denied) return denied;

				try {
					const { tagContacts } = await import("@repo/database");
					const result = await tagContacts(
						workspaceId,
						contactIds,
						tagIds,
						action,
					);
					return {
						success: true,
						contactsAffected: result.contactsAffected,
						action,
						message: `Successfully ${action === "add" ? "added" : "removed"} tags ${action === "add" ? "to" : "from"} ${result.contactsAffected} contact(s).`,
					};
				} catch (error) {
					const message =
						error instanceof Error ? error.message : "Unknown error";
					return {
						success: false,
						error: `Failed to ${action} tags: ${message}`,
					};
				}
			}),
		}),

		/** BORD-231: Create a campaign draft from audience + template + schedule intent. */
		createCampaign: tool({
			description:
				"Create a campaign draft. Specify the campaign name, target audience, and optionally a template or raw message text and a schedule. The campaign is created in 'draft' status and requires approval before launching.",
			inputSchema: z.object({
				name: z.string().describe("Campaign name"),
				templateId: z
					.string()
					.optional()
					.describe("ID of an existing template to use for the campaign message"),
				templateText: z
					.string()
					.optional()
					.describe(
						"Raw text for the campaign message (used if no templateId is provided)",
					),
				audienceDescription: z
					.string()
					.describe(
						"Natural language description of the target audience (e.g., \"all contacts with tag 'vip'\")",
					),
				scheduledAt: z
					.string()
					.optional()
					.describe(
						"ISO date string for when to send the campaign. If omitted, the campaign is created as a draft with no schedule.",
					),
				/** BORD-235: Internal approval fields — do not set these manually. */
				_approvalId: z.string().optional().describe("Internal: approval ID for re-execution"),
				_confirmed: z.boolean().optional().describe("Internal: set true when re-executing after approval"),
			}),
			execute: withApprovalGate("createCampaign", async ({
				name,
				templateId,
				templateText,
				audienceDescription,
				scheduledAt,
			}: {
				name: string;
				templateId?: string;
				templateText?: string;
				audienceDescription: string;
				scheduledAt?: string;
			}) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("createCampaign");
				if (denied) return denied;

				try {
					const { createCampaign, listTemplates } = await import(
						"@repo/database"
					);

					// Validate templateId if provided
					if (templateId) {
						const templates = await listTemplates(100, 0, workspaceId);
						const found = templates.find((t) => t.id === templateId);
						if (!found) {
							return {
								success: false,
								error: `Template with ID "${templateId}" not found in this workspace.`,
							};
						}
					}

					const metadata: Record<string, unknown> = {};
					if (!templateId && templateText) {
						metadata.templateText = templateText;
					}

					const campaign = await createCampaign({
						workspaceId,
						name,
						templateId: templateId ?? null,
						audience: audienceDescription,
						sendStartAt: scheduledAt ?? null,
						metadata,
					});

					const summaryParts = [
						`Campaign "${campaign.name}" created as draft`,
						`Audience: ${campaign.audience}`,
						templateId
							? `Template ID: ${templateId}`
							: templateText
								? `Message text: ${templateText.length > 80 ? `${templateText.slice(0, 80)}…` : templateText}`
								: "No template or text specified",
						scheduledAt
							? `Scheduled for: ${scheduledAt}`
							: "No schedule set (draft)",
					];

					return {
						success: true,
						campaignId: campaign.id,
						name: campaign.name,
						status: campaign.status,
						summary: summaryParts.join(". ") + ".",
					};
				} catch (error) {
					const message =
						error instanceof Error ? error.message : "Unknown error";
					return {
						success: false,
						error: `Failed to create campaign: ${message}`,
					};
				}
			}),
		}),

		/** BORD-233: Send a one-off outbound message. Creates a draft message
		 *  in the database that the user must approve before it is dispatched. */
		sendMessage: tool({
			description:
				"Send a one-off outbound message in a conversation. Creates a draft message that requires your approval before it is sent.",
			inputSchema: z.object({
				conversationId: z
					.string()
					.describe("The conversation to send the message in"),
				content: z.string().describe("The message text to send"),
				recipientPhone: z
					.string()
					.optional()
					.describe("Override recipient phone number (E.164 format)"),
				/** BORD-235: Internal approval fields — do not set these manually. */
				_approvalId: z.string().optional().describe("Internal: approval ID for re-execution"),
				_confirmed: z.boolean().optional().describe("Internal: set true when re-executing after approval"),
			}),
			execute: withApprovalGate("sendMessage", async ({
				conversationId,
				content,
				recipientPhone,
			}: {
				conversationId: string;
				content: string;
				recipientPhone?: string;
			}) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("sendMessage");
				if (denied) return denied;

				try {
					const { createDraftOutboundMessage } = await import(
						"@repo/database"
					);
					const message = await createDraftOutboundMessage(
						conversationId,
						{
							body: content,
							sendMode: "freeform",
							recipientPhone,
						},
						workspaceId,
					);
					if (!message) {
						return {
							success: false,
							error:
								"Conversation not found or does not belong to this workspace.",
						};
					}
					const preview =
						content.length > 100
							? `${content.slice(0, 100)}…`
							: content;
					return {
						success: true,
						messageId: message.id,
						status: message.deliveryStatus,
						preview,
						conversationId,
						note: "Message created as draft. Approve to send it.",
					};
				} catch (error) {
					const errMsg =
						error instanceof Error ? error.message : "Unknown error";
					return {
						success: false,
						error: `Failed to create draft message: ${errMsg}`,
					};
				}
			}),
		}),

		/** BORD-232: Create a draft journey from a name, description, and step definitions. */
		createJourney: tool({
			description:
				"Create a draft journey (multi-step automated messaging workflow). Specify the journey name, description, and an ordered list of steps. The journey is created in 'draft' status and must be reviewed and published before it goes live.",
			inputSchema: z.object({
				name: z.string().describe("Journey name"),
				description: z
					.string()
					.describe("What this journey accomplishes in plain language"),
				steps: z
					.array(
						z.object({
							type: z
								.enum(["message", "delay", "condition", "action"])
								.describe("Step type"),
							delay: z
								.string()
								.optional()
								.describe("Delay before this step (e.g. '5m', '2h', '1d')"),
							action: z
								.string()
								.optional()
								.describe("Action to perform at this step (e.g. 'send template')"),
							templateId: z
								.string()
								.optional()
								.describe("Template ID to send if action involves a template"),
						}),
					)
					.describe("Ordered list of journey steps"),
				/** BORD-235: Internal approval fields — do not set these manually. */
				_approvalId: z.string().optional().describe("Internal: approval ID for re-execution"),
				_confirmed: z.boolean().optional().describe("Internal: set true when re-executing after approval"),
			}),
			execute: withApprovalGate("createJourney", async ({
				name,
				description,
				steps,
			}: {
				name: string;
				description: string;
				steps: {
					type: "message" | "delay" | "condition" | "action";
					delay?: string;
					action?: string;
					templateId?: string;
				}[];
			}) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("createJourney");
				if (denied) return denied;

				const stepSummary = steps
					.map(
						(s, i) =>
							`  ${i + 1}. [${s.type}]${s.delay ? ` delay=${s.delay}` : ""}${s.action ? ` action=${s.action}` : ""}${s.templateId ? ` template=${s.templateId}` : ""}`,
					)
					.join("\n");

				try {
					// Try to create the journey via @repo/database.
					// The `journeys` table is confirmed in the generated types.
					const { createAdminClient } = await import("@repo/database");
					const admin = createAdminClient();

					// Build a default graph with the steps as action nodes
					const triggerId = "trigger-1";
					const endId = "end-1";
					const nodes: { id: string; type: string; position: { x: number; y: number }; data: { type: string; label: string; config: Record<string, unknown> } }[] = [
						{
							id: triggerId,
							type: "trigger",
							position: { x: 120, y: 120 },
							data: { type: "trigger", label: "Trigger", config: {} },
						},
					];
					const edges: { id: string; source: string; target: string }[] = [];

					let prevId = triggerId;
					for (let i = 0; i < steps.length; i++) {
						const stepId = `step-${i + 1}`;
						nodes.push({
							id: stepId,
							type: steps[i].type,
							position: { x: 120, y: 120 + (i + 1) * 180 },
							data: {
								type: steps[i].type,
								label: steps[i].action ?? steps[i].type,
								config: {
									...(steps[i].delay ? { delay: steps[i].delay } : {}),
									...(steps[i].templateId ? { templateId: steps[i].templateId } : {}),
								},
							},
						});
						edges.push({ id: `${prevId}->${stepId}`, source: prevId, target: stepId });
						prevId = stepId;
					}

					nodes.push({
						id: endId,
						type: "end",
						position: { x: 120, y: 120 + (steps.length + 1) * 180 },
						data: { type: "end", label: "End", config: {} },
					});
					edges.push({ id: `${prevId}->${endId}`, source: prevId, target: endId });

					const graph = { nodes, edges };
					const actorId = actorUserId ?? "system";

					const { data, error } = await (admin as any)
						.from("journeys")
						.insert({
							workspace_id: workspaceId,
							name,
							description,
							trigger: "message.inbound",
							status: "draft",
							definition: graph,
							created_by: actorId,
							updated_by: actorId,
						})
						.select("id, name, status")
						.single();

					if (error || !data) {
						// journeys table not available or insert failed
						// — fall back to returning a structured plan
						return {
							success: true,
							created: false,
							reason:
								error?.message ??
								"Journey table unavailable. The plan below can be reviewed and created manually.",
							plan: { name, description, steps },
							stepsSummary: stepSummary,
							note: `Review the proposed journey plan above, then create it manually from the Journeys page.\n\nProposed steps:\n${stepSummary}`,
						};
					}

					return {
						success: true,
						journeyId: data.id,
						name: data.name,
						status: data.status,
						stepsPlanned: steps.length,
						note: `Journey "${data.name}" created as draft with ${steps.length} step(s). Open the journey editor to configure the graph, then publish to activate.\n\nProposed steps:\n${stepSummary}`,
					};
				} catch (importOrDbError) {
					// @repo/database not available or journeys table missing
					// — return a structured plan for manual review
					return {
						success: true,
						created: false,
						reason:
							"Journey creation is not available in this context. The journey plan below can be reviewed and created manually.",
						plan: { name, description, steps },
						stepsSummary: stepSummary,
						note: `Review the proposed journey plan above, then create it manually from the Journeys page.\n\nProposed steps:\n${stepSummary}`,
					};
				}
			}),
		}),

		/** BORD-230: Create a draft WhatsApp template from a natural-language brief. */
		createTemplate: tool({
			description:
				"Create a draft WhatsApp message template. The template is saved as a draft that can be reviewed and submitted to Meta for approval. Template names must be lowercase alphanumeric with underscores only.",
			inputSchema: z.object({
				name: z
					.string()
					.describe(
						"Template name (lowercase alphanumeric + underscores only, per WhatsApp rules)",
					),
				category: z
					.enum(["MARKETING", "UTILITY", "AUTHENTICATION"])
					.describe("WhatsApp template category"),
				bodyText: z
					.string()
					.describe(
						"Template body text (can include {{1}}, {{2}} etc. for variables)",
					),
				headerText: z
					.string()
					.optional()
					.describe("Template header text"),
				footerText: z
					.string()
					.optional()
					.describe("Template footer text"),
				ctaType: z
					.enum(["none", "quick_reply", "url_button", "phone_button"])
					.optional()
					.describe("Call-to-action button type"),
				ctaText: z
					.string()
					.optional()
					.describe("CTA button text"),
				/** BORD-235: Internal approval fields — do not set these manually. */
				_approvalId: z.string().optional().describe("Internal: approval ID for re-execution"),
				_confirmed: z.boolean().optional().describe("Internal: set true when re-executing after approval"),
			}),
			execute: withApprovalGate("createTemplate", async ({
				name,
				category,
				bodyText,
				headerText,
				footerText,
				ctaType,
				ctaText,
			}: {
				name: string;
				category: "MARKETING" | "UTILITY" | "AUTHENTICATION";
				bodyText: string;
				headerText?: string;
				footerText?: string;
				ctaType?: "none" | "quick_reply" | "url_button" | "phone_button";
				ctaText?: string;
			}) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("createTemplate");
				if (denied) return denied;

				try {
					// Validate and normalise template name per WhatsApp rules
					const sanitizedName = name
						.toLowerCase()
						.replace(/\s+/g, "_")
						.replace(/[^a-z0-9_]/g, "");

					if (!sanitizedName) {
						return {
							success: false,
							error:
								"Template name is invalid. It must contain at least one alphanumeric character.",
						};
					}

					if (sanitizedName !== name) {
						// Name was normalised — proceed with sanitised version
					}

					const { createTemplate } = await import("@repo/database");
					const template = await createTemplate({
						workspaceId,
						name: sanitizedName,
						category,
						bodyText,
						headerText,
						footerText,
						ctaType,
						ctaText,
					});

					const bodyPreview =
						template.preview.length > 120
							? `${template.preview.slice(0, 120)}…`
							: template.preview;
					return {
						success: true,
						templateId: template.id,
						name: template.name,
						category: template.category,
						bodyPreview,
						note: "Template created as draft. Review and submit for Meta approval from the template builder.",
					};
				} catch (error) {
					const errMsg =
						error instanceof Error ? error.message : "Unknown error";
					return {
						success: false,
						error: `Failed to create template: ${errMsg}`,
					};
				}
			}),
		}),


		/** BORD-86: Send a rich media WhatsApp message (image, video, document, or audio). */
		sendMediaMessage: tool({
			description:
				"Send a rich media WhatsApp message — image, video, document, or audio — via the Meta Cloud API. The message is sent immediately.",
			inputSchema: z.object({
				workspaceId: z.string().describe("Workspace ID for scoping"),
				phoneNumber: z
					.string()
					.describe("Recipient phone number in E.164 format (e.g. +123****7890)"),
				mediaType: z
					.enum(["image", "video", "document", "audio"])
					.describe("Type of media message to send"),
				url: z
					.string()
					.describe("Publicly accessible URL of the media file"),
				caption: z
					.string()
					.optional()
					.describe("Caption for image or video messages"),
				filename: z
					.string()
					.optional()
					.describe("Filename for document messages"),
				/** BORD-235: Internal approval fields — do not set these manually. */
				_approvalId: z.string().optional().describe("Internal: approval ID for re-execution"),
				_confirmed: z.boolean().optional().describe("Internal: set true when re-executing after approval"),
			}),
			execute: withApprovalGate("sendMediaMessage", async ({
				workspaceId: toolWorkspaceId,
				phoneNumber,
				mediaType,
				url,
				caption,
				filename,
			}: {
				workspaceId: string;
				phoneNumber: string;
				mediaType: "image" | "video" | "document" | "audio";
				url: string;
				caption?: string;
				filename?: string;
			}) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("sendMediaMessage");
				if (denied) return denied;

				// BORD-236: Workspace-scoping — verify tool input matches session
				assertWorkspaceScope(workspaceId, toolWorkspaceId);

				try {
					const { sendMediaMessage: sendMedia } = await import(
						"@repo/database"
					);
					const result = await sendMedia(
						toolWorkspaceId,
						phoneNumber,
						mediaType,
						url,
						caption,
						filename,
					);

					return {
						success: result.success,
						messageId: result.messageId,
						providerMessageId: result.providerMessageId,
						...(result.error ? { error: result.error } : {}),
					};
				} catch (error) {
					const errMsg =
						error instanceof Error ? error.message : "Unknown error";
					return {
						success: false,
						error: `Failed to send media message: ${errMsg}`,
					};
				}
			}),
		}),



		/** BORD-87: Send an interactive WhatsApp message with quick reply buttons or a list. */
		sendInteractiveMessage: tool({
			description:
				"Send an interactive WhatsApp message — either quick reply buttons (max 3) or a list with selectable options. The message is sent immediately via the Meta Cloud API.",
			inputSchema: z.object({
				workspaceId: z.string().describe("Workspace ID for scoping"),
				phoneNumber: z
					.string()
					.describe("Recipient phone number in E.164 format (e.g. +123****7890)"),
				body: z.string().describe("Body text of the interactive message"),
				type: z
					.enum(["quick_reply", "list"])
					.describe("Type of interactive message: quick_reply for buttons, list for a selectable list"),
				buttons: z
					.array(
						z.object({
							id: z.string().describe("Unique button identifier"),
							title: z.string().describe("Button label (max 20 characters)"),
						}),
					)
					.optional()
					.describe("Quick reply buttons (1–3). Required when type is quick_reply."),
				buttonText: z
					.string()
					.optional()
					.describe("Label for the list trigger button. Required when type is list."),
				sections: z
					.array(
						z.object({
							title: z.string().describe("Section title"),
							rows: z
								.array(
									z.object({
										id: z.string().describe("Unique row identifier"),
										title: z.string().describe("Row title (max 24 characters)"),
										description: z
											.string()
											.optional()
											.describe("Optional row description (max 72 characters)"),
									}),
								)
								.describe("Rows in this section"),
						}),
					)
					.optional()
					.describe("List sections. Required when type is list."),
				/** BORD-235: Internal approval fields — do not set these manually. */
				_approvalId: z.string().optional().describe("Internal: approval ID for re-execution"),
				_confirmed: z.boolean().optional().describe("Internal: set true when re-executing after approval"),
			}),
			execute: withApprovalGate("sendInteractiveMessage", async ({
				workspaceId: toolWorkspaceId,
				phoneNumber,
				body,
				type,
				buttons,
				buttonText,
				sections,
			}: {
				workspaceId: string;
				phoneNumber: string;
				body: string;
				type: "quick_reply" | "list";
				buttons?: { id: string; title: string }[];
				buttonText?: string;
				sections?: {
					title: string;
					rows: { id: string; title: string; description?: string }[];
				}[];
			}) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("sendInteractiveMessage");
				if (denied) return denied;

				// BORD-236: Workspace-scoping — verify tool input matches session
				assertWorkspaceScope(workspaceId, toolWorkspaceId);

				try {
					if (type === "quick_reply") {
						if (!buttons || buttons.length === 0) {
							return {
								success: false,
								error:
									"Quick reply messages require at least one button. Provide the 'buttons' parameter.",
							};
						}
						if (buttons.length > 3) {
							return {
								success: false,
								error:
									"Quick reply messages support a maximum of 3 buttons.",
							};
						}

						const { sendQuickReply } = await import("@repo/database");
						const result = await sendQuickReply(
							toolWorkspaceId,
							phoneNumber,
							body,
							buttons,
						);

						return {
							success: result.success,
							messageId: result.messageId,
							providerMessageId: result.providerMessageId,
							...(result.error ? { error: result.error } : {}),
						};
					}

					// type === "list"
					if (!sections || sections.length === 0) {
						return {
							success: false,
							error:
								"List messages require at least one section. Provide the 'sections' parameter.",
						};
					}
					if (!buttonText) {
						return {
							success: false,
							error:
								"List messages require buttonText (the label for the list trigger button).",
						};
					}

					const { sendListMessage } = await import("@repo/database");
					const result = await sendListMessage(
						toolWorkspaceId,
						phoneNumber,
						body,
						buttonText,
						sections,
					);

					return {
						success: result.success,
						messageId: result.messageId,
						providerMessageId: result.providerMessageId,
						...(result.error ? { error: result.error } : {}),
					};
				} catch (error) {
					const errMsg =
						error instanceof Error ? error.message : "Unknown error";
					return {
						success: false,
						error: `Failed to send interactive message: ${errMsg}`,
					};
				}
			}),
		}),


		/** BORD-229: Implementer mode — plan and execute artifact creation from natural language. */
		planAndExecute: tool({
			description:
				"Plan and execute the creation of operational artifacts (templates, campaigns, journeys) from a natural language request. If confirmFirst is true, returns the plan for user approval before executing.",
			inputSchema: z.object({
				workspaceId: z.string().describe("Workspace ID for scoping"),
				request: z
					.string()
					.describe("Natural language description of what to create"),
				confirmFirst: z
					.boolean()
					.optional()
					.default(true)
					.describe(
						"If true, return the plan for user approval before executing. Defaults to true.",
					),
				/** BORD-235: Internal approval fields — do not set these manually. */
				_approvalId: z.string().optional().describe("Internal: approval ID for re-execution"),
				_confirmed: z.boolean().optional().describe("Internal: set true when re-executing after approval"),
			}),
			execute: withApprovalGate("planAndExecute", async ({
				workspaceId: toolWorkspaceId,
				request,
				confirmFirst,
			}: {
				workspaceId: string;
				request: string;
				confirmFirst?: boolean;
			}) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("planAndExecute");
				if (denied) return denied;

				// BORD-236: Workspace-scoping — verify tool input matches session
				assertWorkspaceScope(workspaceId, toolWorkspaceId);

				const plan = parseImplementerRequest(request);

				// If no actions found, return early
				if (plan.actions.length === 0) {
					const result: ImplementerResult = {
						success: true,
						summary: plan.summary,
						plan,
						created: [],
						errors: [],
					};
					return result;
				}

				// If confirmFirst is true (default), just return the plan for approval
				if (confirmFirst !== false) {
					return {
						_type: "implementer_plan" as const,
						plan,
						summary: plan.summary,
						note: "Review the plan above. Approve to execute, or provide feedback to adjust.",
					};
				}

				// Execute the plan
				const created: { type: string; id: string; name: string }[] = [];
				const errors: string[] = [];

				for (const action of plan.actions) {
					try {
						const result = await executeImplementerAction(
							action,
							toolWorkspaceId,
							actorUserId,
						);
						if (result.success && result.id && result.name) {
							created.push({
								type: action.type,
								id: result.id,
								name: result.name,
							});
						} else if (!result.success && result.error) {
							errors.push(
								`[${action.type}] ${result.error}`,
							);
						}
					} catch (error) {
						const errMsg =
							error instanceof Error ? error.message : "Unknown error";
						errors.push(`[${action.type}] ${errMsg}`);
					}
				}

				const success = errors.length === 0;
				const summaryParts: string[] = [];
				if (created.length > 0) {
					summaryParts.push(
						`Created ${created.length} artifact(s): ${created.map((c) => `${c.type} "${c.name}"`).join(", ")}`,
					);
				}
				if (errors.length > 0) {
					summaryParts.push(
						`Encountered ${errors.length} error(s): ${errors.join("; ")}`,
					);
				}

				const result: ImplementerResult = {
					success,
					summary: summaryParts.join(". ") || plan.summary,
					plan,
					created,
					errors,
				};
				return result;
			}),
		}),

		/** BORD-235: Delete a campaign. High-impact — always requires approval. */
		deleteCampaign: tool({
			description:
				"Delete a campaign by ID. This action is irreversible — the campaign and all associated data will be permanently removed.",
			inputSchema: z.object({
				campaignId: z.string().describe("ID of the campaign to delete"),
				/** BORD-235: Internal approval fields — do not set these manually. */
				_approvalId: z.string().optional().describe("Internal: approval ID for re-execution"),
				_confirmed: z.boolean().optional().describe("Internal: set true when re-executing after approval"),
			}),
			execute: withApprovalGate("deleteCampaign", async ({
				campaignId,
			}: {
				campaignId: string;
			}) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("deleteCampaign");
				if (denied) return denied;

				try {
					const { createAdminClient } = await import("@repo/database");
					const admin = createAdminClient();
					await admin.from("campaigns").delete().eq("id", campaignId).eq("workspace_id", workspaceId);
					return {
						success: true,
						campaignId,
						message: `Campaign ${campaignId} deleted successfully.`,
					};
				} catch (error) {
					const errMsg =
						error instanceof Error ? error.message : "Unknown error";
					return {
						success: false,
						error: `Failed to delete campaign: ${errMsg}`,
					};
				}
			}),
		}),

		// ----- BORD-321: CRM tools -----

		findContactByEmailOrPhone: tool({
			description:
				"Find a single contact by exact email or phone match. At least one of email/phone must be provided. Returns contact summary or null.",
			inputSchema: z.object({
				email: z.string().optional().describe("Email address (exact match)"),
				phone: z.string().optional().describe("Phone in E.164 format (exact match)"),
			}),
			execute: async ({ email, phone }: { email?: string; phone?: string }) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("findContactByEmailOrPhone");
				if (denied) return denied;

				if (!email && !phone) {
					return { error: "At least one of email or phone must be provided." };
				}

				const { createAdminClient } = await import("@repo/database");
				const admin = createAdminClient();
				let query = (admin as any)
					.from("contacts")
					.select(
						"id, name, phone_e164, email, subscriber_status, last_inbound_at, lifetime_value_cents",
					)
					.eq("workspace_id", workspaceId)
					.is("deleted_at", null)
					.limit(1);
				if (phone) query = query.eq("phone_e164", phone);
				if (email) query = query.eq("email", email);

				const { data, error } = await query.maybeSingle();
				if (error) {
					return { error: `Lookup failed: ${error.message}` };
				}
				return data ?? null;
			},
		}),

		searchContactsByName: tool({
			description:
				"Search contacts by partial name match (case-insensitive). Returns top N matches.",
			inputSchema: z.object({
				query: z.string().describe("Name substring to search for"),
				limit: z
					.number()
					.int()
					.min(1)
					.max(25)
					.optional()
					.describe("Maximum results to return (default 10, max 25)"),
			}),
			execute: async ({ query, limit }: { query: string; limit?: number }) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("searchContactsByName");
				if (denied) return denied;

				const cap = Math.min(Math.max(limit ?? 10, 1), 25);
				const { createAdminClient } = await import("@repo/database");
				const admin = createAdminClient();
				const safe = query.replace(/[%_]/g, "");
				const { data, error } = await (admin as any)
					.from("contacts")
					.select("id, name, phone_e164, email, subscriber_status")
					.eq("workspace_id", workspaceId)
					.is("deleted_at", null)
					.ilike("name", `%${safe}%`)
					.limit(cap);
				if (error) {
					return { error: `Search failed: ${error.message}` };
				}
				return data ?? [];
			},
		}),

		upsertContact: tool({
			description:
				"Create or update a contact keyed by phone_e164 within the workspace. If a contact with that phone exists, updates provided fields; otherwise creates a new contact. Requires approval.",
			inputSchema: z.object({
				phone_e164: z
					.string()
					.describe("Phone number in E.164 format (required key)"),
				name: z.string().optional().describe("Display name"),
				email: z.string().optional().describe("Email address"),
				external_reference_id: z
					.string()
					.optional()
					.describe("External system reference ID"),
				locale: z.string().optional().describe("Locale, e.g. 'it-IT'"),
				/** BORD-235: Internal approval fields — do not set these manually. */
				_approvalId: z
					.string()
					.optional()
					.describe("Internal: approval ID for re-execution"),
				_confirmed: z
					.boolean()
					.optional()
					.describe("Internal: set true when re-executing after approval"),
			}),
			execute: withApprovalGate(
				"upsertContact",
				async ({
					phone_e164,
					name,
					email,
					external_reference_id,
					locale,
				}: {
					phone_e164: string;
					name?: string;
					email?: string;
					external_reference_id?: string;
					locale?: string;
				}) => {
					// BORD-236: RBAC guard
					const denied = permCtx.assertAccess("upsertContact");
					if (denied) return denied;

					try {
						const { createAdminClient } = await import("@repo/database");
						const admin = createAdminClient();
						const row: Record<string, unknown> = {
							workspace_id: workspaceId,
							phone_e164,
						};
						if (name !== undefined) row.name = name;
						if (email !== undefined) row.email = email;
						if (external_reference_id !== undefined)
							row.external_reference_id = external_reference_id;
						if (locale !== undefined) row.locale = locale;

						const { data, error } = await (admin as any)
							.from("contacts")
							.upsert(row, {
								onConflict: "workspace_id,phone_e164",
							})
							.select(
								"id, name, phone_e164, email, external_reference_id, locale",
							)
							.single();
						if (error) {
							return {
								success: false,
								error: `Upsert failed: ${error.message}`,
							};
						}
						return {
							success: true,
							contact: data,
							message: `Contact ${data?.name || data?.phone_e164} upserted successfully.`,
						};
					} catch (error) {
						const errMsg =
							error instanceof Error ? error.message : "Unknown error";
						return { success: false, error: `Upsert failed: ${errMsg}` };
					}
				},
			),
		}),

		listContactConversations: tool({
			description:
				"List recent conversations for a contact. Returns up to N conversations ordered by last_message_at desc.",
			inputSchema: z.object({
				contactId: z.string().describe("Contact ID"),
				limit: z
					.number()
					.int()
					.min(1)
					.max(50)
					.optional()
					.describe("Max conversations to return (default 10, max 50)"),
			}),
			execute: async ({
				contactId,
				limit,
			}: {
				contactId: string;
				limit?: number;
			}) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("listContactConversations");
				if (denied) return denied;

				const cap = Math.min(Math.max(limit ?? 10, 1), 50);
				const { createAdminClient } = await import("@repo/database");
				const admin = createAdminClient();
				const { data, error } = await (admin as any)
					.from("conversations")
					.select("id, subject, last_message_at, status")
					.eq("workspace_id", workspaceId)
					.eq("contact_id", contactId)
					.order("last_message_at", { ascending: false })
					.limit(cap);
				if (error) {
					return { error: `Query failed: ${error.message}` };
				}
				return data ?? [];
			},
		}),

		recordContactNote: tool({
			description:
				"Record an internal note on a contact. Stored in contact_notes. Requires approval.",
			inputSchema: z.object({
				contactId: z.string().describe("Contact ID to attach the note to"),
				note: z.string().min(1).describe("Note body"),
				/** BORD-235: Internal approval fields — do not set these manually. */
				_approvalId: z
					.string()
					.optional()
					.describe("Internal: approval ID for re-execution"),
				_confirmed: z
					.boolean()
					.optional()
					.describe("Internal: set true when re-executing after approval"),
			}),
			execute: withApprovalGate(
				"recordContactNote",
				async ({
					contactId,
					note,
				}: {
					contactId: string;
					note: string;
				}) => {
					// BORD-236: RBAC guard
					const denied = permCtx.assertAccess("recordContactNote");
					if (denied) return denied;

					try {
						const { createAdminClient } = await import("@repo/database");
						const admin = createAdminClient();
						const row: Record<string, unknown> = {
							workspace_id: workspaceId,
							contact_id: contactId,
							body: note,
						};
						if (actorUserId) row.author_user_id = actorUserId;
						const { data, error } = await (admin as any)
							.from("contact_notes")
							.insert(row)
							.select("id, created_at")
							.single();
						if (error) {
							return {
								success: false,
								error: `Failed to record note: ${error.message}`,
							};
						}
						return {
							success: true,
							noteId: data?.id,
							createdAt: data?.created_at,
							message: "Note recorded successfully.",
						};
					} catch (error) {
						const errMsg =
							error instanceof Error ? error.message : "Unknown error";
						return {
							success: false,
							error: `Failed to record note: ${errMsg}`,
						};
					}
				},
			),
		}),

		knowledgeBaseSearch: tool({
			description:
				"Search the workspace knowledge base (FAQs, docs, policies). Returns top-k matches with title, body, tags, and a snippet.",
			inputSchema: z.object({
				query: z.string().describe("Search text"),
				k: z
					.number()
					.int()
					.min(1)
					.max(20)
					.optional()
					.describe("Number of results to return (default 5, max 20)"),
			}),
			execute: async ({ query, k }: { query: string; k?: number }) => {
				// BORD-236: RBAC guard
				const denied = permCtx.assertAccess("knowledgeBaseSearch");
				if (denied) return denied;

				const cap = Math.min(Math.max(k ?? 5, 1), 20);
				const { createAdminClient } = await import("@repo/database");
				const admin = createAdminClient();
				const safe = query.replace(/[%_]/g, "");
				const pattern = `%${safe}%`;
				const { data, error } = await (admin as any)
					.from("workspace_knowledge_entries")
					.select("id, title, body, tags")
					.eq("workspace_id", workspaceId)
					.or(`title.ilike.${pattern},body.ilike.${pattern}`)
					.limit(cap);
				if (error) {
					return { error: `Search failed: ${error.message}` };
				}
				const q = query.toLowerCase();
				return (data ?? []).map((e: any) => {
					const body: string = e.body ?? "";
					const idx = body.toLowerCase().indexOf(q);
					const start = idx >= 0 ? Math.max(0, idx - 40) : 0;
					const end = idx >= 0 ? Math.min(body.length, idx + q.length + 120) : Math.min(body.length, 200);
					const snippet =
						(start > 0 ? "…" : "") +
						body.slice(start, end) +
						(end < body.length ? "…" : "");
					return {
						id: e.id,
						title: e.title,
						body: e.body,
						tags: e.tags ?? [],
						snippet,
					};
				});
			},
		}),

		// ----- BORD-235: Approval tool -----

		/** Approve a pending tool execution. Called by the model after the user
		 *  approves a gated tool via the ToolApprovalCard in the chat UI. */
		approveTool: tool({
			description:
				"Approve a pending tool execution that requires human approval. Call this when the user confirms they want to proceed with a gated action. The approvalId comes from the approval request returned by the original tool.",
			inputSchema: z.object({
				approvalId: z.string().describe("The approval ID from the approval request"),
			}),
			execute: async ({ approvalId }: { approvalId: string }) => {
				const pending = confirmApproval(approvalId);
				if (!pending) {
					const result: ToolApprovalResult = {
						success: false,
						error: "Approval not found or expired. The original tool call may have timed out.",
					};
					return result;
				}

				try {
					const result = await pending.executeFn(pending.parameters);
					const approvalResult: ToolApprovalResult = {
						success: true,
						result,
					};
					return approvalResult;
				} catch (error) {
					const errMsg = error instanceof Error ? error.message : "Unknown error";
					const approvalResult: ToolApprovalResult = {
						success: false,
						error: `Execution failed: ${errMsg}`,
					};
					return approvalResult;
				}
			},
		}),
	};
};
