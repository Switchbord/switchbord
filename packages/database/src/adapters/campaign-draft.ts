import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
	type CampaignResponseRoutes,
	type CampaignTemplateBinding,
	campaignResponseRoutesSchema,
	campaignTemplateBindingSchema,
	type Template,
} from "@repo/domain";
import type { TemplateComponent } from "@repo/whatsapp";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database, Row } from "../../types";
import { mapTemplateRow } from "./templates";
import { stableJson } from "./twenty-crm-events";

export type CampaignDraftInput = {
	readonly workspaceId: string;
	readonly channelId?: string;
	readonly selectionToken?: string;
	readonly name: string;
	readonly templateId?: string | null;
	readonly audience?: string;
	readonly sendStartAt?: string | null;
	readonly metadata?: Record<string, unknown>;
	// Set only by the server after workspace asset and MIME verification.
	readonly verifiedHeaderImage?: {
		readonly workspaceId: string;
		readonly link: string;
	};
};

// Keep the Meta component structure needed by the composer. Don't expose
// provider examples (including signed media handles) or arbitrary JSON fields.
const buttonDefinition = z.object({
	type: z.string().min(1),
	text: z.string().optional(),
	url: z.string().optional(),
	phone_number: z.string().optional(),
});
const definitions = z.array(
	z.object({
		type: z.string().min(1),
		text: z.string().optional(),
		format: z.string().optional(),
		buttons: z.array(buttonDefinition).optional(),
	}),
);
type DraftTemplate = Template & { components: z.infer<typeof definitions> };

// Optimistic selection check, not authorization. Both routes re-read the same
// workspace-scoped projections. Hash the raw revision before redacting examples.
const digest = (value: unknown) =>
	createHash("sha256").update(stableJson(value)).digest("hex");

const CATALOG_PAGE_SIZE = 250;

// An incomplete sender list could incorrectly make a legacy request appear
// unambiguous. Check the exact total and advance by the actual response size.
const readPages = async <T extends { id: string; workspace_id: string }>(
	workspaceId: string,
	read: (
		start: number,
		end: number,
	) => PromiseLike<{
		data: T[] | null;
		error: { code: string } | null;
		count: number | null;
	}>,
) => {
	const rows = new Map<string, T>();
	let total: number | undefined;
	do {
		const { data, error, count } = await read(
			rows.size,
			rows.size + CATALOG_PAGE_SIZE - 1,
		);
		if (error?.code === "22P02")
			throw new Error("campaign_template_unavailable");
		if (
			error ||
			!Array.isArray(data) ||
			count === null ||
			(total !== undefined && count !== total) ||
			(!data.length && count > 0)
		) {
			throw new Error("campaign_catalog_incomplete");
		}
		total = count;
		for (const row of data) {
			if (!row.id || row.workspace_id !== workspaceId || rows.has(row.id))
				throw new Error("campaign_catalog_incomplete");
			rows.set(row.id, row);
		}
	} while (rows.size < total);
	if (rows.size !== total) throw new Error("campaign_catalog_incomplete");
	return [...rows.values()];
};

