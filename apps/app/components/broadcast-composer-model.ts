import {
	analyzeVariables,
	type CampaignMetadataV1,
	type CampaignResponseRoutes,
	type CampaignTemplateBinding,
	type CampaignTemplateVariable,
	isCampaignOptOutLabel,
	type Template,
} from "@repo/domain";
import type { TemplateComponent } from "@repo/whatsapp";
import { buildImageHeaderTemplateComponent } from "./template-image-header";

export type Sender = {
	id: string;
	label: string;
	wabaId: string;
	templates: (Template & { readonly selectionToken: string })[];
};

const hasText = (value: unknown): value is string =>
	typeof value === "string" && value.trim().length > 0;

// Sender membership comes from the scoped catalog, never from legacy SSR props.
export function readCatalog({ senders }: { senders: Sender[] }): Sender[] {
	if (
		!Array.isArray(senders) ||
		new Set(senders.map((s) => s.id)).size !== senders.length
	) {
		throw new Error("Invalid senders");
	}
	return senders.map((sender) => {
		if (
			![sender.id, sender.label, sender.wabaId].every(hasText) ||
			!Array.isArray(sender.templates)
		) {
			throw new Error("Invalid sender");
		}
		const templates = sender.templates.filter(
			(t) => t.status === "approved" && !t.workspaceHidden,
		);
		if (
			new Set(templates.map((t) => t.id)).size !== templates.length ||
			templates.some(
				(t) =>
					![t.id, t.name, t.locale, t.category, t.selectionToken].every(
						hasText,
					),
			)
		) {
			throw new Error("Invalid template identity");
		}
		return { ...sender, templates };
	});
}

type TemplateButton = {
	index: number;
	text: string;
	type: "QUICK_REPLY" | "URL" | "PHONE_NUMBER";
	destination?: string;
};
export type MessageLayout = {
	body: string;
	positions: number[];
	image: boolean;
	header?: string;
	footer?: string;
	buttons: TemplateButton[];
};

const staticText = (value: unknown): value is string =>
	hasText(value) && !/[{}]/.test(value);
const upper = (value: unknown) =>
	typeof value === "string" ? value.toUpperCase() : "";

/** Parse approved components, not derived template.variables, preview or approval samples. */
export function inspectTemplate(template: Template): MessageLayout | string {
	if (template.category !== "utility" && template.category !== "marketing") {
		return "Choose a marketing or utility template.";
	}
	const parts = template.components;
	if (!Array.isArray(parts))
		return "This template has no message components. Choose another template.";
	const seen = new Set<string>();
	const layout: MessageLayout = {
		body: "",
		image: false,
		positions: [],
		buttons: [],
	};
	for (const part of parts) {
		const kind = upper(part?.type);
		if (seen.has(kind))
			return "This template has duplicate components. Choose another template.";
		seen.add(kind);
		switch (kind) {
			case "BODY": {
				if (!hasText(part.text)) return "This template has no body text.";
				const body = part.text.replace(/\{\{\s*([1-9]\d*)\s*\}\}/g, "{{$1}}");
				const { positional, hasGaps } = analyzeVariables(body, "POSITIONAL");
				if (hasGaps || /[{}]/.test(body.replace(/\{\{[1-9]\d*\}\}/g, ""))) {
					return "Only numbered body variables in sequence from {{1}} are supported.";
				}
				layout.positions = positional;
				layout.body = body;
				break;
			}
			case "HEADER":
				if (upper(part.format) === "IMAGE" && !part.text) layout.image = true;
				else if (upper(part.format) === "TEXT" && staticText(part.text))
					layout.header = part.text;
				else return "Choose a template with a static text or image header.";
				break;
			case "FOOTER":
				if (!staticText(part.text))
					return "Only templates with static footer text are supported.";
				layout.footer = part.text;
				break;
			case "BUTTONS":
				if (
					!Array.isArray(part.buttons) ||
					!part.buttons.length ||
					part.buttons.length > 10
				) {
					return "This template has an invalid button list.";
				}
				for (const [index, button] of part.buttons.entries()) {
					const type = upper(button?.type);
					if (
						!staticText(button?.text) ||
						layout.buttons.some((b) => b.text === button.text)
					) {
						return "Choose a template with distinct, static button labels.";
					}
					let destination: string | undefined;
					if (type === "URL") {
						if (
							!staticText(button.url) ||
							!/^https?:\/\//i.test(button.url) ||
							!URL.canParse(button.url) ||
							/%7[bd]/i.test(button.url)
						) {
							return "Dynamic or missing button links are not supported. Choose a static link.";
						}
						destination = button.url;
					} else if (type === "PHONE_NUMBER") {
						if (!staticText(button.phone_number))
							return "Choose a template with a static phone number.";
						destination = button.phone_number;
					} else if (type !== "QUICK_REPLY") {
						return "Only quick replies, static links and phone buttons are supported.";
					}
					layout.buttons.push({ index, text: button.text, type, destination });
				}
				break;
			default:
				return "This template uses an unsupported component. Choose a simpler template.";
		}
	}
	const replies = layout.buttons.filter(
		(button) => button.type === "QUICK_REPLY",
	);
	if (
		replies.length > Object.keys(replyLabels).length ||
		replies.some(
			({ text }) => ambiguousStopButton(text) && !isStopButton(text),
		) ||
		replies.filter((button) => isStopButton(button.text)).length > 1
	)
		return "These buttons cannot each use a distinct reply route. Choose a simpler template.";
	return layout.body ? layout : "This template has no body text.";
}

