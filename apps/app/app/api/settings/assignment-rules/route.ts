import {
	type AssignmentRuleType,
	createAssignmentRuleInSupabase,
	deleteAssignmentRuleFromSupabase,
	getAssignmentRulesFromSupabase,
	type QueueBasedConfig,
	type RoundRobinConfig,
	updateAssignmentRuleInSupabase,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireWorkspaceSettingsAccess } from "@/lib/settings-auth";

const VALID_TYPES = new Set<string>(["round_robin", "queue_based"]);

export const GET = async () => {
	try {
		const { workspaceId } = await requireWorkspaceSettingsAccess();
		const rules = await getAssignmentRulesFromSupabase(workspaceId);

		return NextResponse.json({ rules, status: "ok" });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		captureException(error);
		return NextResponse.json(
			{ error: "list_assignment_rules_failed" },
			{ status: 500 },
		);
	}
};

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireWorkspaceSettingsAccess();
		const body = (await request.json()) as {
			name?: string;
			type?: string;
			config?: RoundRobinConfig | QueueBasedConfig;
		};

		if (
			!body.name ||
			typeof body.name !== "string" ||
			body.name.trim().length === 0
		) {
			return NextResponse.json({ error: "name_required" }, { status: 400 });
		}

		if (!body.type || !VALID_TYPES.has(body.type)) {
			return NextResponse.json({ error: "invalid_type" }, { status: 400 });
		}

		if (!body.config || typeof body.config !== "object") {
			return NextResponse.json({ error: "config_required" }, { status: 400 });
		}

		const rule = await createAssignmentRuleInSupabase({
			workspaceId,
			name: body.name.trim(),
			type: body.type as AssignmentRuleType,
			config: body.config as RoundRobinConfig | QueueBasedConfig,
		});

		return NextResponse.json({ rule, status: "ok" });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		captureException(error);
		return NextResponse.json(
			{ error: "create_assignment_rule_failed" },
			{ status: 500 },
		);
	}
};

export const PATCH = async (request: Request) => {
	try {
		const { workspaceId } = await requireWorkspaceSettingsAccess();
		const body = (await request.json()) as {
			ruleId?: string;
			name?: string;
			type?: string;
			isActive?: boolean;
			config?: RoundRobinConfig | QueueBasedConfig;
		};

		if (!body.ruleId || typeof body.ruleId !== "string") {
			return NextResponse.json({ error: "rule_id_required" }, { status: 400 });
		}

		const rule = await updateAssignmentRuleInSupabase({
			ruleId: body.ruleId,
			workspaceId,
			name: body.name,
			type: body.type as AssignmentRuleType | undefined,
			isActive: body.isActive,
			config: body.config as RoundRobinConfig | QueueBasedConfig | undefined,
		});

		return NextResponse.json({ rule, status: "ok" });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		captureException(error);
		return NextResponse.json(
			{ error: "update_assignment_rule_failed" },
			{ status: 500 },
		);
	}
};

export const DELETE = async (request: Request) => {
	try {
		const { workspaceId } = await requireWorkspaceSettingsAccess();
		const body = (await request.json()) as {
			ruleId?: string;
		};

		if (!body.ruleId || typeof body.ruleId !== "string") {
			return NextResponse.json({ error: "rule_id_required" }, { status: 400 });
		}

		await deleteAssignmentRuleFromSupabase({
			ruleId: body.ruleId,
			workspaceId,
		});

		return NextResponse.json({ status: "ok" });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		captureException(error);
		return NextResponse.json(
			{ error: "delete_assignment_rule_failed" },
			{ status: 500 },
		);
	}
};
