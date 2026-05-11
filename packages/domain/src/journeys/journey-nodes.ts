import { z } from "zod";

// ── Trigger ────────────────────────────────────────────────────────────────

export const triggerEventSchema = z.enum([
	"message.inbound",
	"contact.created",
	"conversation.resolved",
	"webhook",
]);

export const triggerConfigSchema = z.object({
	event: triggerEventSchema,
	keyword: z.string().optional(),
	regex: z.string().optional(),
	webhookId: z.string().optional(),
});

export type TriggerConfig = z.infer<typeof triggerConfigSchema>;

// ── Condition ──────────────────────────────────────────────────────────────

export const conditionOperatorSchema = z.enum([
	"eq",
	"neq",
	"in",
	"not_in",
	"gt",
	"lt",
	"contains",
	"starts_with",
	"exists",
]);

export const conditionRuleSchema = z.object({
	field: z.string().min(1),
	op: conditionOperatorSchema,
	value: z.unknown().optional(),
});

export const conditionConfigSchema = z.object({
	mode: z.enum(["all", "any"]).default("all"),
	rules: z.array(conditionRuleSchema).default([]),
});

export type ConditionConfig = z.infer<typeof conditionConfigSchema>;

// ── Wait ───────────────────────────────────────────────────────────────────

export const waitConfigSchema = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("duration"),
		seconds: z
			.number()
			.int()
			.min(1)
			.max(30 * 24 * 3600),
	}),
	z.object({
		kind: z.literal("business_hours"),
		timezone: z.string().default("UTC"),
	}),
]);

export type WaitConfig = z.infer<typeof waitConfigSchema>;

// ── Send template ──────────────────────────────────────────────────────────

export const sendTemplateConfigSchema = z.object({
	templateId: z.string().min(1),
	language: z.string().default("en_US"),
	variables: z.record(z.string(), z.string()).default({}),
});

export type SendTemplateConfig = z.infer<typeof sendTemplateConfigSchema>;

// ── Send text ──────────────────────────────────────────────────────────────

export const sendTextConfigSchema = z.object({
	body: z.string().min(1),
});

export type SendTextConfig = z.infer<typeof sendTextConfigSchema>;

// ── Send flow ──────────────────────────────────────────────────────────────

export const sendFlowConfigSchema = z.object({
	flowId: z.string().min(1),
	cta: z.string().min(1).max(30).default("Apri"),
	body: z.string().min(1).default("Completa il modulo su WhatsApp."),
	startScreenId: z
		.string()
		.regex(/^[A-Z][A-Z0-9_]{0,63}$/)
		.optional(),
	flowTokenStrategy: z.enum(["run_id", "custom"]).default("run_id"),
	flowToken: z.string().optional(),
	initialData: z.record(z.string(), z.unknown()).default({}),
});

export type SendFlowConfig = z.infer<typeof sendFlowConfigSchema>;

// ── Tag ────────────────────────────────────────────────────────────────────

export const tagConfigSchema = z.object({
	op: z.enum(["add", "remove"]),
	tags: z.array(z.string().min(1)).min(1),
});

export type TagConfig = z.infer<typeof tagConfigSchema>;

// ── Set attribute ──────────────────────────────────────────────────────────

export const setAttributeConfigSchema = z.object({
	key: z.string().min(1),
	value: z.string(),
	ttlDays: z.number().int().positive().optional(),
});

export type SetAttributeConfig = z.infer<typeof setAttributeConfigSchema>;

// ── Handoff ────────────────────────────────────────────────────────────────

export const handoffConfigSchema = z.object({
	target: z.enum(["team", "agent", "inbox"]),
	id: z.string().min(1),
	note: z.string().optional(),
	priority: z.enum(["low", "normal", "high"]).default("normal"),
	needsHuman: z.boolean().default(true),
});

// ── Archive conversation ───────────────────────────────────────────────────
export const archiveConversationConfigSchema = z.object({
	reason: z.string().default("journey_completed"),
});

export type ArchiveConversationConfig = z.infer<
	typeof archiveConversationConfigSchema
>;

export type HandoffConfig = z.infer<typeof handoffConfigSchema>;

// ── End ────────────────────────────────────────────────────────────────────

export const endConfigSchema = z.object({
	reason: z.enum(["completed", "stopped", "opted_out"]).default("completed"),
});

export type EndConfig = z.infer<typeof endConfigSchema>;

