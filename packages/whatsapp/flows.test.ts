import { describe, expect, it, vi } from "vitest";
import {
	createMetaFlow,
	deprecateMetaFlow,
	getMetaFlow,
	listMetaFlows,
	MetaFlowApiError,
	publishMetaFlow,
	uploadMetaFlowJson,
} from "./flows";

const okResponse = (body: unknown): Response =>
	({
		ok: true,
		status: 200,
		json: async () => body,
	}) as Response;

const errorResponse = (body: unknown, status = 400): Response =>
	({
		ok: false,
		status,
		json: async () => body,
		text: async () => JSON.stringify(body),
	}) as Response;

describe("Meta Flow API wrappers", () => {
	it("creates a Meta Flow under a WABA", async () => {
		const fetchFn = vi.fn().mockResolvedValueOnce(okResponse({ id: "flow-1" }));

		await expect(
			createMetaFlow({
				wabaId: "waba-1",
				token: "TOKEN",
				name: "Futura Quote Interest",
				categories: ["OTHER"],
				publish: false,
				fetchFn,
			}),
		).resolves.toEqual({ id: "flow-1" });

		expect(fetchFn).toHaveBeenCalledWith(
			"https://graph.facebook.com/v25.0/waba-1/flows",
			expect.objectContaining({
				method: "POST",
				headers: expect.objectContaining({ Authorization: "Bearer TOKEN" }),
				body: JSON.stringify({
					name: "Futura Quote Interest",
					categories: ["OTHER"],
					publish: false,
				}),
			}),
		);
	});

	it("lists Meta Flows with selected fields", async () => {
		const fetchFn = vi.fn().mockResolvedValueOnce(okResponse({ data: [] }));

		await listMetaFlows({ wabaId: "waba-1", token: "TOKEN", fetchFn });

		expect(fetchFn).toHaveBeenCalledWith(
			expect.stringContaining("https://graph.facebook.com/v25.0/waba-1/flows"),
			expect.objectContaining({ method: "GET" }),
		);
		expect(fetchFn.mock.calls[0]?.[0]).toContain(
			"fields=id%2Cname%2Cstatus%2Ccategories%2Cvalidation_errors%2Cpreview_url",
		);
	});

	it("gets a Meta Flow by ID", async () => {
		const fetchFn = vi.fn().mockResolvedValueOnce(okResponse({ id: "flow-1" }));

		await getMetaFlow({ flowId: "flow-1", token: "TOKEN", fetchFn });

		expect(fetchFn).toHaveBeenCalledWith(
			expect.stringContaining("https://graph.facebook.com/v25.0/flow-1"),
			expect.objectContaining({ method: "GET" }),
		);
	});

	it("uploads Flow JSON as multipart form data", async () => {
		const fetchFn = vi
			.fn()
			.mockResolvedValueOnce(okResponse({ success: true }));
		const flowJson = { version: "5.0", screens: [] };

		await uploadMetaFlowJson({
			flowId: "flow-1",
			token: "TOKEN",
			flowJson,
			fetchFn,
		});

		expect(fetchFn).toHaveBeenCalledWith(
			"https://graph.facebook.com/v25.0/flow-1/assets",
			expect.objectContaining({
				method: "POST",
				headers: { Authorization: "Bearer TOKEN" },
				body: expect.any(FormData),
			}),
		);
	});

	it("publishes and deprecates a Flow", async () => {
		const fetchFn = vi
			.fn()
			.mockResolvedValueOnce(okResponse({ success: true }))
			.mockResolvedValueOnce(okResponse({ success: true }));

		await publishMetaFlow({ flowId: "flow-1", token: "TOKEN", fetchFn });
		await deprecateMetaFlow({ flowId: "flow-1", token: "TOKEN", fetchFn });

		expect(fetchFn).toHaveBeenNthCalledWith(
			1,
			"https://graph.facebook.com/v25.0/flow-1/publish",
			expect.objectContaining({ method: "POST" }),
		);
		expect(fetchFn).toHaveBeenNthCalledWith(
			2,
			"https://graph.facebook.com/v25.0/flow-1/deprecate",
			expect.objectContaining({ method: "POST" }),
		);
	});

	it("normalizes Meta API errors", async () => {
		const fetchFn = vi.fn().mockResolvedValueOnce(
			errorResponse({
				error: {
					message: "Invalid parameter",
					code: 100,
					error_subcode: 33,
					fbtrace_id: "trace-1",
				},
			}),
		);

		try {
			await getMetaFlow({ flowId: "flow-1", token: "TOKEN", fetchFn });
			expect.fail("Expected getMetaFlow to throw");
		} catch (error) {
			expect(error).toBeInstanceOf(MetaFlowApiError);
			expect(error).toMatchObject({
				name: "MetaFlowApiError",
				code: 100,
				subcode: 33,
				fbtraceId: "trace-1",
			});
		}
	});
});
