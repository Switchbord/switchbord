/**
 * BORD-228: API route for retention settings
 *
 * POST /api/settings/retention
 * Updates data_retention_enabled and retention_days on the workspace.
 */

import { createAdminClient, getSettingsOverview } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireCustomerDataAccess } from "@/lib/settings-auth";

export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireCustomerDataAccess();
		const payload = (await request.json()) as {
			dataRetentionEnabled?: boolean;
			retentionDays?: number;
		};

		const update: {
			data_retention_enabled?: boolean;
			retention_days?: number | null;
		} = {};

		if (typeof payload.dataRetentionEnabled === "boolean") {
			update.data_retention_enabled = payload.dataRetentionEnabled;
		}

		if (typeof payload.retentionDays === "number") {
			// Enforce minimum 30 days for safety
			update.retention_days = Math.max(payload.retentionDays, 30);
		} else if (payload.retentionDays === null) {
			// null means keep forever
			update.retention_days = null;
		}

		if (Object.keys(update).length === 0) {
			return NextResponse.json(
				{ error: "no_fields_to_update" },
				{ status: 400 },
			);
		}

		const admin = createAdminClient();
		const { error: updateError } = await admin
			.from("workspaces")
			.update(update)
			.eq("id", workspaceId);

		if (updateError) {
			captureException(updateError);
			return NextResponse.json({ error: updateError.message }, { status: 500 });
		}

		const overview = await getSettingsOverview(workspaceId);
		return NextResponse.json({ overview });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		return NextResponse.json(
			{
				error:
					error instanceof Error
						? error.message
						: "retention_settings_update_failed",
			},
			{ status: 400 },
		);
	}
};