// Both picker and save use this join. Save re-reads only the selected
// template; never fall back to another row with the same name or locale.
export const listCampaignCatalogFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	templateId?: string | null,
) => {
	const [channels, templates] = await Promise.all([
		readPages(workspaceId, (start, end) =>
			admin
				.from("channels")
				.select(
					"workspace_id,id,is_active,display_name,phone_number_e164,phone_number_id,waba_id",
					{ count: "exact" },
				)
				.eq("workspace_id", workspaceId)
				.eq("provider", "meta_whatsapp_cloud")
				.order("id")
				.range(start, end),
		),
		templateId === null
			? []
			: readPages(workspaceId, (start, end) => {
					let query = admin
						.from("templates")
						.select(
							"workspace_id,channel_id,id,name,pretty_name,category,locale,status,variables,preview,last_synced_at,workspace_display_order,workspace_hidden,components,meta_template_id,parameter_format,updated_at,current_version_id",
							{ count: "exact" },
						)
						.eq("workspace_id", workspaceId)
						.eq("status", "approved")
						.eq("workspace_hidden", false);
					if (templateId !== undefined) query = query.eq("id", templateId);
					return (
						query
							.order("workspace_display_order", { nullsFirst: false })
							.order("name")
							.order("locale")
							.order("id")
							.range(start, end)
							// BORD-760: current_version_id awaits generated Supabase types.
							.overrideTypes<
								(Row<"templates"> & { current_version_id: string | null })[],
								{ merge: false }
							>()
					);
				}),
	]);
	const senders = channels.filter(
		(channel) =>
			channel.is_active === true &&
			channel.waba_id?.trim() &&
			channel.phone_number_id?.trim(),
	);
	// Like selectTemplatesForWaba and dispatch, an owner proves WABA scope
	// even when its own phone is retired. Only active phones can be senders.
	const owners = new Map(
		channels.map((channel) => [channel.id, channel.waba_id]),
	);
	const byWaba = new Map<
		string,
		{ template: DraftTemplate; revision: string }[]
	>();
	for (const row of templates) {
		const wabaId = row.channel_id && owners.get(row.channel_id);
		if (
			!wabaId ||
			row.status !== "approved" ||
			row.workspace_hidden !== false ||
			!row.locale?.trim() ||
			!row.name?.trim()
		)
			continue;
		const components = definitions.safeParse(row.components);
		if (!components.success) continue;
		const group = byWaba.get(wabaId) ?? [];
		group.push({
			template: { ...mapTemplateRow(row), components: components.data },
			revision: digest(row),
		});
		byWaba.set(wabaId, group);
	}
	return senders.map((channel) => ({
		id: channel.id,
		label: [
			channel.display_name?.trim(),
			channel.phone_number_e164 || channel.phone_number_id,
		]
			.filter(Boolean)
			.join(" · "),
		wabaId: channel.waba_id,
		templates: (byWaba.get(channel.waba_id) ?? []).map(
			({ template, revision }) => ({
				...template,
				selectionToken: digest([channel, revision]),
			}),
		),
	}));
};

const isStatic = (text?: string) => Boolean(text?.trim() && !/[{}]/.test(text));

const isStaticButton = (button: z.infer<typeof buttonDefinition>) => {
	if (!isStatic(button.text)) return false;
	switch (button.type.toUpperCase()) {
		case "QUICK_REPLY":
			return true;
		case "PHONE_NUMBER":
			return isStatic(button.phone_number);
		case "URL":
			return Boolean(
				button.url &&
					isStatic(button.url) &&
					/^https?:\/\//i.test(button.url) &&
					URL.canParse(button.url) &&
					!/%7[bd]/i.test(button.url),
			);
		default:
			return false;
	}
};

const matchesBody = (
	text: string | undefined,
	binding?: CampaignTemplateBinding,
) => {
	const slot = /\{\{\s*([1-9]\d*)\s*\}\}/g;
	if (!text?.trim() || /[{}]/.test(text.replace(slot, ""))) return false;
	const positions = new Set(
		Array.from(text.matchAll(slot), (m) => Number(m[1])),
	);
	const variables = [...(binding?.variables ?? [])].sort(
		(a, b) => a.index - b.index,
	);
	return (
		positions.size === variables.length &&
		variables.every(
			(v, i) =>
				v.index === i &&
				positions.has(i + 1) &&
				(v.source !== "literal" || Boolean(v.value?.trim())),
		)
	);
};

