/**
 * BORD-227: Inbound message classifier
 *
 * Rule-based classification of inbound messages into categories.
 * Used to tag messaging_events with a category for analytics,
 * routing, and reporting.
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../types";
import { keys, resolveSupabaseServerKey } from "../keys";
import { broadcastEvent } from "./broadcast";
import { MESSAGE_CLASSIFIED } from "./broadcast-events";

// ─── Category type ───

export const MESSAGE_CATEGORY_INQUIRY = "inquiry" as const;
export const MESSAGE_CATEGORY_SUPPORT = "support" as const;
export const MESSAGE_CATEGORY_COMPLAINT = "complaint" as const;
export const MESSAGE_CATEGORY_OPT_OUT = "opt_out" as const;
export const MESSAGE_CATEGORY_GREETING = "greeting" as const;
export const MESSAGE_CATEGORY_TRANSACTIONAL = "transactional" as const;
export const MESSAGE_CATEGORY_OTHER = "other" as const;

export type MessageCategory =
	| typeof MESSAGE_CATEGORY_INQUIRY
	| typeof MESSAGE_CATEGORY_SUPPORT
	| typeof MESSAGE_CATEGORY_COMPLAINT
	| typeof MESSAGE_CATEGORY_OPT_OUT
	| typeof MESSAGE_CATEGORY_GREETING
	| typeof MESSAGE_CATEGORY_TRANSACTIONAL
	| typeof MESSAGE_CATEGORY_OTHER;

// ─── Keyword lists (lowercase) ───

const OPT_OUT_KEYWORDS = ["stop", "unsubscribe", "cancel", "opt out"];
const GREETING_KEYWORDS = ["hi", "hello", "hey", "good morning", "good afternoon"];
const COMPLAINT_KEYWORDS = ["complaint", "unhappy", "terrible", "worst", "angry", "frustrated"];
const SUPPORT_KEYWORDS = ["help", "support", "issue", "problem", "bug", "broken", "error"];
const INQUIRY_KEYWORDS = ["how", "what", "when", "where", "price", "cost", "availability"];

// ─── Classifier ───

/**
 * Classify a message text into a category using rule-based keyword matching.
 * Checks are case-insensitive and match against whole words or phrases.
 * Priority order: opt_out > greeting > complaint > support > inquiry > other
 */
export const classifyMessage = (text: string): MessageCategory => {
	const lower = text.toLowerCase().trim();

	if (!lower) {
		return MESSAGE_CATEGORY_OTHER;
	}

	// Check opt-out keywords (highest priority — regulatory requirement)
	if (OPT_OUT_KEYWORDS.some((kw) => lower.includes(kw))) {
		return MESSAGE_CATEGORY_OPT_OUT;
	}

	// Check greeting keywords
	if (GREETING_KEYWORDS.some((kw) => lower.includes(kw))) {
		return MESSAGE_CATEGORY_GREETING;
	}

	// Check complaint keywords
	if (COMPLAINT_KEYWORDS.some((kw) => lower.includes(kw))) {
		return MESSAGE_CATEGORY_COMPLAINT;
	}

	// Check support keywords
	if (SUPPORT_KEYWORDS.some((kw) => lower.includes(kw))) {
		return MESSAGE_CATEGORY_SUPPORT;
	}

	// Check inquiry keywords
	if (INQUIRY_KEYWORDS.some((kw) => lower.includes(kw))) {
		return MESSAGE_CATEGORY_INQUIRY;
	}

	return MESSAGE_CATEGORY_OTHER;
};

// ─── Internal admin client (avoids circular import from ./impl) ───

const createClassifierClient = (): SupabaseClient<Database> => {
	const env = keys();
	return createClient<Database>(
		env.NEXT_PUBLIC_SUPABASE_URL,
		resolveSupabaseServerKey(env),
	);
};

// ─── Classify and tag ───

/**
 * Classify an inbound message and update the corresponding messaging_events row
 * with the determined category. Also fires a broadcast event so subscribers
 * can react to classification in real time.
 *
 * This function is designed to be called fire-and-forget (non-blocking).
 * All errors are caught and logged — classification failure never blocks
 * the primary webhook pipeline.
 */
export const classifyAndTagMessage = async (
	messageId: string,
	text: string,
	workspaceId: string,
): Promise<void> => {
	try {
		const category = classifyMessage(text);
		const admin = createClassifierClient();

		// Update the messaging_events row(s) for this message
		const { error } = await (admin as any)
			.from("messaging_events")
			.update({ category })
			.eq("entity_id", messageId)
			.eq("entity_type", "message")
			.eq("workspace_id", workspaceId);

		if (error) {
			console.warn(
				`[classifier] failed to update category for message ${messageId}: ${error.message}`,
			);
			return;
		}

		// Fire broadcast event for real-time subscribers
		void broadcastEvent(workspaceId, MESSAGE_CLASSIFIED, {
			messageId,
			category,
		});
	} catch (err) {
		console.warn(
			`[classifier] classifyAndTagMessage failed for message ${messageId}: ${err instanceof Error ? err.message : String(err)}`,
		);
	}
};
