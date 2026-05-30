import { updateTemplateOrganization } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireTemplateManagementAccess } from "@/lib/settings-auth";

const organizationSchema = z.object({
	templates: z
		.array(
			z.object({
				id: z.string().uuid(),
				prettyName: z.string().max(120).optional().nullable(),
				workspaceDisplayOrder: z.number().int().min(0).optional().nullable(),
				workspaceHidden: z.boolean().optional(),
			}),
		)
		.max(500),
});

const authError = (err: unknown) => {
	if (err instanceof Error && err.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (err instanceof Error && err.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	return null;
};

export const PATCH = async (request: Request) => {
	try {
		const session = await requireTemplateManagementAccess();
		if (session.role !== "owner" && session.role !== "admin") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		const parsed = organizationSchema.safeParse(
			await request.json().catch(() => ({})),
		);
		if (!parsed.success) {
			return NextResponse.json(
				{
					error: "invalid_payload",
					issues: parsed.error.issues.map((issue) => issue.message),
				},
				{ status: 400 },
			);
		}

		const templates = await updateTemplateOrganization(
			session.workspaceId,
			parsed.data.templates,
		);

		return NextResponse.json({ templates });
	} catch (error) {
		const handled = authError(error);
		if (handled) return handled;
		console.error("[templates/organization] update failed", error);
		captureException(error);
		return NextResponse.json(
			{ error: "template_organization_update_failed" },
			{ status: 500 },
		);
	}
};
