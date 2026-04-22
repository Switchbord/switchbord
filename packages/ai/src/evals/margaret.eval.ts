/**
 * BORD-328: Margaret v2 Ship 5 — tiny golden-prompt eval harness.
 *
 * These tests do NOT run the LLM. They assert that, for a curated set of
 * common operator prompts, the tools the model would plausibly reach for
 * are actually registered in `buildAssistantTools`. That's enough to catch
 * regressions like "we renamed a tool and broke the prompt template that
 * depended on it" — the cheapest eval signal we can get.
 *
 * A real prompt-level eval (run the model, assert tool call trajectory)
 * is deferred to a follow-up ship; it needs mocked database + a budget
 * for LLM calls in CI.
 */

import { describe, expect, it } from "vitest";
import { buildAssistantTools } from "../tools";

const WORKSPACE_ID = "00000000-0000-0000-0000-000000000000";

interface Golden {
	prompt: string;
	expectedTools: string[];
	note?: string;
}

/**
 * ~20 golden prompts across the main operator categories. When multiple
 * tools are plausible (e.g. lookup by name vs phone), list all of them —
 * the assertion only cares that at least one expected tool exists.
 *
 * NOTE: we intentionally don't assert which tool the model picks, only
 * that the catalogue it picks from has the right options available.
 */
const GOLDEN: Golden[] = [
	// --- CRM lookup ---
	{
		prompt: "find the contact with phone +39 123",
		expectedTools: ["findContactByEmailOrPhone", "searchContactsByName"],
	},
	{
		prompt: "find the contact with email alice@example.com",
		expectedTools: ["findContactByEmailOrPhone"],
	},
	{
		prompt: "search contacts named mario rossi",
		expectedTools: ["searchContactsByName", "getContactDetails"],
	},
	{
		prompt: "show me john's recent conversations",
		expectedTools: ["listContactConversations", "searchConversations"],
	},
	{
		prompt: "find the conversation with alice",
		expectedTools: ["searchConversations"],
	},

	// --- Template creation ---
	{
		prompt: "create a template for birthday wishes",
		expectedTools: ["createTemplate", "generateTemplate"],
	},
	{
		prompt: "draft a utility template for missing document reminders",
		expectedTools: ["generateTemplate", "createTemplate"],
	},

	// --- Journey creation ---
	{
		prompt: "draft a journey that welcomes new contacts with three messages",
		expectedTools: ["createJourney", "planAndExecute"],
	},

	// --- Campaign creation ---
	{
		prompt: "create a winback campaign for dormant customers",
		expectedTools: ["createCampaign", "planAndExecute"],
	},
	{
		prompt: "delete the campaign called summer sale",
		expectedTools: ["deleteCampaign"],
	},

	// --- Messaging ---
	{
		prompt: "send a message to john saying the booking is confirmed",
		expectedTools: ["sendMessage", "draftMessage"],
	},
	{
		prompt: "send this contact the brochure PDF",
		expectedTools: ["sendMediaMessage", "sendMessage"],
	},
	{
		prompt: "send a yes/no quick reply asking if they want to reschedule",
		expectedTools: ["sendInteractiveMessage", "sendMessage"],
	},
	{
		prompt: "draft a friendly reply in italian",
		expectedTools: ["draftMessage"],
	},

	// --- Tagging / contact edits ---
	{
		prompt: "tag vip status on contact X",
		expectedTools: ["tagContacts"],
	},
	{
		prompt: "update the email address for contact mario",
		expectedTools: ["updateContact", "upsertContact"],
	},
	{
		prompt: "create a contact for +39 333 111 2222 named Luca",
		expectedTools: ["upsertContact"],
	},

	// --- Notes ---
	{
		prompt: "leave a note on this contact saying they prefer morning calls",
		expectedTools: ["recordContactNote"],
	},

	// --- Knowledge base / memory ---
	{
		prompt: "what do we know about acme corp",
		expectedTools: ["knowledgeBaseSearch", "searchContactsByName"],
	},
	{
		prompt: "what's our cancellation policy",
		expectedTools: ["knowledgeBaseSearch"],
	},
	{
		prompt: "remember that our VIP cut-off is 5000 EUR",
		expectedTools: ["writeWorkspaceMemory"],
	},
	{
		prompt: "do you remember what we said about the florence branch",
		expectedTools: ["knowledgeBaseSearch"],
	},

	// --- Meta / docs ---
	{
		prompt: "what can you help me with",
		expectedTools: ["explainFeature", "openSetupGuide"],
	},
	{
		prompt: "how do journeys work",
		expectedTools: ["explainFeature"],
	},
	{
		prompt: "what am I looking at right now",
		expectedTools: ["getPageContextSummary"],
	},
	{
		prompt: "how is our usage this month",
		expectedTools: ["getUsageStats"],
	},
];

describe("Margaret golden prompts — tool availability", () => {
	it("all required tools are registered in the factory", async () => {
		const tools = await buildAssistantTools(WORKSPACE_ID);
		const available = new Set(Object.keys(tools));
		const missing: Array<{ prompt: string; missing: string[] }> = [];
		for (const g of GOLDEN) {
			// A prompt passes if AT LEAST ONE expected tool is registered.
			// Rationale: several categories have synonymous tools and we
			// don't want to pin the catalogue down to one exact shape.
			const present = g.expectedTools.filter((t) => available.has(t));
			if (present.length === 0) {
				missing.push({ prompt: g.prompt, missing: g.expectedTools });
			}
		}
		expect(missing).toEqual([]);
	});

	it("every prompt lists at least one tool name", () => {
		for (const g of GOLDEN) {
			expect(
				g.expectedTools.length,
				`Golden prompt "${g.prompt}" has no expected tools`,
			).toBeGreaterThan(0);
		}
	});

	it("golden set size is in the target range (15-40)", () => {
		// Lower bound catches accidental deletions; upper bound keeps this
		// file a spot-check rather than a full coverage matrix.
		expect(GOLDEN.length).toBeGreaterThanOrEqual(15);
		expect(GOLDEN.length).toBeLessThanOrEqual(40);
	});
});

describe("Margaret tool catalogue — Ship 5 additions", () => {
	it("writeWorkspaceMemory is registered and approval-gated", async () => {
		const tools = (await buildAssistantTools(WORKSPACE_ID)) as Record<
			string,
			{ needsApproval?: boolean } | undefined
		>;
		const memory = tools.writeWorkspaceMemory;
		expect(memory, "writeWorkspaceMemory tool must be registered").toBeDefined();
		expect(memory?.needsApproval).toBe(true);
	});
});
