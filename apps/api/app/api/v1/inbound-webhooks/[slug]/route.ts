import { processInboundWebhook } from "@repo/database";
import { NextResponse } from "next/server";

const secretFromRequest = (request: Request): string | null =>
	request.headers.get("x-switchbord-webhook-secret");

export const POST = async (
	request: Request,
	{ params }: { params: Promise<{ slug: string }> },
) => {
	const { slug } = await params;
	const secret = secretFromRequest(request);
	if (!secret) {
		return NextResponse.json(
			{ error: "missing_webhook_secret" },
			{ status: 401 },
		);
	}

	const rawBody = await request.text();
	const idempotencyKey =
		request.headers.get("idempotency-key") ??
		request.headers.get("x-idempotency-key") ??
		undefined;

	try {
		const result = await processInboundWebhook({
			slug,
			rawBody,
			headers: request.headers,
			secret,
			idempotencyKey,
		});

		if (!result) {
			return NextResponse.json(
				{ error: "webhook_not_found_or_disabled" },
				{ status: 404 },
			);
		}

		if (!result.run.signatureValid) {
			return NextResponse.json(
				{ error: "invalid_signature", runId: result.run.id },
				{ status: 401 },
			);
		}

		if (result.status === "failed") {
			return NextResponse.json(
				{
					error: result.run.errorCode ?? "webhook_processing_failed",
					message: result.run.errorMessage,
					runId: result.run.id,
				},
				{ status: 422 },
			);
		}

		return NextResponse.json({
			status: result.status,
			runId: result.run.id,
			dryRun: result.config.dryRun,
		});
	} catch (error) {
		return NextResponse.json(
			{
				error: "inbound_webhook_failed",
				message: error instanceof Error ? error.message : "unknown",
			},
			{ status: 500 },
		);
	}
};
