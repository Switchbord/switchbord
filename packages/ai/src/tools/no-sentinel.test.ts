// BORD-327 Ship 4: regression guard against the old custom sentinel approval flow.
// We now use AI SDK v6 native `needsApproval: true` on each mutation tool;
// approval requests are emitted by the SDK, handled client-side via
// `addToolApprovalResponse`, and resumed server-side via
// `lastAssistantMessageIsCompleteWithApprovalResponses`. If a tool ever
// returns a `__APPROVAL_REQUIRED__` sentinel output again, that would mean
// the old withApprovalGate pattern crept back in.

import { describe, expect, it } from "vitest";
import { buildAssistantTools } from "./index";

describe("tool surface (Ship 4 guarantees)", () => {
	it("no tool output contains the old __APPROVAL_REQUIRED__ sentinel", async () => {
		const tools = await buildAssistantTools("00000000-0000-0000-0000-000000000000");
		for (const [name, t] of Object.entries(tools)) {
			const serialised = JSON.stringify(t ?? null);
			expect(
				serialised,
				`Tool ${name} serialises to a string containing __APPROVAL_REQUIRED__ — ` +
					`that sentinel belongs to the removed withApprovalGate HOF. ` +
					`Use needsApproval: true on the tool definition instead.`,
			).not.toContain("__APPROVAL_REQUIRED__");
		}
	});

	it("key mutation tools declare needsApproval: true", async () => {
		const tools = (await buildAssistantTools(
			"00000000-0000-0000-0000-000000000000",
		)) as Record<string, { needsApproval?: boolean } | undefined>;
		const mutationNames = [
			"updateContact",
			"tagContacts",
			"upsertContact",
			"recordContactNote",
			"sendMessage",
			"sendMediaMessage",
			"sendInteractiveMessage",
			"createTemplate",
			"createJourney",
			"createCampaign",
			"deleteCampaign",
			"planAndExecute",
		];
		for (const name of mutationNames) {
			const t = tools[name];
			if (!t) continue; // tool may not be present if workspace has no feature access
			expect(
				t.needsApproval,
				`Mutation tool ${name} is missing needsApproval: true. ` +
					`Every tool that mutates workspace state must be approval-gated via the SDK.`,
			).toBe(true);
		}
	});
});
