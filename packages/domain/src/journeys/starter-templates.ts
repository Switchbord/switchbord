import type { JourneyGraph } from "./journey-nodes";

/**
 * Starter journey templates — BORD-320.
 *
 * Each entry is a fully-formed JourneyGraph that the /journeys page can
 * clone into a new draft for the operator to tweak and publish. The graphs
 * lean on the existing node taxonomy (trigger, send_interactive,
 * wait_for_reply, tag, handoff, set_attribute, send_template, wait,
 * condition, end) plus the new send_url_button type.
 *
 * A note on loops: journeyGraphSchema + validator forbid cycles, so "Serve
 * altro?" style re-entry is modelled as a single follow-up prompt with a
 * handoff branch rather than a true loop back to the FAQ menu.
 */
export type JourneyStarterCategory =
	| "lead"
	| "feedback"
	| "retention"
	| "support";

export interface JourneyStarterTemplate {
	readonly key: string;
	readonly name: string;
	readonly description: string;
	readonly category: JourneyStarterCategory;
	readonly graph: JourneyGraph;
}

// ── Helpers ────────────────────────────────────────────────────────────────

const pos = (x: number, y: number) => ({ x, y });

// ── lead_capture ───────────────────────────────────────────────────────────

const leadCaptureGraph: JourneyGraph = {
	nodes: [
		{
			id: "trigger",
			type: "trigger",
			position: pos(80, 80),
			data: {
				type: "trigger",
				label: "Inbound: quote keyword",
				config: {
					event: "message.inbound",
					regex: "(quote|preventivo)",
				},
			},
		},
		{
			id: "ask_name",
			type: "send_interactive",
			position: pos(80, 220),
			data: {
				type: "send_interactive",
				label: "Ask full name",
				config: {
					body: "Hi! To prepare your quote we need a few details. What is your full name?",
					interactiveType: "buttons",
					buttons: [{ id: "lead_start", title: "Let's go" }],
				},
			},
		},
		{
			id: "wait_name",
			type: "wait_for_reply",
			position: pos(80, 360),
			data: {
				type: "wait_for_reply",
				label: "Capture name",
				config: {
					expectedType: "text",
					timeoutHours: 24,
					buttonRoutes: {},
				},
			},
		},
		{
			id: "ask_phone",
			type: "send_interactive",
			position: pos(80, 500),
			data: {
				type: "send_interactive",
				label: "Ask phone",
				config: {
					body: "Thanks! What is the best phone number to reach you on?",
					interactiveType: "buttons",
					buttons: [{ id: "lead_phone_ok", title: "OK" }],
				},
			},
		},
		{
			id: "wait_phone",
			type: "wait_for_reply",
			position: pos(80, 640),
			data: {
				type: "wait_for_reply",
				label: "Capture phone",
				config: {
					expectedType: "text",
					timeoutHours: 24,
					buttonRoutes: {},
				},
			},
		},
		{
			id: "ask_email",
			type: "send_interactive",
			position: pos(80, 780),
			data: {
				type: "send_interactive",
				label: "Ask email",
				config: {
					body: "Great. What email should we send the quote to?",
					interactiveType: "buttons",
					buttons: [{ id: "lead_email_ok", title: "OK" }],
				},
			},
		},
		{
			id: "wait_email",
			type: "wait_for_reply",
			position: pos(80, 920),
			data: {
				type: "wait_for_reply",
				label: "Capture email",
				config: {
					expectedType: "text",
					timeoutHours: 24,
					buttonRoutes: {},
				},
			},
		},
		{
			id: "ask_consent",
			type: "send_interactive",
			position: pos(80, 1060),
			data: {
				type: "send_interactive",
				label: "Ask consent",
				config: {
					body: "Do you consent to being contacted about this quote and future offers?",
					interactiveType: "buttons",
					buttons: [
						{ id: "consent_yes", title: "Yes, contact me" },
						{ id: "consent_no", title: "No thanks" },
					],
				},
			},
		},
		{
			id: "wait_consent",
			type: "wait_for_reply",
			position: pos(80, 1200),
			data: {
				type: "wait_for_reply",
				label: "Capture consent",
				config: {
					expectedType: "button",
					timeoutHours: 24,
					buttonRoutes: {
						consent_yes: "consent_granted",
						consent_no: "consent_declined",
					},
				},
			},
		},
		{
			id: "record_consent",
			type: "set_attribute",
			position: pos(80, 1340),
			data: {
				type: "set_attribute",
				label: "Record consent (subscriber_status)",
				config: {
					key: "subscriber_status",
					value: "subscribed",
				},
			},
		},
		{
			id: "tag_lead",
			type: "tag",
			position: pos(80, 1480),
			data: {
				type: "tag",
				label: "Tag as sales lead",
				config: { op: "add", tags: ["sales", "lead_capture"] },
			},
		},
		{
			id: "confirm",
			type: "send_interactive",
			position: pos(80, 1620),
			data: {
				type: "send_interactive",
				label: "Confirmation",
				config: {
					body: "Thanks! One of our team will be with you shortly to send your quote.",
					interactiveType: "buttons",
					buttons: [{ id: "lead_done", title: "Thanks" }],
				},
			},
		},
		{
			id: "handoff_sales",
			type: "handoff",
			position: pos(80, 1760),
			data: {
				type: "handoff",
				label: "Handoff to sales",
				config: {
					target: "team",
					id: "sales",
					priority: "high",
					needsHuman: true,
					note: "New qualified lead — quote requested via WhatsApp.",
				},
			},
		},
		{
			id: "declined_end_tag",
			type: "tag",
			position: pos(420, 1340),
			data: {
				type: "tag",
				label: "Tag declined",
				config: { op: "add", tags: ["consent_declined"] },
			},
		},
		{
			id: "declined_goodbye",
			type: "send_interactive",
			position: pos(420, 1480),
			data: {
				type: "send_interactive",
				label: "Acknowledge decline",
				config: {
					body: "No problem — we won't contact you further. Reply anytime if you change your mind.",
					interactiveType: "buttons",
					buttons: [{ id: "lead_ack", title: "OK" }],
				},
			},
		},
		{
			id: "end_done",
			type: "end",
			position: pos(80, 1900),
			data: { type: "end", label: "End", config: { reason: "completed" } },
		},
		{
			id: "end_declined",
			type: "end",
			position: pos(420, 1620),
			data: {
				type: "end",
				label: "End (declined)",
				config: { reason: "opted_out" },
			},
		},
	],
	edges: [
		{ id: "e1", source: "trigger", target: "ask_name" },
		{ id: "e2", source: "ask_name", target: "wait_name" },
		{ id: "e3", source: "wait_name", target: "ask_phone" },
		{ id: "e4", source: "ask_phone", target: "wait_phone" },
		{ id: "e5", source: "wait_phone", target: "ask_email" },
		{ id: "e6", source: "ask_email", target: "wait_email" },
		{ id: "e7", source: "wait_email", target: "ask_consent" },
		{ id: "e8", source: "ask_consent", target: "wait_consent" },
		{
			id: "e9",
			source: "wait_consent",
			target: "record_consent",
			label: "consent_granted",
		},
		{
			id: "e10",
			source: "wait_consent",
			target: "declined_end_tag",
			label: "consent_declined",
		},
		{ id: "e11", source: "record_consent", target: "tag_lead" },
		{ id: "e12", source: "tag_lead", target: "confirm" },
		{ id: "e13", source: "confirm", target: "handoff_sales" },
		{ id: "e14", source: "handoff_sales", target: "end_done" },
		{ id: "e15", source: "declined_end_tag", target: "declined_goodbye" },
		{ id: "e16", source: "declined_goodbye", target: "end_declined" },
	],
};

