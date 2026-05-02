import type { TemplateComponent } from "@repo/whatsapp";
import { describe, expect, it } from "vitest";
import {
	compileTransactionalTemplateComponents,
	TransactionalTemplateSendError,
} from "./transactional-template-sends";

describe("compileTransactionalTemplateComponents", () => {
	it("compiles body variables and Option A URL button variables separately", () => {
		const components = compileTransactionalTemplateComponents({
			body: { "1": "Ada", "2": "INV-123" },
			buttons: {
				url: [{ index: 0, suffix: "pay/INV-123" }],
			},
		});

		expect(components).toEqual<TemplateComponent[]>([
			{
				type: "body",
				parameters: [
					{ type: "text", text: "Ada" },
					{ type: "text", text: "INV-123" },
				],
			},
			{
				type: "button",
				sub_type: "url",
				index: 0,
				parameters: [{ type: "text", text: "pay/INV-123" }],
			},
		]);
	});

	it("compiles Option B document headers and named body parameters", () => {
		const components = compileTransactionalTemplateComponents({
			header: {
				document: {
					link: "https://cdn.example.com/invoices/INV-123.pdf",
					filename: "INV-123.pdf",
				},
			},
			body: { customer_name: "Ada", receipt_number: "INV-123" },
		});

		expect(components).toEqual<TemplateComponent[]>([
			{
				type: "header",
				parameters: [
					{
						type: "document",
						document: {
							link: "https://cdn.example.com/invoices/INV-123.pdf",
							filename: "INV-123.pdf",
						},
					},
				],
			},
			{
				type: "body",
				parameters: [
					{ type: "text", parameter_name: "customer_name", text: "Ada" },
					{
						type: "text",
						parameter_name: "receipt_number",
						text: "INV-123",
					},
				],
			},
		]);
	});

	it("rejects missing URL button variables before enqueue", () => {
		expect(() =>
			compileTransactionalTemplateComponents({
				buttons: { url: [{ index: 0 }] },
			}),
		).toThrow(TransactionalTemplateSendError);
	});

	it("rejects non-HTTPS document links", () => {
		expect(() =>
			compileTransactionalTemplateComponents({
				header: {
					document: {
						link: "http://cdn.example.com/invoice.pdf",
						filename: "invoice.pdf",
					},
				},
			}),
		).toThrow("header.document.link must use HTTPS");
	});
});
