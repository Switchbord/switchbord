import { describe, expect, it } from "vitest";

import {
	type CampaignSafetyAuditSummary,
	computeRecipientSetHash,
	evaluateCampaignLaunchGuard,
} from "./campaign-safety-audits";

const baseAudit: CampaignSafetyAuditSummary = {
	id: "audit-1",
	workspaceId: "ws-1",
	batchKey: "estate5",
	campaignIds: ["c1"],
	mode: "audit_only",
	status: "completed",
	recipientSetHash: null,
	recipientCount: 0,
	hardBlockCount: 0,
	mediumReviewCount: 0,
	dncCount: 0,
	priorOutreachCount: 0,
	statusHitCount: 0,
	paxFuzzyCount: 0,
};

describe("computeRecipientSetHash", () => {
	it("is order-independent", () => {
		expect(computeRecipientSetHash(["b", "a", "c"])).toBe(
			computeRecipientSetHash(["c", "b", "a"]),
		);
	});

	it("changes when the set changes", () => {
		expect(computeRecipientSetHash(["a", "b"])).not.toBe(
			computeRecipientSetHash(["a", "b", "c"]),
		);
	});

	it("trims whitespace so formatting differences don't change the hash", () => {
		expect(computeRecipientSetHash([" a ", "b"])).toBe(
			computeRecipientSetHash(["a", "b"]),
		);
	});

	it("produces a sha256-prefixed hex digest", () => {
		expect(computeRecipientSetHash(["a"])).toMatch(/^sha256:[0-9a-f]{64}$/);
	});
});

describe("evaluateCampaignLaunchGuard", () => {
	it("blocks when no audit exists", () => {
		const result = evaluateCampaignLaunchGuard(null, ["r1"]);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.reason).toMatch(/no completed/);
	});

	it("blocks when the audit has hard blocks", () => {
		const recipients = ["r1", "r2"];
		const audit = {
			...baseAudit,
			hardBlockCount: 3,
			recipientSetHash: computeRecipientSetHash(recipients),
		};
		const result = evaluateCampaignLaunchGuard(audit, recipients);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.reason).toMatch(/3 hard-block/);
	});

	it("blocks when the recipient set changed since the audit", () => {
		const audit = {
			...baseAudit,
			recipientCount: 2,
			recipientSetHash: computeRecipientSetHash(["r1", "r2"]),
		};
		const result = evaluateCampaignLaunchGuard(audit, ["r1", "r2", "r3"]);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.reason).toMatch(/recipient set changed/);
	});

	it("blocks when the audit or live set is empty (no vacuous pass)", () => {
		const emptyAudit = {
			...baseAudit,
			recipientCount: 0,
			recipientSetHash: computeRecipientSetHash([]),
		};
		const result = evaluateCampaignLaunchGuard(emptyAudit, []);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.reason).toMatch(/empty/);
	});

	it("passes when zero hard blocks and the set matches", () => {
		const recipients = ["r2", "r1"];
		const audit = {
			...baseAudit,
			recipientCount: recipients.length,
			recipientSetHash: computeRecipientSetHash(recipients),
		};
		// Live set in a different order must still pass (hash is order-independent).
		const result = evaluateCampaignLaunchGuard(audit, ["r1", "r2"]);
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.auditId).toBe("audit-1");
	});

	it("passes with non-hard-block findings present (only hard_block gates)", () => {
		const recipients = ["r1"];
		const audit = {
			...baseAudit,
			recipientCount: recipients.length,
			mediumReviewCount: 5,
			dncCount: 2,
			paxFuzzyCount: 1,
			recipientSetHash: computeRecipientSetHash(recipients),
		};
		const result = evaluateCampaignLaunchGuard(audit, recipients);
		expect(result.ok).toBe(true);
	});
});
