import { describe, expect, it, vi } from "vitest";
import {
	isPlaceholderMetaId,
	validatePhoneNumberId,
	validateWabaId,
} from "./validate-meta-ids";

describe("isPlaceholderMetaId", () => {
	it("rejects empty, placeholder, and non-numeric values", () => {
		expect(isPlaceholderMetaId("")).toBe(true);
		expect(isPlaceholderMetaId("   ")).toBe(true);
		expect(isPlaceholderMetaId("12345")).toBe(true);
		expect(isPlaceholderMetaId("default-phone")).toBe(true);
		expect(isPlaceholderMetaId("{workspaceId}-phone")).toBe(true);
		expect(isPlaceholderMetaId("not-a-number")).toBe(true);
		expect(isPlaceholderMetaId(null)).toBe(true);
		expect(isPlaceholderMetaId(undefined)).toBe(true);
	});

	it("accepts real-looking Meta IDs", () => {
		expect(isPlaceholderMetaId("1035860172949802")).toBe(false);
		expect(isPlaceholderMetaId("987654321098765")).toBe(false);
	});
});

const fakeFetch = (init: {
	status?: number;
	body: Record<string, unknown>;
	reject?: Error;
}) => {
	const impl = vi.fn<typeof fetch>(async () => {
		if (init.reject) throw init.reject;
		return new Response(JSON.stringify(init.body), {
			status: init.status ?? 200,
			headers: { "Content-Type": "application/json" },
		});
	});
	return impl as unknown as typeof fetch;
};

describe("validatePhoneNumberId", () => {
	it("rejects placeholder IDs without calling Meta", async () => {
		const fetchImpl = fakeFetch({ body: {} });
		const result = await validatePhoneNumberId("12345", {
			accessToken: "tok",
			fetchImpl,
		});
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toBe("placeholder_or_invalid_id");
		expect(
			(fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls.length,
		).toBe(0);
	});

	it("rejects missing access token", async () => {
		const result = await validatePhoneNumberId("1035860172949802", {
			accessToken: "",
		});
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toBe("missing_access_token");
	});

	it("returns ok with name/phone on a 200 response", async () => {
		const fetchImpl = fakeFetch({
			body: {
				id: "1035860172949802",
				display_phone_number: "+1 555 123 4567",
				verified_name: "Acme Corp",
			},
		});
		const result = await validatePhoneNumberId("1035860172949802", {
			accessToken: "tok",
			fetchImpl,
		});
		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.phoneNumber).toBe("+1 555 123 4567");
			expect(result.verifiedName).toBe("Acme Corp");
		}
	});

	it("returns error code on Meta Graph error", async () => {
		const fetchImpl = fakeFetch({
			status: 400,
			body: { error: { code: 100, message: "Unknown path components" } },
		});
		const result = await validatePhoneNumberId("1035860172949802", {
			accessToken: "tok",
			fetchImpl,
		});
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.errorCode).toBe("meta_graph_100");
			expect(result.error).toBe("Unknown path components");
		}
	});

	it("returns error on network failure", async () => {
		const fetchImpl = fakeFetch({
			body: {},
			reject: new Error("connection reset"),
		});
		const result = await validatePhoneNumberId("1035860172949802", {
			accessToken: "tok",
			fetchImpl,
		});
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toBe("connection reset");
	});
});

describe("validateWabaId", () => {
	it("returns ok with name on a 200 response", async () => {
		const fetchImpl = fakeFetch({
			body: { id: "987654321098765", name: "Acme WABA", currency: "USD" },
		});
		const result = await validateWabaId("987654321098765", {
			accessToken: "tok",
			fetchImpl,
		});
		expect(result.ok).toBe(true);
		if (result.ok) expect(result.displayName).toBe("Acme WABA");
	});

	it("rejects placeholder WABA IDs", async () => {
		const result = await validateWabaId("waba-default", { accessToken: "tok" });
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.error).toBe("placeholder_or_invalid_id");
	});

	it("returns meta_graph_190 on auth failure", async () => {
		const fetchImpl = fakeFetch({
			status: 401,
			body: { error: { code: 190, message: "Invalid OAuth access token" } },
		});
		const result = await validateWabaId("987654321098765", {
			accessToken: "tok",
			fetchImpl,
		});
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.errorCode).toBe("meta_graph_190");
	});
});
