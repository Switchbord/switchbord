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

export const GET = async () => {
	try {
		const session = await requireTemplateManagementAccess();
		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: parameter_format column added by 20260417 migration
		const { data, error } = await (admin as any)
			.from("templates")
			.select("*")
			.eq("workspace_id", session.workspaceId)
			.order("updated_at", { ascending: false });
		if (error) throw error;
		const templates = (data ?? []).map(rowToBuilderTemplate);
		return NextResponse.json({ templates });
	} catch (error) {
		const handled = authError(error);
		if (handled) return handled;
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
};

interface CreatePayload {
	name?: string;
	language?: string;
	category?: WaTemplateCategory;
	parameterFormat?: ParameterFormat;
	components?: unknown[];
}

export const POST = async (request: Request) => {
	try {
		const session = await requireTemplateManagementAccess();
		const body = (await request.json().catch(() => ({}))) as CreatePayload;
		const admin = createAdminClient();

		const name = (body.name ?? "").toLowerCase().replace(/[^a-z0-9_]/g, "_");
		const language = body.language ?? "en_US";
		const category = body.category ?? "UTILITY";
		const parameterFormat = body.parameterFormat ?? "POSITIONAL";
		const components = Array.isArray(body.components) ? body.components : [];

		// Resolve a channel_id for this workspace (required: nullable ok).
		// biome-ignore lint/suspicious/noExplicitAny: loose typing around generated schema
		const channelRes: any = await (admin as any)
			.from("channels")
			.select("id")
			.eq("workspace_id", session.workspaceId)
			.eq("provider", "meta_whatsapp_cloud")
			.limit(1)
			.maybeSingle();
		const channelId: string | null = channelRes.data?.id ?? null;

		// biome-ignore lint/suspicious/noExplicitAny: templates row loosely typed
		const { data, error } = await (admin as any)
			.from("templates")
			.insert({
				workspace_id: session.workspaceId,
				channel_id: channelId,
				name: name || `draft_${Date.now()}`,
				locale: language,
				category: categoryWaToDb(category),
				status: "draft",
				parameter_format: parameterFormat,
				components,
				variables: [],
				preview: "",
			})
			.select("*")
			.single();
		if (error) throw error;

		return NextResponse.json({ template: rowToBuilderTemplate(data) });
	} catch (error) {
		const handled = authError(error);
		if (handled) return handled;
		const message = error instanceof Error ? error.message : "internal_error";
		return NextResponse.json(
			{ error: "create_failed", message },
			{ status: 400 },
		);
	}
};
