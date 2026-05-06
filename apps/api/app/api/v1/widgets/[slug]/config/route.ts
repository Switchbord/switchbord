import { loadPublicWidget, widgetJson } from "../shared";

export const GET = async (
	request: Request,
	{ params }: { params: Promise<{ slug: string }> },
) => {
	const { slug } = await params;
	const loaded = await loadPublicWidget(request, slug);
	if (!loaded.ok) return loaded.response;

	const { widget } = loaded;
	return widgetJson({
		data: {
			channelId: widget.id,
			slug: widget.websiteWidget?.slug,
			displayName: widget.displayName,
			allowedOrigins: widget.websiteWidget?.allowedOrigins ?? [],
			theme: widget.websiteWidget?.theme ?? {},
			settings: widget.websiteWidget?.settings ?? {},
			forms: widget.websiteWidget?.forms ?? {},
		},
	});
};
