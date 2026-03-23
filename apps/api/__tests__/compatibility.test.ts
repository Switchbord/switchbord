import { expect, test } from "vitest";
import { POST as postEmarsysEvent } from "../app/api/v0/webhooks/incoming/emarsys/custom_external_event/route";
import { PUT as putLegacyContact } from "../app/api/v1beta/contact/route";
import { POST as postLegacyJourneyTrigger } from "../app/webhooks/v0/rest-trigger/organization/[organizationId]/flow/[flowId]/trigger/route";

test("legacy contact endpoint preserves the charles-style contract", async () => {
	const response = await putLegacyContact(
		new Request("http://localhost/api/v1beta/contact", {
			body: JSON.stringify({
				external_reference_id: "contact-42",
				phone_number: "+15551230111",
				person_properties: {
					name: "Taylor Example",
				},
				source_type: "crm",
			}),
			headers: {
				"content-type": "application/json",
			},
			method: "PUT",
		}),
	);
	const payload = (await response.json()) as {
		contactId: string;
		message: string;
		requestId: string;
		status: string;
	};

	expect(response.status).toBe(200);
	expect(payload.status).toBe("success");
	expect(payload.message).toBe("Contact updated successfully.");
	expect(payload.contactId).toBeTruthy();
	expect(payload.requestId).toBeTruthy();
});

test("legacy journey endpoint queues a trigger job with a charles-style response", async () => {
	const response = await postLegacyJourneyTrigger(
		new Request(
			"http://localhost/webhooks/v0/rest-trigger/organization/org-1/flow/flow-1/trigger",
			{
				body: JSON.stringify({
					first_name: "Max",
					phone_number: "491573758431",
				}),
				headers: {
					"content-type": "application/json",
				},
				method: "POST",
			},
		),
		{
			params: Promise.resolve({
				flowId: "flow-1",
				organizationId: "org-1",
			}),
		},
	);
	const payload = (await response.json()) as {
		message: string;
		outboxJobId: string;
		requestId: string;
		status: string;
		triggerEventId: string;
	};

	expect(response.status).toBe(200);
	expect(payload.status).toBe("success");
	expect(payload.message).toBe("Triggered flow successfully.");
	expect(payload.outboxJobId).toBeTruthy();
	expect(payload.triggerEventId).toBeTruthy();
	expect(payload.requestId).toBeTruthy();
});

test("emarsys webhook endpoint accepts custom events and queues processing", async () => {
	const response = await postEmarsysEvent(
		new Request(
			"http://localhost/api/v0/webhooks/incoming/emarsys/custom_external_event",
			{
				body: JSON.stringify({
					contact_data: {
						email: "ava@example.com",
						external_reference_id: "crm-ava-1",
						phone: "+491711234567",
					},
					event_data: {
						cart_value: 11900,
					},
					event_name: "abandoned_cart",
				}),
				headers: {
					"content-type": "application/json",
				},
				method: "POST",
			},
		),
	);
	const payload = (await response.json()) as {
		message: string;
		outboxJobId: string;
		requestId: string;
		status: string;
		webhookEventId: string;
	};

	expect(response.status).toBe(200);
	expect(payload.status).toBe("success");
	expect(payload.message).toBe("Event received and processed successfully.");
	expect(payload.webhookEventId).toBeTruthy();
	expect(payload.outboxJobId).toBeTruthy();
	expect(payload.requestId).toBeTruthy();
});
