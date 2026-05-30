import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";

const audienceCountSchema = z.object({
	tagIds: z.array(z.string().min(1)).max(50).optional(),
});

/**
 * POST /api/campaigns/audience-count
 * Returns the number of contacts matching the given tag filters.
 * workspaceId is resolved from the authenticated session.
 */
export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const raw = await request.json().catch(() => ({}));
		const payload = audienceCountSchema.parse(raw);

		const admin = createAdminClient();

		let count: number;

		if (!payload.tagIds || payload.tagIds.length === 0) {
			// No tags filter — count all contacts in workspace
			const result = await admin
				.from("contacts")
				.select("id", { count: "exact", head: true })
				.eq("workspace_id", workspaceId);

			if (result.error) {
				throw new Error(`audience-count: ${result.error.message}`);
			}

			count = result.count ?? 0;
		} else {
			// Count contacts that have ANY of the specified tags via contact_tag_links
			const linksResult = await admin
				.from("contact_tag_links")
				.select("contact_id")
				.in("tag_id", payload.tagIds);

			if (linksResult.error) {
				throw new Error(`audience-count: ${linksResult.error.message}`);
			}

			const contactIds = [
				...new Set(
					(linksResult.data ?? []).map(
						(link: { contact_id: string }) => link.contact_id,
					),
				),
			];

			if (contactIds.length === 0) {
				count = 0;
			} else {
				// Verify contacts belong to workspace
				const contactsResult = await admin
					.from("contacts")
					.select("id", { count: "exact", head: true })
					.eq("workspace_id", workspaceId)
					.in("id", contactIds);

				if (contactsResult.error) {
					throw new Error(`audience-count: ${contactsResult.error.message}`);
				}

				count = contactsResult.count ?? 0;
			}
		}

		return NextResponse.json({ count });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (error instanceof z.ZodError) {
			return NextResponse.json(
				{ error: "validation_error", issues: error.issues },
				{ status: 400 },
			);
		}
		captureException(error);
		return NextResponse.json(
			{
				error: "audience_count_failed",
				detail: error instanceof Error ? error.message : "unknown",
			},
			{ status: 500 },
		);
	}
};