export const sourceLabels = {
	"contact.first_name": "First name",
	"contact.name": "Full name",
	literal: "Fixed text",
} satisfies Record<CampaignTemplateVariable["source"], string>;

// These are both WhatsApp quick-reply payloads AND keys accepted by the route executor.
export const replyLabels = {
	positive_update: "Updates · Open in Sales",
	positive_call_request: "Call request · Open in Sales",
	positive_options: "More options · Open in Sales",
	just_curious: "General interest · Open in Sales",
	think_later: "Later · Open in Sales",
	marketing_opt_out: "Record marketing opt-out",
} satisfies Partial<Record<keyof CampaignResponseRoutes, string>>;
export type ReplyId = keyof typeof replyLabels;
export type MessageInputs = {
	imageUrl?: string;
	bindings: Record<
		number,
		{ source: CampaignTemplateVariable["source"]; text: string }
	>;
	replies: Record<number, ReplyId>;
};

const ambiguousStopButton = (text: string) =>
	/\b(stop|unsubscribe|opt[ -]?out|do not contact|don['’]t contact|non contattatemi|non contattarmi|non mi interessa)\b/i.test(
		text,
	);
export const isStopButton = (text: string) => isCampaignOptOutLabel(text);

export function prepareMessage(
	template: Template,
	layout: MessageLayout,
	inputs: MessageInputs,
): Pick<CampaignMetadataV1, "templateBinding" | "responseRoutes"> | string {
	const runtimeComponents: TemplateComponent[] = [];
	if (layout.image) {
		if (!hasText(inputs.imageUrl))
			return "Choose a workspace JPEG or PNG for the header.";
		runtimeComponents.push(
			buildImageHeaderTemplateComponent({
				kind: "link",
				link: inputs.imageUrl,
			}),
		);
	}
	const variables: CampaignTemplateVariable[] = [];
	for (const position of layout.positions) {
		const binding = inputs.bindings[position];
		if (!binding) return `Choose a source for {{${position}}}.`;
		const { source } = binding;
		const text = binding.text.trim();
		if (source === "literal" && !text)
			return `Enter the text for {{${position}}}.`;
		if (/[{}\r\n\t]| {5}|\$[&$'`]/.test(text))
			return `Use plain text without placeholders or extra whitespace for {{${position}}}.`;
		variables.push({
			component: "body",
			index: position - 1,
			source,
			...(source === "literal"
				? { value: text }
				: text
					? { fallback: text }
					: {}),
		});
	}
	const responseRoutes: CampaignResponseRoutes = {};
	for (const { index, text, type } of layout.buttons) {
		if (type !== "QUICK_REPLY") continue;
		const payload = inputs.replies[index];
		if (!payload || !Object.hasOwn(replyLabels, payload))
			return `Choose what happens when someone taps “${text}”.`;
		if (isStopButton(text) !== (payload === "marketing_opt_out"))
			return `Use the opt-out route only for an approved stop button.`;
		if (responseRoutes[payload])
			return "Choose a distinct reply route for each button.";
		responseRoutes[payload] = {
			label: text,
			actions:
				payload === "marketing_opt_out"
					? [{ type: "record_opt_out", reason: "marketing_button" }]
					: [{ type: "open_conversation", queue: "sales" }],
		};
		runtimeComponents.push({
			type: "button",
			sub_type: "quick_reply",
			index,
			parameters: [{ type: "payload", payload }],
		});
	}
	const templateBinding: CampaignTemplateBinding = {
		templateId: template.id,
		templateName: template.name,
		locale: template.locale,
		variables,
		...(runtimeComponents.length
			? { runtimeComponents: runtimeComponents.map((c) => ({ ...c })) }
			: {}),
	};
	return {
		templateBinding,
		...(Object.keys(responseRoutes).length ? { responseRoutes } : {}),
	};
}
