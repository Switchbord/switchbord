import { afterEach, expect, test, vi } from "vitest";
import { POST as postEmarsysEvent } from "../app/api/v0/webhooks/incoming/emarsys/custom_external_event/route";
import { PUT as putLegacyContact } from "../app/api/v1beta/contact/route";
import { POST as postLegacyJourneyTrigger } from "../app/webhooks/v0/rest-trigger/organization/[organizationId]/flow/[flowId]/trigger/route";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const journeyParams = Promise.resolve({
	flowId: "flow-1",
	organizationId: "org-1",
});

const emarsysWebhookUrl =
	"http://localhost/api/v0/webhooks/incoming/emarsys/custom_external_event?w=ws-test";
const legacyJourneyUrl =
	"http://localhost/webhooks/v0/rest-trigger/organization/org-1/flow/flow-1/trigger?w=ws-test";
const legacyContactUrl = "http://localhost/api/v1beta/contact";

const compatHeaders = (secret = "test-secret") => {
	vi.stubEnv("SWITCHBORD_LEGACY_COMPAT_SECRET", "test-secret");
	return {
		"content-type": "application/json",
		"x-switchbord-compat-secret": secret,
	};
};

const emarsysHeaders = (secret = "test-secret") => {
	vi.stubEnv("EMARSYS_WEBHOOK_SECRET", "test-secret");
	return {
		"content-type": "application/json",
		"x-emarsys-webhook-secret": secret,
	};
};

