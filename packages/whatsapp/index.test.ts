import { describe, expect, it } from "vitest";
import {
	buildMetaSendPayload,
	parseMetaSendResponse,
	providerConstraints,
} from "./index";

describe("buildMetaSendPayload", () => {
	it("builds a text payload for freeform sends", () => {
		const payload = buildMetaSendPayload({
			to: "15551234567",
			body: "Hello from GB",
			sendMode: "freeform",
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234567",
			type: "text",
			text: {
				preview_url: true,
				body: "Hello from GB",
			},
		});
	});

	it("builds a template payload and normalizes the language code", () => {
		const payload = buildMetaSendPayload({
			to: "+15551234567",
			body: "",
			sendMode: "template",
			templateName: "flight_update_v1",
			templateLanguage: "en-US",
		});

		expect(payload).toEqual({
			messaging_product: "whatsapp",
			recipient_type: "individual",
			to: "+15551234567",
			type: "template",
			template: {
				name: "flight_update_v1",
				language: {
					code: "en_US",
				},
			},
		});
	});

	it("throws when a template send does not include a template name", () => {
		expect(() =>
			buildMetaSendPayload({
				to: "+15551234567",
				body: "",
				sendMode: "template",
			}),
		).toThrowError("template_name_required");
	});
});

describe("parseMetaSendResponse", () => {
	it("extracts the provider message id and status", () => {
		expect(
			parseMetaSendResponse({
				messaging_product: "whatsapp",
				contacts: [{ input: "+15551234567", wa_id: "15551234567" }],
				messages: [{ id: "wamid.HBgN", message_status: "accepted" }],
			}),
		).toEqual({
			contacts: [{ input: "+15551234567", wa_id: "15551234567" }],
			messages: [{ id: "wamid.HBgN", message_status: "accepted" }],
		});
	});

	it("returns null for malformed provider responses", () => {
		expect(parseMetaSendResponse({ ok: true })).toBeNull();
	});
});

describe("providerConstraints", () => {
	it("keeps the load-bearing api version and pair rate limit visible", () => {
		expect(providerConstraints.apiVersion).toBe("v23.0");
		expect(providerConstraints.pairRateLimitSeconds).toBe(6);
	});
});
