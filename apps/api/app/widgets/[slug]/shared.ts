import {
	loadPublicWidget,
	resolveRequestOrigin,
} from "../../api/v1/widgets/[slug]/shared";

export const widgetHtmlResponse = (
	html: string,
	init?: ResponseInit,
	options: { readonly directChat?: boolean } = {},
) =>
	new Response(html, {
		...init,
		headers: {
			"cache-control": "no-store",
			"content-security-policy": `default-src 'none'; connect-src 'self'; img-src https: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; font-src 'none'; frame-ancestors ${options.directChat ? "'none'" : "*"}; base-uri 'none'; form-action 'none'`,
			"content-type": "text/html; charset=utf-8",
			"referrer-policy": "strict-origin-when-cross-origin",
			"x-content-type-options": "nosniff",
			...(init?.headers ?? {}),
		},
	});

export const widgetScriptResponse = (script: string) =>
	new Response(script, {
		headers: {
			"cache-control": "public, max-age=300, stale-while-revalidate=86400",
			"content-type": "text/javascript; charset=utf-8",
			"x-content-type-options": "nosniff",
		},
	});

export const escapeHtml = (value: unknown) =>
	String(value ?? "")
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");

export const escapeScriptString = (value: string) =>
	JSON.stringify(value)
		.replaceAll("</", "<\\/")
		.replaceAll("\u2028", "\\u2028")
		.replaceAll("\u2029", "\\u2029");

export const resolveWidgetBaseUrl = (request: Request) => {
	const url = new URL(request.url);
	return url.origin;
};

export const loadEmbeddableWidget = async (request: Request, slug: string) => {
	const loaded = await loadPublicWidget(request, slug, {
		allowMissingOrigin: true,
	});
	return loaded;
};

export const getWidgetRequestOrigin = resolveRequestOrigin;

type JsonRecord = Record<string, unknown>;

const asRecord = (value: unknown): JsonRecord =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as JsonRecord)
		: {};

export const getWidgetDisplay = (widget: {
	readonly displayName: string;
	readonly websiteWidget?: {
		readonly slug: string;
		readonly theme?: unknown;
		readonly settings?: unknown;
	};
}) => {
	const theme = asRecord(widget.websiteWidget?.theme);
	const settings = asRecord(widget.websiteWidget?.settings);
	const title =
		typeof settings.title === "string" && settings.title.trim()
			? settings.title.trim()
			: typeof settings.widgetTitle === "string" && settings.widgetTitle.trim()
				? settings.widgetTitle.trim()
				: "Switchbord support";
	const welcomeMessage =
		typeof settings.welcomeMessage === "string" &&
		settings.welcomeMessage.trim()
			? settings.welcomeMessage.trim()
			: "How can we help?";
	const accent =
		typeof theme.accent === "string" && /^#[0-9a-f]{6}$/i.test(theme.accent)
			? theme.accent
			: "#059669";
	const position = theme.position === "left" ? "left" : "right";
	return { title, welcomeMessage, accent, position };
};
