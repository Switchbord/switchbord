import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Row } from "../../types";

export const TEMPLATE_WABA_REQUIRED_ERROR = "template_waba_required";
type WabaScopedTemplateRow = Row<"templates"> & {
	readonly template_channel_waba_id?: string | null;
};

const normalizeWabaId = (value: string | null | undefined) =>
	value && value.trim().length > 0 ? value.trim() : null;

export const requireChannelWabaId = (
	channel:
		| Pick<Row<"channels">, "waba_id">
		| { readonly waba_id?: string | null },
): string => {
	const wabaId = normalizeWabaId(channel.waba_id);
	if (!wabaId) {
		throw new Error(TEMPLATE_WABA_REQUIRED_ERROR);
	}
	return wabaId;
};

export const requireTemplateChannelId = (
	template: Pick<Row<"templates">, "channel_id">,
): string => {
	if (!template.channel_id) {
		throw new Error(TEMPLATE_WABA_REQUIRED_ERROR);
	}
	return template.channel_id;
};

export const loadChannelWabaId = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly channelId: string },
): Promise<string> => {
	const result = await admin
		.from("channels")
		.select("id, waba_id")
		.eq("id", input.channelId)
		.eq("workspace_id", input.workspaceId)
		.maybeSingle();

	if (result.error) {
		throw new Error(`load channel WABA: ${result.error.message}`);
	}
	if (!result.data) {
		throw new Error(TEMPLATE_WABA_REQUIRED_ERROR);
	}
	return requireChannelWabaId(result.data);
};

export const loadTemplateChannelWabaId = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly template: Pick<Row<"templates">, "channel_id">;
	},
): Promise<string> => {
	const templateChannelId = requireTemplateChannelId(input.template);
	return loadChannelWabaId(admin, {
		workspaceId: input.workspaceId,
		channelId: templateChannelId,
	});
};

export const selectTemplatesForWaba = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly wabaId: string;
		readonly name?: string;
		readonly locale?: string;
	},
): Promise<WabaScopedTemplateRow[]> => {
	const selectedWabaId = normalizeWabaId(input.wabaId);
	if (!selectedWabaId) {
		throw new Error(TEMPLATE_WABA_REQUIRED_ERROR);
	}

	let templateQuery = admin
		.from("templates")
		.select("*")
		.eq("workspace_id", input.workspaceId);

	if (input.name) {
		templateQuery = templateQuery.eq("name", input.name);
	}
	if (input.locale) {
		templateQuery = templateQuery.eq("locale", input.locale);
	}

	const templateResult = await templateQuery.order("updated_at", {
		ascending: false,
	});
	if (templateResult.error) {
		throw new Error(
			`load WABA-scoped templates: ${templateResult.error.message}`,
		);
	}

	const templates = templateResult.data ?? [];
	const channelIds = Array.from(
		new Set(
			templates
				.map((template) => template.channel_id)
				.filter((channelId): channelId is string => Boolean(channelId)),
		),
	);
	if (channelIds.length === 0) {
		return [];
	}

	const channelResult = await admin
		.from("channels")
		.select("id, waba_id")
		.eq("workspace_id", input.workspaceId)
		.in("id", channelIds);
	if (channelResult.error) {
		throw new Error(`load template channels: ${channelResult.error.message}`);
	}
	const wabaByChannelId = new Map(
		(channelResult.data ?? []).map((channel) => [
			channel.id,
			normalizeWabaId(channel.waba_id),
		]),
	);

	return templates.flatMap((template) => {
		const channelId = template.channel_id;
		if (!channelId) return [];
		const templateWabaId = wabaByChannelId.get(channelId) ?? null;
		if (!templateWabaId || templateWabaId !== selectedWabaId) return [];
		return [
			{
				...template,
				template_channel_waba_id: templateWabaId,
			},
		];
	});
};

export const loadTemplateForChannelWaba = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly selectedChannel:
			| Pick<Row<"channels">, "waba_id">
			| { readonly waba_id?: string | null };
		readonly name: string;
		readonly locale?: string;
		readonly notFoundMessage?: string;
	},
): Promise<Row<"templates">> => {
	const selectedWabaId = requireChannelWabaId(input.selectedChannel);
	const matches = await selectTemplatesForWaba(admin, {
		workspaceId: input.workspaceId,
		wabaId: selectedWabaId,
		name: input.name,
		locale: input.locale,
	});
	if (!matches[0]) {
		throw new Error(input.notFoundMessage ?? "template_not_found");
	}
	return matches[0];
};
