import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import {
	queueOutboxJob,
	recordWebhookEvent,
	syncContact,
} from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import { toJson } from "@/lib/json";

const flatEventSchema = z.object({
	email: z.string().optional(),
	event_data: z.record(z.string(), z.unknown()).optional(),
	event_name: z.string().min(1),
	external_reference_id: z.string().optional(),
	phone: z.string().optional(),
	voucher_pool: z.string().optional(),
});

const nestedEventSchema = z.object({
	contact: z
		.object({
			email: z.string().optional(),
			external_reference_id: z.string().optional(),
			phone: z.string().optional(),
		})
		.optional(),
	contact_data: z
		.object({
			email: z.string().optional(),
			external_reference_id: z.string().optional(),
			phone: z.string().optional(),
		})
		.optional(),
	event_data: z.record(z.string(), z.unknown()).optional(),
	event_name: z.string().min(1),
	voucher_pool: z.string().optional(),
});

const emarsysEventSchema = z
	.union([flatEventSchema, nestedEventSchema])
	.transform((value) => {
		const flatContact =
			"email" in value || "external_reference_id" in value || "phone" in value
				? {
						email: value.email,
						external_reference_id: value.external_reference_id,
						phone: value.phone,
					}
				: undefined;
		const contact =
			"contact_data" in value
				? value.contact_data
				: "contact" in value
					? value.contact
					: flatContact;

		return {
			email: contact?.email,
			eventData: value.event_data ?? {},
			eventName: value.event_name,
			externalReferenceId: contact?.external_reference_id,
			phoneNumber: contact?.phone,
			voucherPool: value.voucher_pool,
		};
	})
	.refine(
		(value) => !/\s/.test(value.eventName),
		"event_name must not contain whitespace.",
	);

const digestSecret = (value: string) =>
	createHash("sha256").update(value).digest();

const validateEmarsysSecret = (request: Request) => {
	const configuredSecret = process.env.EMARSYS_WEBHOOK_SECRET;

	if (!configuredSecret) {
		return false;
	}

	const providedSecret = request.headers.get("x-emarsys-webhook-secret");
	if (!providedSecret) {
		return false;
	}

	return timingSafeEqual(
		digestSecret(providedSecret),
		digestSecret(configuredSecret),
	);
};

export const handleEmarsysWebhook = async (
	request: Request,
	workspaceId: string,
) => {
	const requestId = randomUUID();
	const signatureValid = validateEmarsysSecret(request);

	if (!signatureValid) {
		return NextResponse.json(
			{
				status: "error",
				message: "Unauthorized webhook request.",
				requestId,
			},
			{ status: 401 },
		);
	}

	const payload = emarsysEventSchema.safeParse(await request.json());

	if (!payload.success) {
		return NextResponse.json(
			{
				status: "error",
				message: "Invalid Emarsys event payload.",
				errors: payload.error.flatten(),
				requestId,
			},
			{ status: 400 },
		);
	}

	const contact =
		payload.data.phoneNumber || payload.data.externalReferenceId
			? await syncContact(
					{
						email: payload.data.email,
						externalReferenceId: payload.data.externalReferenceId,
						phoneNumber:
							payload.data.phoneNumber ??
							payload.data.externalReferenceId ??
							"unknown-contact",
						subscriberStatus: "subscribed",
					},
					workspaceId,
				)
			: null;
	const contactSummary = contact
		? {
				mode: contact.mode,
				contact: {
					id: contact.contact.id,
					email: contact.contact.email ?? null,
					externalReferenceId: contact.contact.externalReferenceId,
					name: contact.contact.name,
					phoneNumber: contact.contact.phoneNumber,
				},
			}
		: null;

	const webhookEvent = await recordWebhookEvent({
		source: "emarsys",
		topic: payload.data.eventName,
		signatureValid,
		payload: toJson({
			contact: contactSummary,
			event_data: payload.data.eventData,
			event_name: payload.data.eventName,
			voucher_pool: payload.data.voucherPool,
		}),
	});

	const outboxJob = await queueOutboxJob({
		jobType: "integration.emarsys.custom_event",
		dedupeKey: `emarsys:${payload.data.eventName}:${payload.data.externalReferenceId ?? payload.data.phoneNumber ?? webhookEvent.id}`,
		priority: 25,
		workspaceId,
		payload: toJson({
			contactId: contact?.contact.id,
			eventData: payload.data.eventData,
			eventName: payload.data.eventName,
			voucherPool: payload.data.voucherPool,
			webhookEventId: webhookEvent.id,
		}),
	});

	return NextResponse.json({
		status: "success",
		message: "Event received and processed successfully.",
		requestId,
		webhookEventId: webhookEvent.id,
		outboxJobId: outboxJob.id,
	});
};
