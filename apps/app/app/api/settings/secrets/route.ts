import {
	getSettingsOverview,
	readDiscoverySignerPreview,
	savePairedDiscoveryToken,
	updateWorkspaceSecrets,
} from "@repo/database";
import { NextResponse } from "next/server";
import { requireChannelConfigAccess } from "@/lib/settings-auth";
import { settingsAuthErrorResponse } from "@/lib/settings-auth-errors";
import { workspaceSecretUpdateSchema } from "@/lib/settings-schemas";

const privateCacheControl = "private, no-store";

const pairErrorResponse = (error: unknown) => {
	if (!(error instanceof Error)) return null;
	switch (error.message) {
		case "discovery_signer_changed":
		case "discovery_credentials_changed":
			return NextResponse.json({ error: error.message }, { status: 409 });
		case "discovery_pair_store_unavailable":
			return NextResponse.json(
				{ error: "discovery_pair_store_unavailable" },
				{ status: 503 },
			);
		default:
			return null;
	}
};

const workspaceChanged = () =>
	NextResponse.json(
		{ error: "discovery_workspace_changed" },
		{ status: 412, headers: { "Cache-Control": privateCacheControl } },
	);

export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await requireChannelConfigAccess({
			existingMembershipOnly: true,
		});
		// The dialog's workspace is a precondition, never a workspace selector.
		const expected = new URL(request.url).searchParams.getAll(
			"expectedWorkspaceId",
		);
		if (expected.length !== 1 || expected[0] !== workspaceId)
			return workspaceChanged();
		const preview = await readDiscoverySignerPreview(workspaceId);
		return NextResponse.json(
			{
				workspaceId,
				discoverySigner: preview
					? { maskedHint: preview.maskedHint, revision: preview.revision }
					: null,
			},
			{ headers: { "Cache-Control": privateCacheControl } },
		);
	} catch (error) {
		const response =
			settingsAuthErrorResponse(error) ??
			pairErrorResponse(error) ??
			NextResponse.json(
				{ error: "discovery_signer_preview_failed" },
				{ status: 500 },
			);
		response.headers.set("Cache-Control", privateCacheControl);
		return response;
	}
};

export const POST = async (request: Request) => {
	try {
		// Saving credentials is not an invitation-acceptance action. Authorize
		// before parsing either an ordinary save or an explicit pairing request.
		const { userId, workspaceId } = await requireChannelConfigAccess({
			existingMembershipOnly: true,
		});
		const payload = workspaceSecretUpdateSchema.parse(await request.json());
		if (payload.discoverySignerRevision !== undefined) {
			if (payload.expectedWorkspaceId !== workspaceId)
				return workspaceChanged();
			try {
				await savePairedDiscoveryToken({
					workspaceId,
					actorUserId: userId,
					secret: payload.secrets[0].value,
					discoverySignerRevision: payload.discoverySignerRevision,
				});
			} catch (error) {
				const response = pairErrorResponse(error);
				if (response) return response;
				throw error;
			}
			return NextResponse.json({
				overview: await getSettingsOverview(workspaceId),
			});
		}

		const overview = await updateWorkspaceSecrets({
			actorUserId: userId,
			workspaceId,
			secrets: payload.secrets,
		});
		return NextResponse.json({ overview });
	} catch (error) {
		const authResponse = settingsAuthErrorResponse(error);
		if (authResponse) return authResponse;

		if (error instanceof Error && error.message === "supabase_db_url_missing") {
			return NextResponse.json(
				{ error: "workspace_secret_store_unavailable" },
				{ status: 503 },
			);
		}
		return NextResponse.json(
			{ error: "secret_update_failed" },
			{ status: 400 },
		);
	}
};
