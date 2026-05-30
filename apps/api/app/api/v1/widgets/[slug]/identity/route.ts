import {
	readWorkspaceSecret,
	updateWebsiteWidgetVisitorIdentityForWorkspace,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { z } from "zod";
import { loadPublicWidget, widgetJson } from "../shared";
import {
	type VerifiedWidgetIdentity,
	verifyWidgetIdentityToken,
} from "./verify";

const boundedAttributes = z
	.record(z.string().trim().min(1).max(80), z.unknown())
	.optional();

const identitySchema = z.object({
	action: z.enum(["setVisitor", "setAttributes", "login", "logout"]),
	sessionId: z.string().trim().uuid(),
	sessionToken: z.string().trim().min(20).max(256).optional(),
	anonymousId: z.string().trim().min(1).max(160).optional(),
	visitor: z
		.object({
			anonymousId: z.string().trim().min(1).max(160).optional(),
			name: z.string().trim().min(1).max(160).optional(),
			email: z.string().trim().email().max(320).optional(),
		})
		.optional(),
	attributes: boundedAttributes,
	token: z.string().trim().min(20).max(4096).optional(),
});

const readSessionToken = (request: Request, parsedToken?: string) => {
	const auth = request.headers.get("authorization");
	if (auth?.toLowerCase().startsWith("bearer ")) {
		return auth.slice("bearer ".length).trim();
	}
	return (
		request.headers.get("x-switchbord-session-token")?.trim() || parsedToken
	);
};

const getIdentityConfig = (widget: {
	readonly websiteWidget?: {
		readonly identityMode?: "off" | "signed_hmac" | "signed_jwt";
		readonly identityRequired?: boolean;
		readonly identityIssuer?: string;
		readonly identityAudience?: string;
		readonly identityTokenTtlSeconds?: number;
	};
}) => {
	const config = widget.websiteWidget;
	return {
		mode: config?.identityMode ?? "off",
		required: config?.identityRequired === true,
		issuer: config?.identityIssuer,
		audience: config?.identityAudience,
		ttl: config?.identityTokenTtlSeconds ?? 900,
	};
};

export const POST = async (
	request: Request,
	{ params }: { params: Promise<{ slug: string }> },
) => {
	const { slug } = await params;
	const loaded = await loadPublicWidget(request, slug);
	if (!loaded.ok) return loaded.response;

	const parsed = identitySchema.safeParse(
		await request.json().catch(() => ({})),
	);
	if (!parsed.success)
		return widgetJson({ error: "invalid_body" }, { status: 400 });
	const sessionToken = readSessionToken(request, parsed.data.sessionToken);
	if (!sessionToken)
		return widgetJson({ error: "session_required" }, { status: 400 });

	const identityConfig = getIdentityConfig(loaded.widget);
	try {
		let verifiedIdentity: VerifiedWidgetIdentity | undefined;
		if (parsed.data.action === "login") {
			if (!parsed.data.token) {
				return widgetJson(
					{ error: "identity_token_required" },
					{ status: 400 },
				);
			}
			if (identityConfig.mode === "off") {
				return widgetJson({ error: "identity_disabled" }, { status: 400 });
			}
			const secret = await readWorkspaceSecret({
				workspaceId: loaded.workspaceId,
				kind: "widget-identity-secret",
			});
			if (!secret) {
				return widgetJson(
					{ error: "identity_secret_missing" },
					{ status: 503 },
				);
			}
			verifiedIdentity = verifyWidgetIdentityToken({
				token: parsed.data.token,
				secret,
				slug,
				channelId: loaded.widget.id,
				workspaceId: loaded.workspaceId,
				issuer: identityConfig.issuer,
				audience: identityConfig.audience,
				maxTtlSeconds: identityConfig.ttl,
			});
		}

		const result = await updateWebsiteWidgetVisitorIdentityForWorkspace({
			workspaceId: loaded.workspaceId,
			channelId: loaded.widget.id,
			sessionId: parsed.data.sessionId,
			sessionToken,
			action: parsed.data.action,
			anonymousId: parsed.data.visitor?.anonymousId ?? parsed.data.anonymousId,
			displayName: parsed.data.visitor?.name,
			email: parsed.data.visitor?.email,
			attributes: parsed.data.attributes,
			verifiedIdentity,
		});
		if (!result)
			return widgetJson({ error: "session_not_found" }, { status: 404 });
		return widgetJson({ data: result });
	} catch (error) {
		const message = error instanceof Error ? error.message : "identity_failed";
		if (message.startsWith("identity_")) {
			return widgetJson({ error: message }, { status: 401 });
		}
		captureException(error);
		return widgetJson({ error: "identity_failed" }, { status: 500 });
	}
};