// ── Send interactive (reply buttons or list) ──────────────────────────────
export const sendInteractiveConfigSchema = z.object({
	body: z.string().min(1),
	// "buttons" is the default WhatsApp reply-button experience (<=3 choices).
	// "list" lets us pack up to 10 rows into a single message, which we need
	// for FAQ menus and n-star rating flows beyond 3 buckets.
	interactiveType: z.enum(["buttons", "list"]).default("buttons"),
	buttons: z
		.array(
			z.object({
				id: z.string().min(1),
				title: z.string().min(1),
			}),
		)
		.max(3)
		.optional(),
	listItems: z
		.array(
			z.object({
				id: z.string().min(1),
				title: z.string().min(1),
				description: z.string().optional(),
			}),
		)
		.max(10)
		.optional(),
	listButtonLabel: z.string().optional(),
	header: z.string().optional(),
	footer: z.string().optional(),
});

export type SendInteractiveConfig = z.infer<typeof sendInteractiveConfigSchema>;

// ── Send URL button (CTA with external link) ───────────────────────────────
export const sendUrlButtonConfigSchema = z.object({
	body: z.string().min(1),
	buttonLabel: z.string().min(1),
	url: z.string().url(),
	header: z.string().optional(),
	footer: z.string().optional(),
});

export type SendUrlButtonConfig = z.infer<typeof sendUrlButtonConfigSchema>;

// ── Wait for reply ──────────────────────────────────────────────────────────
export const waitForReplyConfigSchema = z.object({
	expectedType: z.enum(["button", "text", "flow", "any"]).default("button"),
	timeoutHours: z.number().int().min(1).max(72).default(24),
	// Which button ID maps to which outgoing edge label
	buttonRoutes: z.record(z.string(), z.string()).default({}), // { buttonId -> edge label }
});

export type WaitForReplyConfig = z.infer<typeof waitForReplyConfigSchema>;

// ── Node taxonomy ──────────────────────────────────────────────────────────

export const journeyNodeTypeSchema = z.enum([
	"trigger",
	"condition",
	"wait",
	"send_text",
	"send_template",
	"send_flow",
	"send_interactive",
	"send_url_button",
	"wait_for_reply",
	"tag",
	"set_attribute",
	"handoff",
	"archive_conversation",
	"end",
]);

export type JourneyNodeType = z.infer<typeof journeyNodeTypeSchema>;

// Discriminated union for strongly-typed node data.
export const journeyNodeDataSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("trigger"),
		label: z.string().default("Trigger"),
		config: triggerConfigSchema,
	}),
	z.object({
		type: z.literal("condition"),
		label: z.string().default("Condition"),
		config: conditionConfigSchema,
	}),
	z.object({
		type: z.literal("wait"),
		label: z.string().default("Wait"),
		config: waitConfigSchema,
	}),
	z.object({
		type: z.literal("send_text"),
		label: z.string().default("Send text"),
		config: sendTextConfigSchema,
	}),
	z.object({
		type: z.literal("send_template"),
		label: z.string().default("Send template"),
		config: sendTemplateConfigSchema,
	}),
	z.object({
		type: z.literal("send_flow"),
		label: z.string().default("Send flow"),
		config: sendFlowConfigSchema,
	}),
	z.object({
		type: z.literal("send_interactive"),
		label: z.string().default("Send interactive"),
		config: sendInteractiveConfigSchema,
	}),
	z.object({
		type: z.literal("send_url_button"),
		label: z.string().default("Send URL button"),
		config: sendUrlButtonConfigSchema,
	}),
	z.object({
		type: z.literal("wait_for_reply"),
		label: z.string().default("Wait for reply"),
		config: waitForReplyConfigSchema,
	}),
	z.object({
		type: z.literal("tag"),
		label: z.string().default("Tag"),
		config: tagConfigSchema,
	}),
	z.object({
		type: z.literal("set_attribute"),
		label: z.string().default("Set attribute"),
		config: setAttributeConfigSchema,
	}),
	z.object({
		type: z.literal("handoff"),
		label: z.string().default("Handoff"),
		config: handoffConfigSchema,
	}),
	z.object({
		type: z.literal("archive_conversation"),
		label: z.string().default("Archive conversation"),
		config: archiveConversationConfigSchema,
	}),
	z.object({
		type: z.literal("end"),
		label: z.string().default("End"),
		config: endConfigSchema,
	}),
]);

export type JourneyNodeData = z.infer<typeof journeyNodeDataSchema>;

// ── Node & edge records (graph payload) ────────────────────────────────────

export const journeyNodeSchema = z.object({
	id: z.string().min(1),
	type: journeyNodeTypeSchema,
	position: z.object({ x: z.number(), y: z.number() }),
	data: journeyNodeDataSchema,
});

export type JourneyNode = z.infer<typeof journeyNodeSchema>;

