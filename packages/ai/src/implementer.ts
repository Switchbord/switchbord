/**
 * BORD-229: Implementer planner — natural language → structured plan.
 *
 * `parseImplementerRequest` uses pattern matching and simple NLP to
 * identify what the user wants to create and extract relevant
 * parameters from their message.
 */
import type {
	ImplementerAction,
	ImplementerActionType,
	ImplementerPlan,
} from "@repo/domain";

// ---------------------------------------------------------------------------
// Pattern matching helpers
// ---------------------------------------------------------------------------

/** Regex patterns that map to implementer action types. */
const ACTION_PATTERNS: {
	type: ImplementerActionType;
	pattern: RegExp;
	label: string;
}[] = [
	{
		type: "create_template",
		pattern:
			/\b(create|make|build|draft|write|set up|add)\s+(a\s+)?(template|whatsapp\s+template|message\s+template)\b/i,
		label: "template",
	},
	{
		type: "create_campaign",
		pattern:
			/\b(create|make|build|draft|set up|add|send|launch)\s+(a\s+)?(campaign|blast|bulk\s+message|broadcast)\b/i,
		label: "campaign",
	},
	{
		type: "create_journey",
		pattern:
			/\b(create|make|build|draft|set up|add|design)\s+(a\s+)?(journey|automation\s+sequence|workflow|sequence|drip)\b/i,
		label: "journey",
	},
];

