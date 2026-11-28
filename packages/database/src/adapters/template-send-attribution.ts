import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Row } from "../../types";
import { loadTemplateForChannelWaba } from "./template-waba-scope";

type TemplateVersionRow = {
	readonly id: string;
	readonly workspace_id: string;
	readonly template_id: string;
	readonly channel_id?: string | null;
	readonly version_number: number;
	readonly components: unknown;
	readonly variables: unknown;
	readonly preview: string;
	readonly category: Row<"templates">["category"];
	readonly locale: string;
	readonly status: Row<"templates">["status"];
};

type TemplateWithCurrentVersion = Row<"templates"> & {
	readonly current_version_id?: string | null;
};

export const resolveTemplateVersionForTemplate = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly template: Pick<
			TemplateWithCurrentVersion,
			"current_version_id" | "id" | "workspace_id"
		>;
	},
): Promise<TemplateVersionRow | null> => {
	const currentVersionId = input.template.current_version_id;
	if (currentVersionId) {
		// BORD-760: template_versions awaits generated Supabase types.
		// biome-ignore lint/suspicious/noExplicitAny: template_versions awaits generated Supabase types
		const currentResult = await (admin as any)
			.from("template_versions")
			.select("*")
			.eq("id", currentVersionId)
			.eq("workspace_id", input.workspaceId)
			.eq("template_id", input.template.id)
			.maybeSingle();
		if (currentResult.error) {
			throw new Error(
				`load current template version ${currentVersionId}: ${currentResult.error.message}`,
			);
		}
		if (currentResult.data) {
			return currentResult.data as TemplateVersionRow;
		}
	}

	// BORD-760 fallback for templates created before current_version_id was
	// backfilled: pin the latest immutable version for the resolved template.
	// biome-ignore lint/suspicious/noExplicitAny: template_versions awaits generated Supabase types
	const latestResult = await (admin as any)
		.from("template_versions")
		.select("*")
		.eq("workspace_id", input.workspaceId)
		.eq("template_id", input.template.id)
		.order("version_number", { ascending: false })
		.limit(1)
		.maybeSingle();
	if (latestResult.error) {
		throw new Error(
			`load latest template version for ${input.template.id}: ${latestResult.error.message}`,
		);
	}
	return (latestResult.data as TemplateVersionRow | null) ?? null;
};

export const resolveTemplateVersionForTemplateSend = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly selectedChannel:
			| Pick<Row<"channels">, "id" | "workspace_id" | "waba_id">
			| {
					readonly id?: string | null;
					readonly workspace_id?: string | null;
					readonly waba_id?: string | null;
			  };
		readonly name: string;
		readonly locale?: string;
	},
): Promise<TemplateVersionRow | null> => {
	let template: TemplateWithCurrentVersion;
	try {
		template = (await loadTemplateForChannelWaba(admin, {
			workspaceId: input.workspaceId,
			selectedChannel: input.selectedChannel,
			name: input.name,
			locale: input.locale,
			notFoundMessage: "template_not_found",
		})) as TemplateWithCurrentVersion;
	} catch (error) {
		if (error instanceof Error && error.message === "template_not_found") {
			return null;
		}
		throw error;
	}

	if (template.status !== "approved") {
		return null;
	}

	return resolveTemplateVersionForTemplate(admin, {
		workspaceId: input.workspaceId,
		template,
	});
};

export const loadTemplateVersionForMessageDispatch = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly templateVersionId: string;
		readonly fallbackTemplateName: string;
	},
): Promise<{
	readonly template: Row<"templates">;
	readonly templateVersion: TemplateVersionRow;
	/**
	 * The live templates.category. `template.category` is the version's,
	 * frozen at approval; Meta reclassifications (template_category_update)
	 * only update the templates row. Send routing needs the live one.
	 */
	readonly liveCategory: Row<"templates">["category"];
} | null> => {
	// BORD-760: template_versions/current_version_id await generated types.
	// biome-ignore lint/suspicious/noExplicitAny: template_versions awaits generated Supabase types
	const versionResult = await (admin as any)
		.from("template_versions")
		.select("*")
		.eq("id", input.templateVersionId)
		.eq("workspace_id", input.workspaceId)
		.maybeSingle();
	if (versionResult.error) {
		throw new Error(
			`load template version for dispatch ${input.templateVersionId}: ${versionResult.error.message}`,
		);
	}
	const version = versionResult.data as TemplateVersionRow | null;
	if (!version) {
		return null;
	}

	const templateResult = await admin
		.from("templates")
		.select("*")
		.eq("id", version.template_id)
		.eq("workspace_id", input.workspaceId)
		.maybeSingle();
	if (templateResult.error) {
		throw new Error(
			`load template for pinned version ${version.id}: ${templateResult.error.message}`,
		);
	}
	if (!templateResult.data) {
		return null;
	}

	return {
		templateVersion: version,
		liveCategory: templateResult.data.category,
		template: {
			...templateResult.data,
			name: input.fallbackTemplateName || templateResult.data.name,
			channel_id: version.channel_id ?? templateResult.data.channel_id,
			components: version.components as Row<"templates">["components"],
			variables: version.variables as Row<"templates">["variables"],
			preview: version.preview,
			category: version.category,
			locale: version.locale,
			status: version.status,
		} as Row<"templates">,
	};
};
