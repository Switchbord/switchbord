import { randomUUID } from "node:crypto";
import { queueOutboxJob } from "@repo/database";
import { journeyTriggerSchema } from "@repo/whatsapp";
import { NextResponse } from "next/server";
import { toJson } from "@/lib/json";

export type JourneyCompatibilityMode = "compat" | "legacy";

export const handleJourneyCompatibility = async ({
	mode = "compat",
	request,
	route,
	workspaceId,
}: {
	readonly mode?: JourneyCompatibilityMode;
	readonly request: Request;
	readonly route: string[];
	readonly workspaceId: string;
}) => {
	const payload = journeyTriggerSchema.safeParse(await request.json());

	if (!payload.success) {
		const issues = payload.error.flatten();

		if (mode === "legacy") {
			return NextResponse.json(
				{
					status: "error",
					message: "Journey trigger payload is invalid.",
					errors: issues,
				},
				{ status: 400 },
			);
		}

		return NextResponse.json(
			{
				accepted: false,
				reason: "invalid_journey_trigger",
				issues,
			},
			{ status: 400 },
		);
	}

	const outboxJob = await queueOutboxJob({
		jobType: mode === "legacy" ? "journey.trigger.legacy" : "journey_trigger",
		dedupeKey: `journey:${route.join("/")}:${payload.data.phone_number}:${payload.data.trigger_id ?? payload.data.flow_id ?? "default"}`,
		priority: 30,
		workspaceId,
		payload: toJson({
			route: route.join("/"),
			trigger: toJson(payload.data),
		}),
	});

	const triggerEventId = randomUUID();
	const requestId = randomUUID();

	if (mode === "legacy") {
		return NextResponse.json({
			status: "success",
			message: "Triggered flow successfully.",
			requestId,
			triggerEventId,
			outboxJobId: outboxJob.id,
		});
	}

	return NextResponse.json({
		accepted: true,
		mode: "compatibility",
		triggerEventId,
		outboxJobId: outboxJob.id,
		route: route.join("/"),
		trigger: payload.data,
		receivedAt: new Date().toISOString(),
		requestId,
	});
};
