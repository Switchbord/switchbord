import { createAdminClient } from "@repo/database";
import type { ParameterFormat, WaTemplateCategory } from "@repo/domain";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import {
	categoryWaToDb,
	rowToBuilderTemplate,
} from "@/components/template-builder/template-mapper";
import { requireTemplateManagementAccess } from "@/lib/settings-auth";

const authError = (err: unknown) => {
	if (err instanceof Error && err.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (err instanceof Error && err.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	return null;
};

interface Params {
	params: Promise<{ id: string }>;
}

export const GET = async (_request: Request, { params }: Params) => {
	try {
		const session = await requireTemplateManagementAccess();
		const { id } = await params;
		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: loose typing
		const { data, error } = await (admin as any)
			.from("templates")
			.select("*")
			.eq("id", id)
			.eq("workspace_id", session.workspaceId)
			.maybeSingle();
		if (error) throw error;
		if (!data)
			return NextResponse.json({ error: "not_found" }, { status: 404 });
		return NextResponse.json({ template: rowToBuilderTemplate(data) });
	} catch (error) {
		const handled = authError(error);
		if (handled) return handled;
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
};

interface UpdatePayload {
	name?: string;
	language?: string;
	category?: WaTemplateCategory;
	parameterFormat?: ParameterFormat;
	components?: unknown[];
}

export const PUT = async (request: Request, { params }: Params) => {
	try {
		const session = await requireTemplateManagementAccess();
		const { id } = await params;
		const body = (await request.json().catch(() => ({}))) as UpdatePayload;
		const admin = createAdminClient();

		const patch: Record<string, unknown> = {};
		if (typeof body.name === "string") {
			patch.name = body.name.toLowerCase().replace(/[^a-z0-9_]/g, "_");
		}
		if (typeof body.language === "string") patch.locale = body.language;
		if (body.category) patch.category = categoryWaToDb(body.category);
		if (body.parameterFormat) patch.parameter_format = body.parameterFormat;
		if (Array.isArray(body.components)) patch.components = body.components;

		// biome-ignore lint/suspicious/noExplicitAny: loose typing
		const { data, error } = await (admin as any)
			.from("templates")
			.update(patch)
			.eq("id", id)
			.eq("workspace_id", session.workspaceId)
			.select("*")
			.single();
		if (error) throw error;

		return NextResponse.json({ template: rowToBuilderTemplate(data) });
	} catch (error) {
		const handled = authError(error);
		if (handled) return handled;
		const message = error instanceof Error ? error.message : "internal_error";
		return NextResponse.json(
			{ error: "update_failed", message },
			{ status: 400 },
		);
	}
};

export const DELETE = async (_request: Request, { params }: Params) => {
	try {
		const session = await requireTemplateManagementAccess();
		const { id } = await params;
		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: loose typing
		const { data: row, error: readErr } = await (admin as any)
			.from("templates")
			.select("status")
			.eq("id", id)
			.eq("workspace_id", session.workspaceId)
			.maybeSingle();
		if (readErr) throw readErr;
		if (!row) return NextResponse.json({ error: "not_found" }, { status: 404 });
		if (row.status !== "draft") {
			return NextResponse.json(
				{
					error: "conflict",
					message: "Only draft templates can be deleted",
				},
				{ status: 409 },
			);
		}
		// biome-ignore lint/suspicious/noExplicitAny: loose typing
		const { error } = await (admin as any)
			.from("templates")
			.delete()
			.eq("id", id)
			.eq("workspace_id", session.workspaceId);
		if (error) throw error;
		return NextResponse.json({ ok: true });
	} catch (error) {
		const handled = authError(error);
		if (handled) return handled;
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
};
