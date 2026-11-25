import {
	importMetaPhoneNumberForWorkspace,
	listMetaPhoneNumbersForWorkspace,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import {
	autoRegisterChannel,
	type ImportRegistrationOutcome,
} from "@/lib/meta-phone-registration";
import { requireChannelConfigAccess } from "@/lib/settings-auth";
import { metaPhoneNumberImportSchema } from "@/lib/settings-schemas";

/** Registration is advisory here: it can never fail the import. */
const autoRegisterSafely = async (
	input: Parameters<typeof autoRegisterChannel>[0],
): Promise<ImportRegistrationOutcome> => {
	try {
		return await autoRegisterChannel(input);
	} catch (error) {
		captureException(error, {
			area: "meta_phone_registration",
			stage: "import_auto_register",
		});
		return { status: "failed", error: "registration_action_failed" };
	}
};

const mapSettingsError = (error: unknown, fallback: string) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	const message = error instanceof Error ? error.message : fallback;
	const status =
		message === "waba_id_required" ||
		message === "meta_access_token_required" ||
		message === "vault_secret_missing" ||
		message.startsWith("vault_")
			? 412
			: message === "meta_phone_number_not_found"
				? 404
				: 400;
	return NextResponse.json({ error: message }, { status });
};

export const GET = async (request: Request): Promise<NextResponse> => {
	try {
		const { workspaceId } = await requireChannelConfigAccess();
		const url = new URL(request.url);
		const wabaId = url.searchParams.get("wabaId")?.trim() || undefined;
		const result = await listMetaPhoneNumbersForWorkspace({
			workspaceId,
			wabaId,
		});
		return NextResponse.json(result);
	} catch (error) {
		return mapSettingsError(error, "meta_phone_numbers_list_failed");
	}
};

export const POST = async (request: Request): Promise<NextResponse> => {
	try {
		const { workspaceId, userId } = await requireChannelConfigAccess();
		const payload = metaPhoneNumberImportSchema.parse(await request.json());
		const result = await importMetaPhoneNumberForWorkspace({
			...payload,
			workspaceId,
		});
		// BORD-1133: a newly imported channel gets one best-effort, guarded
		// registration attempt. An already-imported channel is left alone.
		const registration: ImportRegistrationOutcome = result.imported
			? await autoRegisterSafely({
					workspaceId,
					userId,
					channelId: result.channel?.id,
					source: "import",
				})
			: { status: "skipped", reason: "not_imported" };
		return NextResponse.json(
			{ ...result, registration },
			{ status: result.imported ? 201 : 200 },
		);
	} catch (error) {
		return mapSettingsError(error, "meta_phone_number_import_failed");
	}
};
