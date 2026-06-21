import {
	createDraftWorkflowDefinition,
	listWorkflowDefinitions,
	type WorkflowTriggerType,
} from "@repo/database";
import type { Json } from "@repo/database/types";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import {
	requireSettingsAccess,
	requireWorkspaceSettingsAccess,
} from "@/lib/settings-auth";

const TRIGGER_TYPES = new Set<WorkflowTriggerType>([
	"webhook",
	"call_missed",
	"button",
	"message_event",
	"schedule",
	"manual",
]);

const authError = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	return null;
};

const isJsonObject = (value: unknown): value is Record<string, Json> =>
	Boolean(value && typeof value === "object" && !Array.isArray(value));

const parseTriggerType = (value: unknown): WorkflowTriggerType | null =>
	typeof value === "string" && TRIGGER_TYPES.has(value as WorkflowTriggerType)
		? (value as WorkflowTriggerType)
		: null;

export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const { searchParams } = new URL(request.url);
		const limit = Number.parseInt(searchParams.get("limit") ?? "50", 10);
		const offset = Number.parseInt(searchParams.get("offset") ?? "0", 10);
		const workflows = await listWorkflowDefinitions({
			workspaceId,
			limit: Number.isFinite(limit) ? limit : 50,
			offset: Number.isFinite(offset) ? offset : 0,
		});
		return NextResponse.json({ workflows });
	} catch (error) {
		const handled = authError(error);
		if (handled) return handled;
		captureException(error);
		return NextResponse.json(
			{ error: "list_workflows_failed" },
			{ status: 500 },
		);
	}
};

export const POST = async (request: Request) => {
	try {
		const { userId, workspaceId } = await requireWorkspaceSettingsAccess();
		const body = (await request.json().catch(() => null)) as Record<
			string,
			unknown
		> | null;
		if (!body) {
			return NextResponse.json({ error: "invalid_json" }, { status: 400 });
		}

		const name = typeof body.name === "string" ? body.name.trim() : "";
		if (!name) {
			return NextResponse.json({ error: "name_required" }, { status: 400 });
		}
		if (name.length > 120) {
			return NextResponse.json({ error: "name_too_long" }, { status: 400 });
		}

		const triggerType = parseTriggerType(body.triggerType);
		if (!triggerType) {
			return NextResponse.json(
				{ error: "trigger_type_invalid" },
				{ status: 400 },
			);
		}

		const workflow = await createDraftWorkflowDefinition({
			workspaceId,
			createdBy: userId,
			name,
			description:
				typeof body.description === "string" ? body.description : null,
			triggerType,
			triggerConfig: isJsonObject(body.triggerConfig) ? body.triggerConfig : {},
			definition: isJsonObject(body.definition) ? body.definition : {},
		});

		return NextResponse.json({ workflow }, { status: 201 });
	} catch (error) {
		const handled = authError(error);
		if (handled) return handled;
		if (
			error instanceof Error &&
			error.message.startsWith("workflow_definition_")
		) {
			return NextResponse.json({ error: error.message }, { status: 400 });
		}
		captureException(error);
		return NextResponse.json(
			{ error: "create_workflow_failed" },
			{ status: 500 },
		);
	}
};
