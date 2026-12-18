import { describe, expect, it } from "vitest";
import { mapCampaignRowToDomain } from "./campaigns";

describe("custom campaign provenance", () => {
	const row = {
		id: "c",
		name: "Existing",
		status: "draft" as const,
		audience: "Cohort",
		send_start_at: null,
		metadata: { audienceDefinition: { kind: "all" } },
	};
	it("preserves a read-only marker without sending private batch references to the browser", () => {
		const mapped = mapCampaignRowToDomain({
			...row,
			metadata: { ...row.metadata, batchKey: "private-reference" },
		});
		expect(mapped.isCustomBatch).toBe(true);
		expect(JSON.stringify(mapped)).not.toContain("private-reference");
		expect(mapped.metadata?.audienceDefinition?.kind).toBe("all");
		expect(
			mapCampaignRowToDomain({
				...row,
				metadata: { ...row.metadata, batchKey: null },
			}).isCustomBatch,
		).toBe(true);
		expect(mapCampaignRowToDomain(row).isCustomBatch).toBeFalsy();
	});
});
