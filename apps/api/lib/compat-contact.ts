import { randomUUID } from "node:crypto";
import { syncContact } from "@repo/database";
import { contactUpdateSchema } from "@repo/whatsapp";
import { NextResponse } from "next/server";

export type ContactCompatibilityMode = "compat" | "legacy";

export const handleContactCompatibility = async (
	request: Request,
	workspaceId: string,
	mode: ContactCompatibilityMode = "compat",
) => {
	const payload = contactUpdateSchema.safeParse(await request.json());

	if (!payload.success) {
		const issues = payload.error.flatten();

		if (mode === "legacy") {
			return NextResponse.json(
				{
					status: "error",
					message: "Contact update payload is invalid.",
					errors: issues,
				},
				{ status: 400 },
			);
		}

		return NextResponse.json(
			{
				accepted: false,
				reason: "invalid_contact_update",
				issues,
			},
			{ status: 400 },
		);
	}

	const result = await syncContact(
		{
			externalReferenceId: payload.data.external_reference_id,
			phoneNumber: payload.data.phone_number,
			displayName:
				typeof payload.data.person_properties.name === "string"
					? payload.data.person_properties.name
					: undefined,
			email:
				typeof payload.data.person_properties.email === "string"
					? payload.data.person_properties.email
					: undefined,
			locale:
				typeof payload.data.person_properties.locale === "string"
					? payload.data.person_properties.locale
					: undefined,
			subscriberStatus:
				payload.data.source_type === "opt_out" ? "blocked" : "subscribed",
		},
		workspaceId,
	);

	const requestId = randomUUID();

	if (mode === "legacy") {
		return NextResponse.json({
			status: "success",
			message: "Contact updated successfully.",
			requestId,
			contactId: result.contact.id,
			operation: result.mode,
		});
	}

	return NextResponse.json({
		accepted: true,
		mode: "compatibility",
		operation: result.mode,
		contact: result.contact,
		source: payload.data.source_type,
		receivedAt: new Date().toISOString(),
		requestId,
	});
};
