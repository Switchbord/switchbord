import { auth } from "@repo/auth/server";
import { getTemplateComponents } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

export const runtime = "nodejs";

interface RouteContext {
	readonly params: Promise<{ readonly templateId: string }>;
}

// BORD-PERF (BORD-995): the inbox SSR now ships a SLIM template menu (no
// `components` jsonb) to cut the RSC payload. When an operator opens the
// template dialog, the client fetches the full components for that one
// template here. Operator-scoped (any active workspace member), NOT
// template-management — the composer is used by regular operators.
//
// GET /api/inbox/templates/[templateId]/components
//   200 { components: readonly Record<string, unknown>[] }
//   401 unauthenticated · 403 forbidden · 400 invalid_template_id
export const GET = async (_request: Request, context: RouteContext) => {
	try {
		const authState = await auth();
		if (!authState.userId) {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		const access = await resolveOperatorWorkspaceAccessForRequest({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		});
		if (access.status !== "active" || !access.workspace) {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		const { templateId } = await context.params;
		const normalizedId = templateId.trim();
		if (!normalizedId || normalizedId.length > 128) {
			return NextResponse.json(
				{ error: "invalid_template_id" },
				{ status: 400 },
			);
		}

		const components = await getTemplateComponents(
			normalizedId,
			access.workspace.id,
		);
		return NextResponse.json({ components });
	} catch (error) {
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
};
