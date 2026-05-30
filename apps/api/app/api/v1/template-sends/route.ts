import {
	sendTransactionalTemplate,
	TransactionalTemplateSendError,
	validateApiKey,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { secureApiWithWorkspaceLimit, securePublicApi } from "@repo/security";
import { NextResponse } from "next/server";
import { z } from "zod";

const extractBearerToken = (request: Request): string | null => {
	const authHeader = request.headers.get("authorization");
	if (!authHeader?.startsWith("Bearer ")) {
		return null;
	}
	return authHeader.slice(7);
};

const metadataSchema = z
	.record(z.string(), z.unknown())
	.refine((value) => JSON.stringify(value).length <= 8192, {
		message: "metadata must be <= 8KB when JSON encoded",
	})
	.optional();

const bodyVariablesSchema = z.union([
	z.array(z.string().trim().min(1)).max(100),
	z.record(z.string().regex(/^\d+$/), z.string().trim().min(1)),
]);

const buttonUrlVariableSchema = z
	.object({
		index: z.number().int().min(0).max(9),
		text: z.string().trim().min(1).max(2048).optional(),
		suffix: z.string().trim().min(1).max(2048).optional(),
	})
	.refine((value) => Boolean(value.text ?? value.suffix), {
		message: "URL button variable requires text or suffix",
		path: ["text"],
	});

const httpsUrlSchema = z
	.string()
	.trim()
	.url()
	.refine((value) => {
		try {
			return new URL(value).protocol === "https:";
		} catch {
			return false;
		}
	}, "URL must use HTTPS");

const variablesSchema = z
	.object({
		body: bodyVariablesSchema.optional(),
		buttons: z
			.object({
				url: z.array(buttonUrlVariableSchema).max(10).optional(),
			})
			.strict()
			.optional(),
		header: z
			.object({
				document: z
					.object({
						link: httpsUrlSchema,
						filename: z.string().trim().min(1).max(255).optional(),
					})
					.strict()
					.optional(),
				image: z
					.object({
						link: httpsUrlSchema,
					})
					.strict()
					.optional(),
			})
			.strict()
			.refine((value) => !(value.document && value.image), {
				message: "header.document and header.image are mutually exclusive",
			})
			.optional(),
	})
	.strict();

const templateSendSchema = z
	.object({
		templateName: z.string().trim().min(1).max(512),
		templateLocale: z.string().trim().min(1).max(32).optional(),
		recipient: z
			.object({
				phoneE164: z.string().trim().min(5).max(32),
				externalId: z.string().trim().min(1).max(512).optional(),
				name: z.string().trim().min(1).max(512).optional(),
				metadata: metadataSchema,
			})
			.strict(),
		variables: variablesSchema.optional(),
		components: variablesSchema.optional(),
		channelId: z.string().trim().min(1).max(128).optional(),
		clientMessageId: z.string().trim().min(1).max(256).optional(),
		idempotencyKey: z.string().trim().min(1).max(256).optional(),
		metadata: metadataSchema,
	})
	.strict()
	.refine((value) => !(value.variables && value.components), {
		message: "Use either variables or components, not both",
		path: ["variables"],
	});

/**
 * POST /api/v1/template-sends
 * Queue a utility transactional WhatsApp template send to a recipient.
 * Requires a valid API key with 'data_write' scope.
 */
export const POST = async (request: Request) => {
	try {
		await securePublicApi(request);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "API access denied";
		return NextResponse.json({ error: message }, { status: 429 });
	}

	const token = extractBearerToken(request);
	if (!token) {
		return NextResponse.json(
			{ error: "missing_authorization" },
			{ status: 401 },
		);
	}

	let caller: Awaited<ReturnType<typeof validateApiKey>>;
	try {
		caller = await validateApiKey(token);
	} catch (error) {
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
	if (!caller || caller.scope !== "data_write") {
		return NextResponse.json(
			{ error: "invalid_or_insufficient_key" },
			{ status: 403 },
		);
	}

	try {
		await secureApiWithWorkspaceLimit(request, caller.workspaceId, {
			requestsPerMinute: 20,
		});
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Workspace rate limit exceeded";
		return NextResponse.json({ error: message }, { status: 429 });
	}

	try {
		let body: unknown;
		try {
			body = await request.json();
		} catch {
			return NextResponse.json({ error: "invalid_json" }, { status: 400 });
		}

		const parsed = templateSendSchema.safeParse(body);
		if (!parsed.success) {
			return NextResponse.json(
				{ error: "invalid_request", issues: parsed.error.flatten() },
				{ status: 400 },
			);
		}

		const headerIdempotencyKey =
			request.headers.get("idempotency-key")?.trim() || undefined;
		const result = await sendTransactionalTemplate({
			workspaceId: caller.workspaceId,
			templateName: parsed.data.templateName,
			templateLocale: parsed.data.templateLocale,
			recipient: parsed.data.recipient,
			variables: parsed.data.variables,
			components: parsed.data.components,
			channelId: parsed.data.channelId,
			clientMessageId: parsed.data.clientMessageId,
			idempotencyKey: parsed.data.idempotencyKey ?? headerIdempotencyKey,
			metadata: parsed.data.metadata,
			source: "api.template_sends",
			apiKeyId: caller.id,
			apiKeyPrefix: caller.keyPrefix,
		});

		return NextResponse.json(
			{ data: result },
			{ status: result.reused ? 200 : 201 },
		);
	} catch (error) {
		if (error instanceof TransactionalTemplateSendError) {
			return NextResponse.json(
				{ error: error.code, message: error.message },
				{ status: error.status },
			);
		}
		captureException(error);
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "internal_error" },
			{ status: 500 },
		);
	}
};