export const journeyEdgeSchema = z.object({
	id: z.string().min(1),
	source: z.string().min(1),
	target: z.string().min(1),
	sourceHandle: z.string().nullable().optional(),
	targetHandle: z.string().nullable().optional(),
	label: z.string().optional(),
});

export type JourneyEdge = z.infer<typeof journeyEdgeSchema>;

export const journeyViewportSchema = z.object({
	x: z.number().default(0),
	y: z.number().default(0),
	zoom: z.number().default(1),
});

export type JourneyViewport = z.infer<typeof journeyViewportSchema>;

export const journeyGraphSchema = z.object({
	nodes: z.array(journeyNodeSchema).default([]),
	edges: z.array(journeyEdgeSchema).default([]),
	viewport: journeyViewportSchema.optional(),
});

export type JourneyGraph = z.infer<typeof journeyGraphSchema>;

// Visual / UX metadata for the palette.

export interface JourneyNodeMeta {
	readonly type: JourneyNodeType;
	readonly label: string;
	readonly description: string;
	readonly accent:
		| "emerald"
		| "amber"
		| "blue"
		| "purple"
		| "orange"
		| "neutral";
}

export const JOURNEY_NODE_META: Record<JourneyNodeType, JourneyNodeMeta> = {
	trigger: {
		type: "trigger",
		label: "Trigger",
		description: "Starts the journey from an inbound event.",
		accent: "emerald",
	},
	condition: {
		type: "condition",
		label: "Condition",
		description: "Branch based on contact/message data.",
		accent: "amber",
	},
	wait: {
		type: "wait",
		label: "Wait",
		description: "Pause for a duration or business hours.",
		accent: "blue",
	},
	send_text: {
		type: "send_text",
		label: "Send text",
		description: "Send a plain WhatsApp text message.",
		accent: "emerald",
	},
	send_template: {
		type: "send_template",
		label: "Send template",
		description: "Send an approved WhatsApp template.",
		accent: "emerald",
	},
	send_flow: {
		type: "send_flow",
		label: "Send flow",
		description: "Launch a WhatsApp Flow screen set.",
		accent: "emerald",
	},
	send_interactive: {
		type: "send_interactive",
		label: "Send interactive",
		description: "Send a message with quick-reply buttons.",
		accent: "emerald",
	},
	send_url_button: {
		type: "send_url_button",
		label: "Send URL button",
		description: "Send a message with a single call-to-action URL button.",
		accent: "emerald",
	},
	wait_for_reply: {
		type: "wait_for_reply",
		label: "Wait for reply",
		description: "Park the journey until the contact replies.",
		accent: "blue",
	},
	tag: {
		type: "tag",
		label: "Tag",
		description: "Add or remove tags from the contact.",
		accent: "purple",
	},
	set_attribute: {
		type: "set_attribute",
		label: "Set attribute",
		description: "Update a contact attribute value.",
		accent: "purple",
	},
	handoff: {
		type: "handoff",
		label: "Handoff",
		description: "Assign to a teammate or team queue.",
		accent: "orange",
	},
	archive_conversation: {
		type: "archive_conversation",
		label: "Archive conversation",
		description: "Move the conversation to archive after prior steps finish.",
		accent: "neutral",
	},
	end: {
		type: "end",
		label: "End",
		description: "Mark the journey as complete.",
		accent: "neutral",
	},
};

export const DEFAULT_NODE_CONFIG: {
	[K in JourneyNodeType]: Extract<JourneyNodeData, { type: K }>["config"];
} = {
	trigger: { event: "message.inbound" },
	condition: { mode: "all", rules: [] },
	wait: { kind: "duration", seconds: 60 },
	send_text: { body: "" },
	send_template: { templateId: "", language: "en_US", variables: {} },
	send_flow: {
		flowId: "",
		cta: "Apri",
		body: "Completa il modulo su WhatsApp.",
		flowTokenStrategy: "run_id",
		initialData: {},
	},
	send_interactive: {
		body: "",
		interactiveType: "buttons",
		buttons: [{ id: "btn_1", title: "Yes" }],
	},
	send_url_button: {
		body: "",
		buttonLabel: "Open",
		url: "https://example.com",
	},
	wait_for_reply: {
		expectedType: "button",
		timeoutHours: 24,
		buttonRoutes: {},
	},
	tag: { op: "add", tags: [] },
	set_attribute: { key: "", value: "" },
	handoff: { target: "team", id: "", priority: "normal", needsHuman: true },
	archive_conversation: { reason: "journey_completed" },
	end: { reason: "completed" },
};
