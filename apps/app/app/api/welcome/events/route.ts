import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

const bodySchema = z.object({
	step_name: z.string().trim().min(1).max(64),
	metadata: z.record(z.string(), z.unknown()).optional(),
});

export const POST = async (request: Request) => {
	try {
		const { workspaceId, userId } = await requireChannelConfigAccess();
		const parsed = bodySchema.parse(await request.json());

		const admin = createAdminClient();
		const { error } = await (
			admin as unknown as {
				from: (t: string) => {
					insert: (
						row: unknown,
					) => Promise<{ error: { message: string } | null }>;
				};
			}
		)
			.from("onboarding_events")
			.insert({
				workspace_id: workspaceId,
				user_id: userId,
				step_name: parsed.step_name,
				metadata: parsed.metadata ?? {},
			});

		if (error) {
			captureException(error);
			return NextResponse.json(
				{ error: "onboarding_event_insert_failed", detail: error.message },
				{ status: 500 },
			);
		}

		return NextResponse.json({ recorded: true });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		return NextResponse.json(
			{
				error: error instanceof Error ? error.message : "welcome_event_failed",
			},
			{ status: 400 },
		);
	}
};

export const GET = async () => {
	try {
		const { workspaceId, userId } = await requireChannelConfigAccess();
		const admin = createAdminClient();

		const result = await (
			admin as unknown as {
				from: (t: string) => {
					select: (cols: string) => {
						eq: (
							c: string,
							v: string,
						) => {
							eq: (
								c: string,
								v: string,
							) => {
								order: (
									c: string,
									opts: { ascending: boolean },
								) => Promise<{
									data: { step_name: string; completed_at: string }[] | null;
									error: { message: string } | null;
								}>;
							};
						};
					};
				};
			}
		)
			.from("onboarding_events")
			.select("step_name, completed_at")
			.eq("workspace_id", workspaceId)
			.eq("user_id", userId)
			.order("completed_at", { ascending: false });

		return NextResponse.json({
			events: result.data ?? [],
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		return NextResponse.json(
			{
				error: error instanceof Error ? error.message : "welcome_events_failed",
			},
			{ status: 400 },
		);
	}
};