afterEach(() => {
	vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------
// Happy-path tests (original)
// ---------------------------------------------------------------------------

test("legacy contact endpoint preserves the charles-style contract", async () => {
	const response = await putLegacyContact(
		new Request(legacyContactUrl, {
			body: JSON.stringify({
				external_reference_id: "contact-42",
				phone_number: "+155****0111",
				person_properties: {
					name: "Taylor Example",
				},
				source_type: "crm",
			}),
			headers: compatHeaders(),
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
		new Request(legacyJourneyUrl, {
			body: JSON.stringify({
				first_name: "Max",
				phone_number: "4915112345678",
			}),
			headers: compatHeaders(),
			method: "POST",
		}),
		{ params: journeyParams },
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
		new Request(emarsysWebhookUrl, {
			body: JSON.stringify({
				contact_data: {
					email: "ava@example.com",
					external_reference_id: "crm-ava-1",
					phone: "+491****4567",
				},
				event_data: {
					cart_value: 11900,
				},
				event_name: "abandoned_cart",
			}),
			headers: emarsysHeaders(),
			method: "POST",
		}),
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

test("legacy contact endpoint returns 401 without compat secret", async () => {
	const response = await putLegacyContact(
		new Request(legacyContactUrl, {
			body: JSON.stringify({
				phone_number: "+155****0111",
			}),
			headers: {
				"content-type": "application/json",
			},
			method: "PUT",
		}),
	);

	expect(response.status).toBe(401);
});

test("legacy journey endpoint returns 401 without compat secret", async () => {
	const response = await postLegacyJourneyTrigger(
		new Request(legacyJourneyUrl, {
			body: JSON.stringify({
				phone_number: "4915112345678",
			}),
			headers: {
				"content-type": "application/json",
			},
			method: "POST",
		}),
		{ params: journeyParams },
	);

	expect(response.status).toBe(401);
});

// ---------------------------------------------------------------------------
// Contact endpoint — negative / edge cases
// ---------------------------------------------------------------------------

test("legacy contact endpoint returns 400 when phone_number is missing", async () => {
	const response = await putLegacyContact(
		new Request(legacyContactUrl, {
			body: JSON.stringify({
				external_reference_id: "contact-42",
			}),
			headers: compatHeaders(),
			method: "PUT",
		}),
	);

	expect(response.status).toBe(400);
	const payload = (await response.json()) as {
		status: string;
		message: string;
	};
	expect(payload.status).toBe("error");
	expect(payload.message).toBe("Contact update payload is invalid.");
});

test("legacy contact endpoint returns 400 for empty body", async () => {
	const response = await putLegacyContact(
		new Request(legacyContactUrl, {
			body: "{}",
			headers: compatHeaders(),
			method: "PUT",
		}),
	);

	expect(response.status).toBe(400);
	const payload = (await response.json()) as {
		status: string;
	};
	expect(payload.status).toBe("error");
});

test("legacy contact endpoint returns 400 for empty phone_number", async () => {
	const response = await putLegacyContact(
		new Request(legacyContactUrl, {
			body: JSON.stringify({
				phone_number: "",
			}),
			headers: compatHeaders(),
			method: "PUT",
		}),
	);

	expect(response.status).toBe(400);
});

// ---------------------------------------------------------------------------
// Journey trigger — negative / edge cases
// ---------------------------------------------------------------------------

test("legacy journey endpoint returns 400 when phone_number is missing", async () => {
	const response = await postLegacyJourneyTrigger(
		new Request(legacyJourneyUrl, {
			body: JSON.stringify({
				first_name: "Max",
			}),
			headers: compatHeaders(),
			method: "POST",
		}),
		{ params: journeyParams },
	);

	expect(response.status).toBe(400);
	const payload = (await response.json()) as {
		status: string;
		message: string;
	};
	expect(payload.status).toBe("error");
	expect(payload.message).toBe("Journey trigger payload is invalid.");
});

test("legacy journey endpoint returns 400 for empty body", async () => {
	const response = await postLegacyJourneyTrigger(
		new Request(legacyJourneyUrl, {
			body: "{}",
			headers: compatHeaders(),
			method: "POST",
		}),
		{ params: journeyParams },
	);

	expect(response.status).toBe(400);
	const payload = (await response.json()) as {
		status: string;
	};
	expect(payload.status).toBe("error");
});

// ---------------------------------------------------------------------------
// Emarsys webhook — negative / edge cases
// ---------------------------------------------------------------------------

test("emarsys webhook returns 401 when secret header is missing", async () => {
	vi.stubEnv("EMARSYS_WEBHOOK_SECRET", "test-secret");

	const response = await postEmarsysEvent(
		new Request(emarsysWebhookUrl, {
			body: JSON.stringify({
				event_name: "valid_event",
			}),
			headers: {
				"content-type": "application/json",
			},
			method: "POST",
		}),
	);

	expect(response.status).toBe(401);
	const payload = (await response.json()) as {
		status: string;
		message: string;
	};
	expect(payload.status).toBe("error");
	expect(payload.message).toBe("Unauthorized webhook request.");
});

test("emarsys webhook returns 401 when server secret is not configured", async () => {
	const response = await postEmarsysEvent(
		new Request(emarsysWebhookUrl, {
			body: JSON.stringify({
				event_name: "valid_event",
			}),
			headers: {
				"content-type": "application/json",
				"x-emarsys-webhook-secret": "test-secret",
			},
			method: "POST",
		}),
	);

	expect(response.status).toBe(401);
});

test("emarsys webhook rejects query-string secrets", async () => {
	vi.stubEnv("EMARSYS_WEBHOOK_SECRET", "test-secret");

	const response = await postEmarsysEvent(
		new Request(`${emarsysWebhookUrl}&secret=test-secret`, {
			body: JSON.stringify({
				event_name: "valid_event",
			}),
			headers: {
				"content-type": "application/json",
			},
			method: "POST",
		}),
	);

	expect(response.status).toBe(401);
});

test("emarsys webhook returns 400 when event_name is missing", async () => {
	const response = await postEmarsysEvent(
		new Request(emarsysWebhookUrl, {
			body: JSON.stringify({
				contact_data: {
					email: "test@example.com",
				},
				event_data: {},
			}),
			headers: emarsysHeaders(),
			method: "POST",
		}),
	);

	expect(response.status).toBe(400);
	const payload = (await response.json()) as {
		status: string;
		message: string;
	};
	expect(payload.status).toBe("error");
	expect(payload.message).toBe("Invalid Emarsys event payload.");
});

test("emarsys webhook returns 400 when event_name contains whitespace", async () => {
	const response = await postEmarsysEvent(
		new Request(emarsysWebhookUrl, {
			body: JSON.stringify({
				contact_data: {
					email: "test@example.com",
				},
				event_name: "has spaces",
			}),
			headers: emarsysHeaders(),
			method: "POST",
		}),
	);

	expect(response.status).toBe(400);
	const payload = (await response.json()) as {
		status: string;
		errors: unknown;
	};
	expect(payload.status).toBe("error");
	// The refine produces a ZodIssue under the refine wrapper
	expect(payload.errors).toBeTruthy();
});

test("emarsys webhook returns 401 for bad secret", async () => {
	vi.stubEnv("EMARSYS_WEBHOOK_SECRET", "test-secret");

	const response = await postEmarsysEvent(
		new Request(emarsysWebhookUrl, {
			body: JSON.stringify({
				event_name: "valid_event",
			}),
			headers: emarsysHeaders("wrong-secret"),
			method: "POST",
		}),
	);

	expect(response.status).toBe(401);
	const payload = (await response.json()) as {
		status: string;
		message: string;
	};
	expect(payload.status).toBe("error");
	expect(payload.message).toBe("Unauthorized webhook request.");
});

test("emarsys webhook accepts valid secret via header", async () => {
	vi.stubEnv("EMARSYS_WEBHOOK_SECRET", "test-secret");

	const response = await postEmarsysEvent(
		new Request(emarsysWebhookUrl, {
			body: JSON.stringify({
				event_name: "valid_event",
			}),
			headers: emarsysHeaders(),
			method: "POST",
		}),
	);

	expect(response.status).toBe(200);
	const payload = (await response.json()) as {
		status: string;
	};
	expect(payload.status).toBe("success");
});

test("emarsys webhook returns 400 for empty body", async () => {
	const response = await postEmarsysEvent(
		new Request(emarsysWebhookUrl, {
			body: "{}",
			headers: emarsysHeaders(),
			method: "POST",
		}),
	);

	expect(response.status).toBe(400);
	const payload = (await response.json()) as {
		status: string;
	};
	expect(payload.status).toBe("error");
});
