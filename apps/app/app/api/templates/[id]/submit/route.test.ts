import { describe, expect, it, vi } from "vitest";

vi.mock("@repo/database", () => ({
	createAdminClient: vi.fn(),
	resolveWorkspaceSecret: vi.fn(),
}));

vi.mock("@/components/template-builder/template-mapper", () => ({
	categoryWaToDb: (category: string) => category.toLowerCase(),
	rowToBuilderTemplate: vi.fn(),
}));

vi.mock("@/lib/settings-auth", () => ({
	requireSettingsAccess: vi.fn(),
}));

import { componentsForMeta } from "./route";

describe("template submit componentsForMeta", () => {
	it("strips local image sample URLs before submitting Meta template components", () => {
		expect(
			componentsForMeta([
				{
					type: "HEADER",
					format: "IMAGE",
					example: {
						header_handle: ["approval-handle"],
						header_url: ["https://cdn.example.com/Futura1.jpeg"],
					},
				},
			]),
		).toEqual([
			{
				type: "HEADER",
				format: "IMAGE",
				example: { header_handle: ["approval-handle"] },
			},
		]);
	});
});