// ── post_stay_feedback ─────────────────────────────────────────────────────

const postStayFeedbackGraph: JourneyGraph = {
	nodes: [
		{
			id: "trigger",
			type: "trigger",
			position: pos(80, 80),
			data: {
				type: "trigger",
				label: "Template sent: post_stay_feedback_request",
				config: {
					event: "webhook",
					webhookId: "template.sent:post_stay_feedback_request",
				},
			},
		},
		{
			id: "wait_two_days",
			type: "wait",
			position: pos(80, 220),
			data: {
				type: "wait",
				label: "Wait 2 days",
				config: { kind: "duration", seconds: 2 * 24 * 3600 },
			},
		},
		{
			id: "ask_rating",
			type: "send_interactive",
			position: pos(80, 360),
			data: {
				type: "send_interactive",
				label: "Ask 1-5 star rating",
				config: {
					body: "How would you rate your recent stay? Tap a star.",
					interactiveType: "list",
					listButtonLabel: "Rate",
					listItems: [
						{ id: "star_1", title: "★ 1 — Poor" },
						{ id: "star_2", title: "★★ 2 — Below expectations" },
						{ id: "star_3", title: "★★★ 3 — OK" },
						{ id: "star_4", title: "★★★★ 4 — Good" },
						{ id: "star_5", title: "★★★★★ 5 — Excellent" },
					],
				},
			},
		},
		{
			id: "wait_rating",
			type: "wait_for_reply",
			position: pos(80, 500),
			data: {
				type: "wait_for_reply",
				label: "Capture rating",
				config: {
					expectedType: "button",
					timeoutHours: 72,
					buttonRoutes: {
						star_1: "detractor",
						star_2: "detractor",
						star_3: "detractor",
						star_4: "promoter",
						star_5: "promoter",
					},
				},
			},
		},
		{
			id: "tag_detractor",
			type: "tag",
			position: pos(-160, 640),
			data: {
				type: "tag",
				label: "Tag nps_detractor",
				config: { op: "add", tags: ["nps_detractor"] },
			},
		},
		{
			id: "notify_operator",
			type: "handoff",
			position: pos(-160, 780),
			data: {
				type: "handoff",
				label: "Notify operator",
				config: {
					target: "team",
					id: "customer_success",
					priority: "high",
					needsHuman: true,
					note: "NPS detractor — recent stay feedback ≤ 3 stars.",
				},
			},
		},
		{
			id: "promoter_url",
			type: "send_url_button",
			position: pos(320, 640),
			data: {
				type: "send_url_button",
				label: "Send review link",
				config: {
					body: "So glad you enjoyed your stay! Would you share a short public review?",
					buttonLabel: "Leave a review",
					url: "https://g.page/r/your-review-site",
				},
			},
		},
		{
			id: "end_detractor",
			type: "end",
			position: pos(-160, 920),
			data: { type: "end", label: "End", config: { reason: "completed" } },
		},
		{
			id: "end_promoter",
			type: "end",
			position: pos(320, 780),
			data: { type: "end", label: "End", config: { reason: "completed" } },
		},
	],
	edges: [
		{ id: "e1", source: "trigger", target: "wait_two_days" },
		{ id: "e2", source: "wait_two_days", target: "ask_rating" },
		{ id: "e3", source: "ask_rating", target: "wait_rating" },
		{
			id: "e4",
			source: "wait_rating",
			target: "tag_detractor",
			label: "detractor",
		},
		{
			id: "e5",
			source: "wait_rating",
			target: "promoter_url",
			label: "promoter",
		},
		{ id: "e6", source: "tag_detractor", target: "notify_operator" },
		{ id: "e7", source: "notify_operator", target: "end_detractor" },
		{ id: "e8", source: "promoter_url", target: "end_promoter" },
	],
};

