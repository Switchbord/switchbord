import { processInboundWebhook } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";

export const POST = async (
	request: Request,
	{ params }: { params: Promise<{ slug: string }> },
) => {
	const { slug } = await params;
	const requestUrl = new URL(request.url);
	if (requestUrl.searchParams.has("secret")) {
		return NextResponse.json(
			{ error: "query_secret_not_allowed" },
			{ status: 400 },
		);
	}
	if (request.headers.has("x-switchbord-webhook-secret")) {
		return NextResponse.json(
			{ error: "deprecated_webhook_secret_header" },
			{ status: 400 },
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
				{
					error: result.run.errorCode ?? "invalid_signature",
					runId: result.run.id,
				},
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
			...(result.workflowRun
				? {
						workflowRunId: result.workflowRun.id,
						workflowRunStatus: result.workflowRun.status,
						workflowStepCount: result.workflowRun.stepCount,
					}
				: {}),
		});
	} catch (error) {
		captureException(error);
		return NextResponse.json(
			{
				error: "inbound_webhook_failed",
				message: error instanceof Error ? error.message : "unknown",
			},
			{ status: 500 },
		);
	}
};
