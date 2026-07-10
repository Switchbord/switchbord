import {
	createInboxFlagRuleInSupabase,
	deleteInboxFlagRuleFromSupabase,
	getInboxFlagRulesFromSupabase,
	INBOX_FLAG_COLORS,
	updateInboxFlagRuleInSupabase,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireWorkspaceSettingsAccess } from "@/lib/settings-auth";

const colorSchema = z.enum(INBOX_FLAG_COLORS);
const matchTextSchema = z.string().trim().min(1).max(500);
const idSchema = z.string().trim().min(1).max(128);

const createSchema = z.object({
	matchText: matchTextSchema,
	color: colorSchema,
});

const updateSchema = z
	.object({
		ruleId: idSchema,
		matchText: matchTextSchema.optional(),
		color: colorSchema.optional(),
		isActive: z.boolean().optional(),
	})
	.refine(
		(value) =>
			value.matchText !== undefined ||
			value.color !== undefined ||
			value.isActive !== undefined,
		{ message: "update_required" },
	);

const deleteSchema = z.object({ ruleId: idSchema });

const settingsError = (error: unknown, fallback: string) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	captureException(error);
	return NextResponse.json({ error: fallback }, { status: 500 });
};

export const GET = async () => {
	try {
		const { workspaceId } = await requireWorkspaceSettingsAccess();
		return NextResponse.json({
			rules: await getInboxFlagRulesFromSupabase(workspaceId),
		});
	} catch (error) {
		return settingsError(error, "list_inbox_flag_rules_failed");
	}
};

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireWorkspaceSettingsAccess();
		const payload = createSchema.safeParse(
			await request.json().catch(() => null),
		);
		if (!payload.success) {
			return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
		}
		const rule = await createInboxFlagRuleInSupabase({
			workspaceId,
			matchText: payload.data.matchText,
			color: payload.data.color,
		});
		return NextResponse.json({ rule }, { status: 201 });
	} catch (error) {
		return settingsError(error, "create_inbox_flag_rule_failed");
	}
};

export const PATCH = async (request: Request) => {
	try {
		const { workspaceId } = await requireWorkspaceSettingsAccess();
		const payload = updateSchema.safeParse(
			await request.json().catch(() => null),
		);
		if (!payload.success) {
			return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
		}
		const rule = await updateInboxFlagRuleInSupabase({
			workspaceId,
			...payload.data,
		});
		return NextResponse.json({ rule });
	} catch (error) {
		return settingsError(error, "update_inbox_flag_rule_failed");
	}
};

export const DELETE = async (request: Request) => {
	try {
		const { workspaceId } = await requireWorkspaceSettingsAccess();
		const payload = deleteSchema.safeParse(
			await request.json().catch(() => null),
		);
		if (!payload.success) {
			return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
		}
		await deleteInboxFlagRuleFromSupabase({
			workspaceId,
			ruleId: payload.data.ruleId,
		});
		return NextResponse.json({ ok: true });
	} catch (error) {
		return settingsError(error, "delete_inbox_flag_rule_failed");
	}
};