// ── winback ────────────────────────────────────────────────────────────────

const winbackGraph: JourneyGraph = {
	nodes: [
		{
			id: "trigger",
			type: "trigger",
			position: pos(80, 80),
			data: {
				type: "trigger",
				label: "Inbound after winback_offstream_offer",
				config: {
					event: "message.inbound",
					keyword: "winback_offstream_offer",
				},
			},
		},
		{
			id: "wait_reply",
			type: "wait_for_reply",
			position: pos(80, 220),
			data: {
				type: "wait_for_reply",
				label: "Route button reply",
				config: {
					expectedType: "button",
					timeoutHours: 72,
					buttonRoutes: {
						winback_more: "more",
						winback_later: "later",
						winback_optout: "optout",
					},
				},
			},
		},
		{
			id: "tag_interested",
			type: "tag",
			position: pos(-220, 360),
			data: {
				type: "tag",
				label: "Tag winback_interested",
				config: { op: "add", tags: ["winback_interested"] },
			},
		},
		{
			id: "handoff_sales",
			type: "handoff",
			position: pos(-220, 500),
			data: {
				type: "handoff",
				label: "Handoff to sales",
				config: {
					target: "team",
					id: "sales",
					priority: "normal",
					needsHuman: true,
					note: "Winback — contact asked for more info.",
				},
			},
		},
		{
			id: "wait_30d",
			type: "wait",
			position: pos(80, 360),
			data: {
				type: "wait",
				label: "Wait 30 days",
				config: { kind: "duration", seconds: 30 * 24 * 3600 },
			},
		},
		{
			id: "reengage",
			type: "send_template",
			position: pos(80, 500),
			data: {
				type: "send_template",
				label: "Re-engage template",
				config: {
					templateId: "winback_reengage",
					language: "it_IT",
					variables: {},
				},
			},
		},
		{
			id: "optout",
			type: "set_attribute",
			position: pos(380, 360),
			data: {
				type: "set_attribute",
				label: "Opt-out contact",
				config: {
					key: "subscriber_status",
					value: "unsubscribed",
				},
			},
		},
		{
			id: "optout_ack",
			type: "send_interactive",
			position: pos(380, 500),
			data: {
				type: "send_interactive",
				label: "Confirm opt-out",
				config: {
					body: "Got it — we won't message you again. Reply anytime if you change your mind.",
					interactiveType: "buttons",
					buttons: [{ id: "ack", title: "OK" }],
				},
			},
		},
		{
			id: "end_more",
			type: "end",
			position: pos(-220, 640),
			data: { type: "end", label: "End", config: { reason: "completed" } },
		},
		{
			id: "end_later",
			type: "end",
			position: pos(80, 640),
			data: { type: "end", label: "End", config: { reason: "completed" } },
		},
		{
			id: "end_optout",
			type: "end",
			position: pos(380, 640),
			data: {
				type: "end",
				label: "End (opted out)",
				config: { reason: "opted_out" },
			},
		},
	],
	edges: [
		{ id: "e1", source: "trigger", target: "wait_reply" },
		{
			id: "e2",
			source: "wait_reply",
			target: "tag_interested",
			label: "more",
		},
		{ id: "e3", source: "wait_reply", target: "wait_30d", label: "later" },
		{ id: "e4", source: "wait_reply", target: "optout", label: "optout" },
		{ id: "e5", source: "tag_interested", target: "handoff_sales" },
		{ id: "e6", source: "handoff_sales", target: "end_more" },
		{ id: "e7", source: "wait_30d", target: "reengage" },
		{ id: "e8", source: "reengage", target: "end_later" },
		{ id: "e9", source: "optout", target: "optout_ack" },
		{ id: "e10", source: "optout_ack", target: "end_optout" },
	],
};