/** Extract what the template/campaign/journey is about. */
function extractTopic(message: string): string {
	// Try to capture "for X" or "about X" patterns
	const forMatch = message.match(/\b(?:for|about|on|regarding)\s+(.+?)(?:\.|,|$)/i);
	if (forMatch) return forMatch[1].trim();

	// Try to capture "called X" or "named X" patterns
	const namedMatch = message.match(/\b(?:called|named)\s+["']?(.+?)["']?(?:\.|,|$)/i);
	if (namedMatch) return namedMatch[1].trim();

	return "";
}

/** Extract audience description from a message. */
function extractAudience(message: string): string {
	const audienceMatch = message.match(
		/\b(?:to|for|targeting|audience)\s+(?:all\s+)?(.+?)(?:\.|,|with|using|and\s+(?:a\s+)?template|$)/i,
	);
	if (audienceMatch) return audienceMatch[1].trim();
	return "all contacts";
}

/** Extract journey step hints from a message. */
function extractJourneySteps(message: string): { type: string; description: string }[] {
	const steps: { type: string; description: string }[] = [];

	// Look for step indicators like "first", "then", "after that", "next", "finally"
	const stepPattern = /\b(?:first|then|after\s+that|next|after\s+\d+\s+(?:min|hour|day|minute|second)s?|finally|lastly)\s*[,:\-]?\s*(.+?)(?=\b(?:then|after|next|finally|lastly)\b|\.|$)/gi;
	let match: RegExpExecArray | null;

	while ((match = stepPattern.exec(message)) !== null) {
		const desc = match[1].trim();
		if (desc) {
			// Determine step type heuristically
			let type = "message";
			if (/\b(?:wait|delay|pause|hold)\b/i.test(desc)) {
				type = "delay";
			} else if (/\b(?:if|check|condition|when)\b/i.test(desc)) {
				type = "condition";
			} else if (/\b(?:tag|add|remove|update|assign)\b/i.test(desc)) {
				type = "action";
			}
			steps.push({ type, description: desc });
		}
	}

	// If no step indicators found, create a single message step
	if (steps.length === 0) {
		const topic = extractTopic(message);
		steps.push({
			type: "message",
			description: topic ? `Send message about ${topic}` : "Send initial message",
		});
	}

	return steps;
}

/** Extract a name for the artifact from the message. */
function extractName(message: string, artifactType: string): string {
	// Try quoted name first
	const quotedMatch = message.match(/["']([^"']+)["']/);
	if (quotedMatch) return quotedMatch[1];

	// Try "called X" or "named X"
	const namedMatch = message.match(/\b(?:called|named)\s+([^\s,.]+(?:\s+[^\s,.]+){0,3})/i);
	if (namedMatch) return namedMatch[1].trim();

	// Fallback: generate from topic
	const topic = extractTopic(message);
	if (topic) {
		return `${artifactType}_${topic.toLowerCase().replace(/\s+/g, "_").slice(0, 40)}`;
	}

	return `${artifactType}_${Date.now()}`;
}

// ---------------------------------------------------------------------------
// Main parser
// ---------------------------------------------------------------------------

/**
 * Parse a natural language request and produce a structured implementer plan.
 *
 * Supports creating templates, campaigns, and journeys — either individually
 * or multiple in a single request (e.g. "create a template and a campaign").
 */
export function parseImplementerRequest(userMessage: string): ImplementerPlan {
	const actions: ImplementerAction[] = [];
	const seenTypes = new Set<ImplementerActionType>();

	// Split message on "and" / "also" to detect multi-action requests
	const segments = userMessage.split(/\b(?:and\s+(?:also\s+)?|also\s+)\b/i);
	const fullMessage = userMessage;

	for (const segment of segments) {
		for (const { type, pattern, label } of ACTION_PATTERNS) {
			if (pattern.test(segment)) {
				// Avoid duplicating the same action type
				if (seenTypes.has(type)) continue;
				seenTypes.add(type);

				const topic = extractTopic(segment);
				const name = extractName(segment, label);

				switch (type) {
					case "create_template": {
						const bodyText =
							topic ||
							extractTopic(fullMessage) ||
							"Your message here";
						actions.push({
							type: "create_template",
							description: `Create a WhatsApp template for ${topic || name}`,
							params: {
								name: name.toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, ""),
								category: "MARKETING",
								bodyText: `Hi there! We wanted to share an update about ${bodyText}. If you have any questions, don't hesitate to reach out!`,
								topic: bodyText,
							},
						});
						break;
					}
					case "create_campaign": {
						const audience = extractAudience(segment);
						actions.push({
							type: "create_campaign",
							description: `Create a campaign targeting ${audience}`,
							params: {
								name,
								audienceDescription: audience,
								templateText: topic
									? `We wanted to share an update about ${topic}.`
									: undefined,
							},
						});
						break;
					}
					case "create_journey": {
						const steps = extractJourneySteps(segment);
						actions.push({
							type: "create_journey",
							description: `Build a journey with ${steps.length} step(s)`,
							params: {
								name,
								description: topic
									? `Automated journey for ${topic}`
									: `Automated journey`,
								steps: steps.map((s) => ({
									type: s.type,
									action: s.description,
									delay: s.type === "delay" ? "1h" : undefined,
								})),
							},
						});
						break;
					}
				}
			}
		}
	}

	// If no patterns matched but the message seems actionable, try a general parse
	if (actions.length === 0) {
		const lowerMessage = userMessage.toLowerCase();
		if (
			lowerMessage.includes("template") ||
			lowerMessage.includes("message")
		) {
			const topic = extractTopic(userMessage);
			actions.push({
				type: "create_template",
				description: `Create a template for ${topic || "general use"}`,
				params: {
					name: extractName(userMessage, "template")
						.toLowerCase()
						.replace(/\s+/g, "_")
						.replace(/[^a-z0-9_]/g, ""),
					category: "MARKETING",
					bodyText: topic
						? `Hi there! We wanted to share an update about ${topic}.`
						: "Your message here.",
					topic: topic || undefined,
				},
			});
		} else if (
			lowerMessage.includes("campaign") ||
			lowerMessage.includes("blast")
		) {
			actions.push({
				type: "create_campaign",
				description: "Create a campaign",
				params: {
					name: extractName(userMessage, "campaign"),
					audienceDescription: extractAudience(userMessage),
				},
			});
		} else if (
			lowerMessage.includes("journey") ||
			lowerMessage.includes("workflow")
		) {
			const steps = extractJourneySteps(userMessage);
			actions.push({
				type: "create_journey",
				description: `Build a journey with ${steps.length} step(s)`,
				params: {
					name: extractName(userMessage, "journey"),
					description: "Automated journey",
					steps: steps.map((s) => ({
						type: s.type,
						action: s.description,
						delay: s.type === "delay" ? "1h" : undefined,
					})),
				},
			});
		}
	}

	const summary =
		actions.length === 0
			? "No actionable implementer requests found. Try asking to create a template, campaign, or journey."
			: actions.length === 1
				? `Will ${actions[0].description.toLowerCase()}.`
				: `Will execute ${actions.length} actions: ${actions.map((a) => a.description).join("; ")}.`;

	return {
		actions,
		summary,
	};
}
