import { createHmac, timingSafeEqual } from "node:crypto";

export type VerifiedWidgetIdentity = {
	readonly externalId: string;
	readonly email?: string;
	readonly phone?: string;
	readonly name?: string;
	readonly locale?: string;
	readonly avatarUrl?: string;
	readonly customFields?: Record<string, unknown>;
};

type VerifyInput = {
	readonly token: string;
	readonly secret: string;
	readonly slug: string;
	readonly channelId: string;
	readonly workspaceId: string;
	readonly issuer?: string;
	readonly audience?: string;
	readonly maxTtlSeconds?: number;
	readonly nowSeconds?: number;
};

const decodeBase64Url = (value: string) => {
	try {
		return Buffer.from(value, "base64url").toString("utf8");
	} catch {
		throw new Error("identity_token_invalid");
	}
};

const parseJsonPart = (value: string): Record<string, unknown> => {
	try {
		const parsed = JSON.parse(decodeBase64Url(value));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new Error("identity_token_invalid");
		}
		return parsed as Record<string, unknown>;
	} catch (error) {
		if (error instanceof Error && error.message === "identity_token_invalid") {
			throw error;
		}
		throw new Error("identity_token_invalid");
	}
};

const timingSafeEqualString = (left: string, right: string) => {
	const leftBuffer = Buffer.from(left);
	const rightBuffer = Buffer.from(right);
	if (leftBuffer.length !== rightBuffer.length) return false;
	return timingSafeEqual(leftBuffer, rightBuffer);
};

const getString = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim().length > 0
		? value.trim()
		: undefined;

const getNumber = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) ? value : undefined;

const toCustomFields = (value: unknown): Record<string, unknown> | undefined =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;

const normalizeAudience = (value: unknown): readonly string[] => {
	if (typeof value === "string") return [value];
	if (Array.isArray(value)) {
		return value.filter((item): item is string => typeof item === "string");
	}
	return [];
};

export const verifyWidgetIdentityToken = ({
	token,
	secret,
	slug,
	channelId,
	workspaceId,
	issuer,
	audience,
	maxTtlSeconds = 900,
	nowSeconds = Math.floor(Date.now() / 1000),
}: VerifyInput): VerifiedWidgetIdentity => {
	if (!secret || secret.length < 16) throw new Error("identity_secret_missing");
	const parts = token.split(".");
	if (parts.length !== 3) throw new Error("identity_token_invalid");
	const [encodedHeader, encodedPayload, signature] = parts;
	const header = parseJsonPart(encodedHeader ?? "");
	if (header.alg !== "HS256" || header.typ !== "JWT") {
		throw new Error("identity_token_invalid");
	}
	const expectedSignature = createHmac("sha256", secret)
		.update(`${encodedHeader}.${encodedPayload}`)
		.digest("base64url");
	if (!timingSafeEqualString(signature ?? "", expectedSignature)) {
		throw new Error("identity_signature_invalid");
	}
	const payload = parseJsonPart(encodedPayload ?? "");
	const subject = getString(payload.sub) ?? getString(payload.external_id);
	if (!subject) throw new Error("identity_subject_required");
	const exp = getNumber(payload.exp);
	const iat = getNumber(payload.iat);
	if (!exp || !iat) throw new Error("identity_token_exp_required");
	if (exp <= nowSeconds) throw new Error("identity_token_expired");
	if (iat > nowSeconds + 60) throw new Error("identity_token_invalid");
	if (exp - iat > maxTtlSeconds) throw new Error("identity_token_ttl_exceeded");
	if (issuer && payload.iss !== issuer)
		throw new Error("identity_issuer_mismatch");
	const audiences = normalizeAudience(payload.aud);
	const acceptedAudience = audience ?? slug;
	if (acceptedAudience && !audiences.includes(acceptedAudience)) {
		throw new Error("identity_audience_mismatch");
	}
	const tokenWorkspaceId = getString(payload.workspace_id);
	if (!tokenWorkspaceId) throw new Error("identity_workspace_required");
	if (tokenWorkspaceId !== workspaceId) {
		throw new Error("identity_workspace_mismatch");
	}
	const tokenChannelId = getString(payload.channel_id);
	if (!tokenChannelId) throw new Error("identity_channel_required");
	if (tokenChannelId !== channelId) {
		throw new Error("identity_channel_mismatch");
	}
	return {
		externalId: subject,
		email: getString(payload.email),
		phone: getString(payload.phone) ?? getString(payload.phone_e164),
		name: getString(payload.name),
		locale: getString(payload.locale) ?? getString(payload.language),
		avatarUrl: getString(payload.avatar_url),
		customFields: toCustomFields(payload.custom ?? payload.custom_fields),
	};
};