// ── faq_bot ────────────────────────────────────────────────────────────────
//
// Note: journey graphs must be acyclic (see validator.ts), so the
// "Serve altro?" loop is modelled as a single follow-up prompt with a
// handoff branch instead of a true cycle back to the menu.

const faqBotGraph: JourneyGraph = {
	nodes: [
		{
			id: "trigger",
			type: "trigger",
			position: pos(80, 80),
			data: {
				type: "trigger",
				label: "Inbound: help keyword",
				config: {
					event: "message.inbound",
					regex: "(help|info|aiuto)",
				},
			},
		},
		{
			id: "menu",
			type: "send_interactive",
			position: pos(80, 220),
			data: {
				type: "send_interactive",
				label: "FAQ menu",
				config: {
					body: "Come possiamo aiutarti? Scegli un argomento:",
					interactiveType: "list",
					listButtonLabel: "Scegli",
					listItems: [
						{ id: "faq_orari", title: "Orari" },
						{ id: "faq_sedi", title: "Sedi" },
						{ id: "faq_pagare", title: "Come pagare" },
						{ id: "faq_cancel", title: "Cancellazioni" },
						{ id: "faq_operatore", title: "Parla con operatore" },
					],
				},
			},
		},
		{
			id: "wait_choice",
			type: "wait_for_reply",
			position: pos(80, 360),
			data: {
				type: "wait_for_reply",
				label: "Capture choice",
				config: {
					expectedType: "button",
					timeoutHours: 24,
					buttonRoutes: {
						faq_orari: "orari",
						faq_sedi: "sedi",
						faq_pagare: "pagare",
						faq_cancel: "cancel",
						faq_operatore: "operatore",
					},
				},
			},
		},
		// Answer nodes
		{
			id: "ans_orari",
			type: "send_interactive",
			position: pos(-500, 500),
			data: {
				type: "send_interactive",
				label: "Orari",
				config: {
					body: "Siamo aperti lun-ven 9:00-18:00 e sabato 10:00-14:00.",
					interactiveType: "buttons",
					buttons: [{ id: "faq_ack", title: "Grazie" }],
				},
			},
		},
		{
			id: "ans_sedi",
			type: "send_interactive",
			position: pos(-250, 500),
			data: {
				type: "send_interactive",
				label: "Sedi",
				config: {
					body: "Abbiamo sedi a Milano, Roma e Napoli. Rispondi per ricevere gli indirizzi.",
					interactiveType: "buttons",
					buttons: [{ id: "faq_ack", title: "Grazie" }],
				},
			},
		},
		{
			id: "ans_pagare",
			type: "send_interactive",
			position: pos(0, 500),
			data: {
				type: "send_interactive",
				label: "Come pagare",
				config: {
					body: "Accettiamo carte, bonifico e PayPal. Ti invieremo il link di pagamento dopo la conferma.",
					interactiveType: "buttons",
					buttons: [{ id: "faq_ack", title: "Grazie" }],
				},
			},
		},
		{
			id: "ans_cancel",
			type: "send_interactive",
			position: pos(250, 500),
			data: {
				type: "send_interactive",
				label: "Cancellazioni",
				config: {
					body: "Puoi cancellare gratuitamente fino a 48h prima. Dopo applichiamo una penale del 30%.",
					interactiveType: "buttons",
					buttons: [{ id: "faq_ack", title: "Grazie" }],
				},
			},
		},
		// Common follow-up
		{
			id: "follow_up",
			type: "send_interactive",
			position: pos(-125, 680),
			data: {
				type: "send_interactive",
				label: "Serve altro?",
				config: {
					body: "Serve altro?",
					interactiveType: "buttons",
					buttons: [
						{ id: "faq_more_yes", title: "Sì, parla con operatore" },
						{ id: "faq_more_no", title: "No grazie" },
					],
				},
			},
		},
		{
			id: "wait_follow_up",
			type: "wait_for_reply",
			position: pos(-125, 820),
			data: {
				type: "wait_for_reply",
				label: "Capture follow-up",
				config: {
					expectedType: "button",
					timeoutHours: 24,
					buttonRoutes: {
						faq_more_yes: "operator",
						faq_more_no: "done",
					},
				},
			},
		},
		// Operator handoff (shared)
		{
			id: "handoff_operator",
			type: "handoff",
			position: pos(500, 500),
			data: {
				type: "handoff",
				label: "Handoff to operator",
				config: {
					target: "team",
					id: "support",
					priority: "normal",
					needsHuman: true,
					note: "FAQ bot — contact requested a human operator.",
				},
			},
		},
		{
			id: "end_handoff",
			type: "end",
			position: pos(500, 640),
			data: { type: "end", label: "End", config: { reason: "completed" } },
		},
		{
			id: "end_done",
			type: "end",
			position: pos(-125, 960),
			data: { type: "end", label: "End", config: { reason: "completed" } },
		},
	],
	edges: [
		{ id: "e1", source: "trigger", target: "menu" },
		{ id: "e2", source: "menu", target: "wait_choice" },
		{ id: "e3", source: "wait_choice", target: "ans_orari", label: "orari" },
		{ id: "e4", source: "wait_choice", target: "ans_sedi", label: "sedi" },
		{
			id: "e5",
			source: "wait_choice",
			target: "ans_pagare",
			label: "pagare",
		},
		{ id: "e6", source: "wait_choice", target: "ans_cancel", label: "cancel" },
		{
			id: "e7",
			source: "wait_choice",
			target: "handoff_operator",
			label: "operatore",
		},
		{ id: "e8", source: "ans_orari", target: "follow_up" },
		{ id: "e9", source: "ans_sedi", target: "follow_up" },
		{ id: "e10", source: "ans_pagare", target: "follow_up" },
		{ id: "e11", source: "ans_cancel", target: "follow_up" },
		{ id: "e12", source: "follow_up", target: "wait_follow_up" },
		{
			id: "e13",
			source: "wait_follow_up",
			target: "handoff_operator",
			label: "operator",
		},
		{
			id: "e14",
			source: "wait_follow_up",
			target: "end_done",
			label: "done",
		},
		{ id: "e15", source: "handoff_operator", target: "end_handoff" },
	],
};

