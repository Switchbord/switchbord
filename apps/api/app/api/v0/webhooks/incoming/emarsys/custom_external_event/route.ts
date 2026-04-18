import { handleEmarsysWebhook } from "@/lib/emarsys-webhook";

export const POST = async (request: Request) => {
	const workspaceId = new URL(request.url).searchParams.get("w");
	if (!workspaceId) {
		return Response.json({ error: "missing workspace id" }, { status: 400 });
	}
	return handleEmarsysWebhook(request, workspaceId);
};