// Only the composer subset of the historical response executor is allowed:
// no journeys, arbitrary assignees, acknowledgements or contact mutations.
const replyIds = [
	"positive_update",
	"positive_call_request",
	"positive_options",
	"just_curious",
	"think_later",
	"marketing_opt_out",
] as const satisfies readonly (keyof CampaignResponseRoutes)[];
const isOptOut = (text: string) =>
	/\b(stop|unsubscribe|opt[ -]?out|do not contact|don['’]t contact|non contattatemi|non contattarmi|non mi interessa)\b/i.test(
		text.normalize("NFKC").replace(/\s+/gu, " "),
	);

// Rebuild the exact allowed runtime from the approved definition and route
// labels. Indexing is across all buttons, including non-interactive links.
const matchesRuntime = (
	input: CampaignDraftInput,
	runtime: CampaignTemplateBinding["runtimeComponents"],
	image: boolean,
	buttons: z.infer<typeof buttonDefinition>[],
) => {
	const expected: TemplateComponent[] = [];
	if (image) {
		const verified = input.verifiedHeaderImage;
		if (!verified?.link || verified.workspaceId !== input.workspaceId)
			return false;
		expected.push({
			type: "header",
			parameters: [{ type: "image", image: { link: verified.link } }],
		});
	}
	const routes = campaignResponseRoutesSchema.safeParse(
		input.metadata?.responseRoutes ?? {},
	);
	if (!routes.success) return false;
	const expectedRoutes: CampaignResponseRoutes = {};
	for (const [index, button] of buttons.entries()) {
		if (button.type.toUpperCase() !== "QUICK_REPLY") continue;
		const label = button.text;
		if (!input.channelId || !label) return false;
		const payload = replyIds.find((id) => routes.data[id]?.label === label);
		if (
			!payload ||
			expectedRoutes[payload] ||
			(isOptOut(label) && payload !== "marketing_opt_out")
		)
			return false;
		expectedRoutes[payload] = {
			label,
			actions:
				payload === "marketing_opt_out"
					? [{ type: "record_opt_out", reason: "marketing_button" }]
					: [{ type: "open_conversation", queue: "sales" }],
		};
		expected.push({
			type: "button",
			sub_type: "quick_reply",
			index,
			parameters: [{ type: "payload", payload }],
		});
	}
	return (
		isDeepStrictEqual(runtime ?? [], expected) &&
		isDeepStrictEqual(input.metadata?.responseRoutes ?? {}, expectedRoutes)
	);
};

// Never infer slots from preview or derived variables.
const matchesComponents = (
	components: z.infer<typeof definitions>,
	input: CampaignDraftInput,
	binding?: CampaignTemplateBinding,
) => {
	const seen = new Set<string>();
	let image = false;
	let buttons: z.infer<typeof buttonDefinition>[] = [];
	for (const component of components) {
		const type = component.type.toUpperCase();
		if (seen.has(type) || (type !== "BUTTONS" && component.buttons))
			return false;
		seen.add(type);
		switch (type) {
			case "BODY":
				if (!matchesBody(component.text, binding)) return false;
				break;
			case "HEADER":
				image = component.format?.toUpperCase() === "IMAGE";
				if (image && component.text) return false;
				if (
					!image &&
					(component.format?.toUpperCase() !== "TEXT" ||
						!isStatic(component.text))
				)
					return false;
				break;
			case "FOOTER":
				if (!isStatic(component.text)) return false;
				break;
			case "BUTTONS":
				if (
					!component.buttons?.length ||
					component.buttons.length > 10 ||
					new Set(component.buttons.map((b) => b.text)).size !==
						component.buttons.length ||
					!component.buttons.every(isStaticButton)
				)
					return false;
				buttons = component.buttons;
				break;
			default:
				return false;
		}
	}
	return (
		seen.has("BODY") &&
		matchesRuntime(input, binding?.runtimeComponents, image, buttons)
	);
};

export const resolveCampaignDraft = async (
	admin: SupabaseClient<Database>,
	input: CampaignDraftInput,
) => {
	if (input.sendStartAt != null)
		throw new Error("campaign_schedule_not_allowed");
	const binding = campaignTemplateBindingSchema
		.optional()
		.parse(input.metadata?.templateBinding);
	const templateId = input.templateId ?? binding?.templateId ?? null;
	const senders = await listCampaignCatalogFromSupabase(
		admin,
		input.workspaceId,
		templateId,
	);
	const sender =
		input.channelId === undefined && senders.length === 1
			? senders[0]
			: senders.find((s) => s.id === input.channelId);
	if (!sender) throw new Error("campaign_sender_unavailable");
	// Non-GUI callers can still store an inert, unbound text idea, never
	// substitute a template by name or infer an audience for it.
	if (
		templateId === null &&
		!binding &&
		input.selectionToken === undefined &&
		!input.metadata?.responseRoutes
	)
		return { channelId: sender.id, template: null };
	const template = sender.templates.find((t) => t.id === templateId);
	if (
		!template ||
		(template.category !== "marketing" && template.category !== "utility") ||
		(binding &&
			(binding.locale !== template.locale ||
				(binding.templateId && binding.templateId !== template.id) ||
				(binding.templateName && binding.templateName !== template.name)))
	) {
		throw new Error("campaign_template_unavailable");
	}
	// A channel plus binding is the GUI contract. The separate v1 broadcasts
	// API may still store an inert template id alone, without a GUI selection.
	if (
		((input.channelId !== undefined && binding) ||
			input.selectionToken !== undefined) &&
		(!input.channelId || input.selectionToken !== template.selectionToken)
	)
		throw new Error("campaign_selection_stale");
	if (!matchesComponents(template.components, input, binding))
		throw new Error("campaign_template_components_invalid");
	return { channelId: sender.id, template };
};
