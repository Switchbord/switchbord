import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
	createAdminClientMock: vi.fn(),
	resolveWorkspaceSecretMock: vi.fn(),
	requireTemplateManagementAccessMock: vi.fn(),
	rowToBuilderTemplateMock: vi.fn(),
}));

vi.mock("@repo/database", () => ({
	createAdminClient: hoisted.createAdminClientMock,
	resolveWorkspaceSecret: hoisted.resolveWorkspaceSecretMock,
}));

vi.mock("@/components/template-builder/template-mapper", () => ({
	categoryWaToDb: (category: string) => category.toLowerCase(),
	rowToBuilderTemplate: hoisted.rowToBuilderTemplateMock,
}));

vi.mock("@/lib/settings-auth", () => ({
	requireTemplateManagementAccess: hoisted.requireTemplateManagementAccessMock,
}));

import { componentsForMeta, POST } from "./route";

const makeSupabase = (templateRow: Record<string, unknown>) => {
	const calls: Array<{ table: string; patch?: Record<string, unknown> }> = [];
	const builder = (table: string, patch?: Record<string, unknown>) => {
		const api = {
			select: vi.fn(() => api),
			eq: vi.fn(() => api),
			limit: vi.fn(() => api),
			update: vi.fn((nextPatch: Record<string, unknown>) => {
				calls.push({ table, patch: nextPatch });
				return builder(table, nextPatch);
			}),
			maybeSingle: vi.fn(async () => {
				if (table === "templates") return { data: templateRow, error: null };
				if (table === "channels")
					return { data: { waba_id: "waba-1" }, error: null };
				return { data: null, error: null };
			}),
			single: vi.fn(async () => ({
				data: { ...templateRow, ...(patch ?? {}) },
				error: null,
			})),
		};
		return api;
	};

	return {
		calls,
		from: vi.fn((table: string) => builder(table)),
	};
};

const validBuilder = {
	id: "template-1",
	name: "futura_v10_inspiration_photos_b",
	language: "it",
	category: "MARKETING" as const,
	parameterFormat: "POSITIONAL" as const,
	status: "PENDING" as const,
	components: [
		{
			type: "BODY" as const,
			text: "Ciao {{1}}, vuoi ricevere qualche idea di viaggio?",
			example: { body_text: [["Maria"]] },
		},
	],
	createdAt: "2026-04-30T00:00:00.000Z",
	updatedAt: "2026-04-30T00:00:00.000Z",
};

beforeEach(() => {
	vi.clearAllMocks();
	hoisted.requireTemplateManagementAccessMock.mockResolvedValue({
		workspaceId: "ws-1",
	});
	hoisted.resolveWorkspaceSecretMock.mockResolvedValue("token-1");
	hoisted.rowToBuilderTemplateMock.mockReturnValue(validBuilder);
	vi.stubGlobal(
		"fetch",
		vi.fn(async () =>
			Response.json({ id: "meta-template-1", status: "PENDING" }),
		),
	);
});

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

describe("template submit route", () => {
	it("returns a field-specific validation message when the saved draft has an empty media header handle", async () => {
		const supabase = makeSupabase({
			id: "template-1",
			workspace_id: "ws-1",
			channel_id: "channel-1",
		});
		hoisted.createAdminClientMock.mockReturnValue(supabase);
		hoisted.rowToBuilderTemplateMock.mockReturnValue({
			...validBuilder,
			components: [
				{
					type: "HEADER",
					format: "IMAGE",
					example: {
						header_url: ["https://cdn.example.com/Futura1.jpeg"],
						header_handle: [""],
					},
				},
				...validBuilder.components,
			],
		});

		const response = await POST(new Request("http://test.local"), {
			params: Promise.resolve({ id: "template-1" }),
		});
		const body = await response.json();

		expect(response.status).toBe(400);
		expect(body).toMatchObject({
			error: "validation_failed",
			message:
				"Header media sample is missing its Meta upload handle. Upload the sample media to Meta before submitting.",
		});
		expect(body.issues[0].path).toEqual([
			"components",
			0,
			"example",
			"header_handle",
			0,
		]);
		expect(globalThis.fetch).not.toHaveBeenCalled();
	});
});
