import { afterEach, describe, expect, it, vi } from "vitest";
import {
	createMetaFlow,
	deleteMetaFlow,
	deprecateMetaFlow,
	getMetaFlow,
	getMetaFlowPreview,
	listMetaFlows,
	MetaFlowApiError,
	publishMetaFlow,
	updateMetaFlow,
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

const ORIGINAL_META_VERSION = process.env.WHATSAPP_META_API_VERSION;

afterEach(() => {
	if (ORIGINAL_META_VERSION === undefined) {
		delete process.env.WHATSAPP_META_API_VERSION;
	} else {
		process.env.WHATSAPP_META_API_VERSION = ORIGINAL_META_VERSION;
	}
});

describe("Meta Flow API wrappers", () => {
	it("uses the canonical provider API version resolver", async () => {
		process.env.WHATSAPP_META_API_VERSION = "v26.0";
		const fetchFn = vi.fn().mockResolvedValueOnce(okResponse({ data: [] }));

		await listMetaFlows({ wabaId: "waba-1", token: "TOKEN", fetchFn });

		expect(fetchFn.mock.calls[0]?.[0]).toContain(
			"https://graph.facebook.com/v26.0/waba-1/flows",
		);
	});

	it("creates a Meta Flow under a WABA", async () => {
		const fetchFn = vi.fn().mockResolvedValueOnce(okResponse({ id: "flow-1" }));

		await expect(
			createMetaFlow({
				wabaId: "waba-1",
				token: "TOKEN",
				name: "Futura Quote Interest",
				categories: ["OTHER"],
				publish: false,
				endpointUri: "https://app.switchbord.ai/api/meta/flows",
				cloneFlowId: "flow-template",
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
					endpoint_uri: "https://app.switchbord.ai/api/meta/flows",
					clone_flow_id: "flow-template",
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

	it("updates Flow metadata and endpoint linkage", async () => {
		const fetchFn = vi
			.fn()
			.mockResolvedValueOnce(okResponse({ success: true }));

		await updateMetaFlow({
			flowId: "flow-1",
			token: "TOKEN",
			name: "Updated Flow",
			categories: ["LEAD_GENERATION"],
			endpointUri: "https://app.switchbord.ai/api/meta/flows",
			applicationId: "app-1",
			fetchFn,
		});

		expect(fetchFn).toHaveBeenCalledWith(
			"https://graph.facebook.com/v25.0/flow-1",
			expect.objectContaining({
				method: "POST",
				headers: expect.objectContaining({ Authorization: "Bearer TOKEN" }),
				body: JSON.stringify({
					name: "Updated Flow",
					categories: ["LEAD_GENERATION"],
					endpoint_uri: "https://app.switchbord.ai/api/meta/flows",
					application_id: "app-1",
				}),
			}),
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

	it("publishes, previews, deprecates, and deletes Flows", async () => {
		const fetchFn = vi
			.fn()
			.mockResolvedValueOnce(okResponse({ success: true }))
			.mockResolvedValueOnce(
				okResponse({ preview: { preview_url: "https://wa.me/flow" } }),
			)
			.mockResolvedValueOnce(okResponse({ success: true }))
			.mockResolvedValueOnce(okResponse({ success: true }));

		await publishMetaFlow({ flowId: "flow-1", token: "TOKEN", fetchFn });
		await getMetaFlowPreview({ flowId: "flow-1", token: "TOKEN", fetchFn });
		await deprecateMetaFlow({ flowId: "flow-1", token: "TOKEN", fetchFn });
		await deleteMetaFlow({ flowId: "flow-1", token: "TOKEN", fetchFn });

		expect(fetchFn).toHaveBeenNthCalledWith(
			1,
			"https://graph.facebook.com/v25.0/flow-1/publish",
			expect.objectContaining({ method: "POST" }),
		);
		expect(fetchFn).toHaveBeenNthCalledWith(
			2,
			expect.stringContaining(
				"https://graph.facebook.com/v25.0/flow-1?fields=preview.invalidate%28false%29",
			),
			expect.objectContaining({ method: "GET" }),
		);
		expect(fetchFn).toHaveBeenNthCalledWith(
			3,
			"https://graph.facebook.com/v25.0/flow-1/deprecate",
			expect.objectContaining({ method: "POST" }),
		);
		expect(fetchFn).toHaveBeenNthCalledWith(
			4,
			"https://graph.facebook.com/v25.0/flow-1",
			expect.objectContaining({ method: "DELETE" }),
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