// ── Export ─────────────────────────────────────────────────────────────────

export const STARTER_JOURNEYS: readonly JourneyStarterTemplate[] = [
	{
		key: "lead_capture",
		name: "Lead capture",
		description:
			"Triggers on 'quote'/'preventivo'. Collects name, phone, email, records marketing consent, then hands off to the sales team.",
		category: "lead",
		graph: leadCaptureGraph,
	},
	{
		key: "post_stay_feedback",
		name: "Post-stay feedback",
		description:
			"Two days after the post_stay_feedback_request template is sent, asks for a 1–5 star rating. Detractors get tagged and escalated; promoters get a review link.",
		category: "feedback",
		graph: postStayFeedbackGraph,
	},
	{
		key: "winback",
		name: "Winback reply handler",
		description:
			"Handles replies to the winback_offstream_offer template: interested → handoff, maybe later → 30-day re-engage, opt-out → unsubscribe.",
		category: "retention",
		graph: winbackGraph,
	},
	{
		key: "faq_bot",
		name: "FAQ bot",
		description:
			"Triggers on help/info/aiuto. Shows a 5-item menu (Orari, Sedi, Come pagare, Cancellazioni, Parla con operatore), answers inline, and offers a handoff to a human.",
		category: "support",
		graph: faqBotGraph,
	},
];

export const getStarterTemplate = (
	key: string,
): JourneyStarterTemplate | undefined =>
	STARTER_JOURNEYS.find((t) => t.key === key);
