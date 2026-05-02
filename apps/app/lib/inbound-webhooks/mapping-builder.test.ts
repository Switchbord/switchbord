import type { Template } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	buildInboundWebhookMapping,
	buildWebhookMappingPreview,
	createLiteralSource,
	createPathSource,
	extractWebhookTemplateRequirements,
	parseWebhookSamplePayload,
} from "./mapping-builder";

const receiptLinkTemplate = {
	id: "tpl_link",
	name: "payment_receipt_link",
	category: "utility",
	locale: "en_US",
	status: "approved",
	variables: [],
	preview: "Receipt {{1}} for {{2}}",
	lastSyncedAt: "2026-05-02T00:00:00.000Z",
	components: [
		{ type: "BODY", text: "Receipt {{1}} for {{2}}" },
		{
			type: "BUTTONS",
			buttons: [
				{
					type: "URL",
					text: "Open receipt",
					url: "https://example.com/r/{{1}}",
				},
			],
		},
	],
} satisfies Template;

const documentReceiptTemplate = {
	...receiptLinkTemplate,
	id: "tpl_doc",
	name: "payment_receipt_document",
	components: [
		{ type: "HEADER", format: "DOCUMENT" },
		{ type: "BODY", text: "Receipt {{1}} is attached" },
	],
} satisfies Template;

describe("inbound webhook mapping builder", () => {
	it("extracts body, URL button, and DOCUMENT header requirements", () => {
		expect(extractWebhookTemplateRequirements(receiptLinkTemplate)).toEqual([
			expect.objectContaining({
				key: "body.1",
				kind: "body",
				target: "parameters.body.1",
			}),
			expect.objectContaining({
				key: "body.2",
				kind: "body",
				target: "parameters.body.2",
			}),
			expect.objectContaining({
				key: "button.0.url.1",
				kind: "button_url",
				target: "parameters.buttons.url.0.text",
				buttonIndex: 0,
			}),
		]);

		expect(extractWebhookTemplateRequirements(documentReceiptTemplate)).toEqual(
			[
				expect.objectContaining({
					key: "header.document.link",
					kind: "header_document",
					target: "parameters.header.document.link",
					required: true,
				}),
				expect.objectContaining({
					key: "header.document.filename",
					kind: "header_document",
					target: "parameters.header.document.filename",
					required: false,
				}),
				expect.objectContaining({ key: "body.1" }),
			],
		);
	});

	it("builds a mapping without requiring tenants to edit raw JSON", () => {
		const requirements =
			extractWebhookTemplateRequirements(receiptLinkTemplate);
		const mapping = buildInboundWebhookMapping({
			recipient: createPathSource("customer.phone"),
			templateName: createLiteralSource("payment_receipt_link"),
			templateLocale: createLiteralSource("en_US"),
			externalId: createPathSource("receipt.id"),
			requirements,
			requirementSources: {
				"body.1": createPathSource("receipt.number"),
				"body.2": createPathSource("receipt.amount"),
				"button.0.url.1": createPathSource("receipt.id"),
			},
		});

		expect(mapping).toMatchObject({
			to: "path:customer.phone",
			templateName: "literal:payment_receipt_link",
			templateLocale: "literal:en_US",
			externalId: "path:receipt.id",
			"parameters.body.1": "path:receipt.number",
			"parameters.body.2": "path:receipt.amount",
			"parameters.buttons.url.0.text": "path:receipt.id",
			"parameters.buttons.url.0.index": "json:0",
		});
	});

	it("validates required values and returns a transactional dry-run preview", () => {
		const requirements = extractWebhookTemplateRequirements(
			documentReceiptTemplate,
		);
		const mapping = buildInboundWebhookMapping({
			recipient: createPathSource("customer.phone"),
			templateName: createLiteralSource("payment_receipt_document"),
			templateLocale: createLiteralSource("en_US"),
			externalId: createPathSource("receipt.id"),
			requirements,
			requirementSources: {
				"header.document.link": createPathSource("receipt.pdf"),
				"header.document.filename": createLiteralSource("receipt.pdf"),
				"body.1": createPathSource("receipt.number"),
			},
		});

		const preview = buildWebhookMappingPreview({
			mapping,
			templateName: "payment_receipt_document",
			templateLocale: "en_US",
			allowedTemplateNames: ["payment_receipt_document"],
			requirements,
			samplePayload: {
				customer: { phone: "+15551234567" },
				receipt: {
					id: "rcpt_1",
					number: "R-1001",
					pdf: "https://example.com/R-1001.pdf",
				},
			},
		});

		expect(preview.ok).toBe(true);
		expect(preview.issues).toEqual([]);
		expect(preview.preview).toMatchObject({
			actionType: "transactional_template_send",
			templateName: "payment_receipt_document",
			templateLocale: "en_US",
			recipient: { phoneE164: "+15551234567", externalId: "rcpt_1" },
			variables: {
				body: { "1": "R-1001" },
				header: {
					document: {
						link: "https://example.com/R-1001.pdf",
						filename: "receipt.pdf",
					},
				},
			},
			dryRun: true,
		});
	});

	it("blocks live readiness when a required mapping is missing or a document URL is not HTTPS", () => {
		const requirements = extractWebhookTemplateRequirements(
			documentReceiptTemplate,
		);
		const preview = buildWebhookMappingPreview({
			mapping: {
				to: "path:customer.phone",
				templateName: "literal:payment_receipt_document",
				"parameters.header.document.link": "path:receipt.pdf",
			},
			allowedTemplateNames: ["payment_receipt_link"],
			requirements,
			samplePayload: {
				customer: { phone: "+15551234567" },
				receipt: { pdf: "http://example.com/R-1001.pdf" },
			},
		});

		expect(preview.ok).toBe(false);
		expect(preview.issues.map((issue) => issue.code)).toEqual([
			"template_not_allowed",
			"invalid_document_link",
			"missing_required_mapping",
			"invalid_document_link",
		]);
	});

	it("supports named body variables in approved Utility templates", () => {
		const requirements = extractWebhookTemplateRequirements({
			...receiptLinkTemplate,
			components: [
				{
					type: "BODY",
					text: "Hi {{customer_name}}, receipt {{receipt_number}} is ready.",
				},
			],
		});

		expect(requirements).toEqual([
			expect.objectContaining({
				key: "body.customer_name",
				target: "parameters.body.customer_name",
			}),
			expect.objectContaining({
				key: "body.receipt_number",
				target: "parameters.body.receipt_number",
			}),
		]);
	});

	it("blocks unsafe mapping targets before previewing", () => {
		const preview = buildWebhookMappingPreview({
			mapping: {
				to: "path:customer.phone",
				templateName: "literal:payment_receipt_link",
				"__proto__.polluted": "literal:yes",
			},
			samplePayload: { customer: { phone: "+155****4567" } },
		});

		expect(preview.ok).toBe(false);
		expect(preview.issues).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ code: "invalid_mapping_target" }),
			]),
		);
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});

	it("reports invalid sample JSON before previewing", () => {
		expect(parseWebhookSamplePayload("{")).toEqual({
			ok: false,
			message: "Sample payload must be valid JSON.",
		});
	});
});
