import { auth } from "@repo/auth/server";
import {
	getConversationById,
	getSettingsOverview,
	readWorkspaceSecret,
} from "@repo/database";
import {
	WILDIX_CLICK_TO_CALL_INTEGRATION_ID,
	WILDIX_WMS_TOKEN_SECRET_KIND,
} from "@repo/domain";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

export const runtime = "nodejs";

type OverviewIntegration = {
	readonly id?: unknown;
	readonly enabled?: unknown;
	readonly endpointUrl?: unknown;
};

type SettingsOverviewWithDeveloper = {
	readonly developer?: {
		readonly integrations?: readonly OverviewIntegration[];
	};
};

type WildixColleague = {
	readonly id?: unknown;
	readonly extension?: unknown;
	readonly email?: unknown;
	readonly name?: unknown;
};

type WildixApiRequest = {
	readonly method: "GET" | "POST";
	readonly baseUrl: string;
	readonly path: string;
	readonly token: string;
	readonly query?: Record<string, string>;
	readonly body?: Record<string, string>;
};

class WildixApiError extends Error {
	constructor(
		message: string,
		readonly statusCode: number,
	) {
		super(message);
	}
}

const originateSchema = z.object({
	conversationId: z.string().trim().min(1).max(128),
	destination: z.string().trim().min(3).max(64),
	displayName: z.string().trim().max(160).optional(),
});

const normalizeEmail = (email: string | null | undefined) =>
	(email ?? "").trim().toLowerCase();

const isPhoneLikeDestination = (value: string) =>
	/^[+0-9().\s-]{3,64}$/.test(value);

const normalizePhoneForComparison = (value: string) =>
	value.trim().replaceAll(/[().\s-]/g, "");

const resolveVisibleConversationDestination = async (input: {
	readonly conversationId: string;
	readonly requestedDestination: string;
	readonly workspaceId: string;
}) => {
	const conversation = await getConversationById(
		input.conversationId,
		input.workspaceId,
	);
	if (!conversation || conversation.isGroup === true) {
		throw new Error("invalid_destination");
	}
	const visiblePhoneNumber = conversation.contact.phoneNumber.trim();
	if (!visiblePhoneNumber || !isPhoneLikeDestination(visiblePhoneNumber)) {
		throw new Error("invalid_destination");
	}
	if (
		normalizePhoneForComparison(visiblePhoneNumber) !==
		normalizePhoneForComparison(input.requestedDestination)
	) {
		throw new Error("invalid_destination");
	}
	return visiblePhoneNumber;
};

const normalizeWildixWmsDomain = (value: string) => {
	const raw = value.trim();
	if (!raw) throw new Error("wildix_disabled");
	const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
	let url: URL;
	try {
		url = new URL(withScheme);
	} catch {
		throw new Error("wildix_disabled");
	}
	if (url.protocol !== "https:" || url.username || url.password) {
		throw new Error("wildix_disabled");
	}
	if (url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
		throw new Error("wildix_disabled");
	}
	const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
	const normalizedHost = hostname.includes(".")
		? hostname
		: `${hostname}.wildixin.com`;
	if (
		!normalizedHost.endsWith(".wildixin.com") ||
		normalizedHost === "wildixin.com" ||
		normalizedHost.includes("..") ||
		!/^[a-z0-9.-]+$/.test(normalizedHost)
	) {
		throw new Error("wildix_disabled");
	}
	return `https://${normalizedHost}`;
};

const getWildixIntegration = (overview: SettingsOverviewWithDeveloper) =>
	overview.developer?.integrations?.find(
		(integration) => integration.id === WILDIX_CLICK_TO_CALL_INTEGRATION_ID,
	) ?? null;

const parseResponseBody = async (response: Response): Promise<unknown> => {
	const text = await response.text();
	if (!text) return null;
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return text;
	}
};

const extractWildixErrorMessage = (body: unknown, statusCode: number) => {
	if (typeof body === "string" && body.trim()) return body.trim();
	if (body && typeof body === "object") {
		const record = body as Record<string, unknown>;
		if (typeof record.message === "string" && record.message.trim()) {
			return record.message.trim();
		}
		if (typeof record.reason === "string" && record.reason.trim()) {
			return record.reason.trim();
		}
	}
	return `Wildix API returned HTTP ${statusCode}`;
};

const wildixFetch = async <T>({
	method,
	baseUrl,
	path,
	token,
	query,
	body,
}: WildixApiRequest): Promise<T> => {
	const url = new URL(path, baseUrl);
	for (const [key, value] of Object.entries(query ?? {})) {
		url.searchParams.append(key, value);
	}
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 10_000);
	try {
		const headers: Record<string, string> = {
			Authorization: token.toLowerCase().startsWith("bearer ")
				? token
				: `Bearer ${token}`,
		};
		if (body) headers["Content-Type"] = "application/json";
		const response = await fetch(url.toString(), {
			method,
			headers,
			body: body ? JSON.stringify(body) : undefined,
			signal: controller.signal,
		});
		const parsed = await parseResponseBody(response);
		if (!response.ok) {
			throw new WildixApiError(
				extractWildixErrorMessage(parsed, response.status),
				response.status,
			);
		}
		return (parsed ?? {}) as T;
	} catch (error) {
		if (error instanceof WildixApiError) throw error;
		if (error instanceof Error && error.name === "AbortError") {
			throw new WildixApiError("Wildix API request timed out", 504);
		}
		throw new WildixApiError("Wildix API request failed", 502);
	} finally {
		clearTimeout(timeout);
	}
};

const fetchColleaguesByEmail = async (input: {
	readonly baseUrl: string;
	readonly token: string;
	readonly email: string;
}) => {
	const response = await wildixFetch<{
		readonly type?: string;
		readonly reason?: string;
		readonly result?: { readonly records?: readonly WildixColleague[] };
	}>({
		method: "GET",
		baseUrl: input.baseUrl,
		path: "/api/v1/PBX/Colleagues",
		token: input.token,
		query: {
			"filter[email][]": input.email,
			fields: "id,extension,email,name",
			count: "10",
		},
	});
	if (response.type === "error") {
		throw new WildixApiError(
			response.reason ?? "Wildix colleague lookup failed",
			400,
		);
	}
	const exactMatches = (response.result?.records ?? []).filter(
		(record) => normalizeEmail(String(record.email ?? "")) === input.email,
	);
	const deduped = new Map<string, WildixColleague>();
	for (const record of exactMatches) {
		const extension = String(record.extension ?? "").trim();
		const id = String(record.id ?? "").trim();
		const key = extension
			? `extension:${extension}`
			: id
				? `id:${id}`
				: JSON.stringify(record);
		if (!deduped.has(key)) deduped.set(key, record);
	}
	return Array.from(deduped.values());
};

const resolveWildixExtension = async (input: {
	readonly baseUrl: string;
	readonly token: string;
	readonly userEmail: string;
}) => {
	const email = normalizeEmail(input.userEmail);
	if (!email) throw new Error("wildix_identity_not_found");
	const colleagues = await fetchColleaguesByEmail({
		baseUrl: input.baseUrl,
		token: input.token,
		email,
	});
	if (colleagues.length === 0) throw new Error("wildix_identity_not_found");
	if (colleagues.length > 1) throw new Error("wildix_identity_ambiguous");
	const extension = String(colleagues[0]?.extension ?? "").trim();
	if (!extension) throw new Error("wildix_identity_not_found");
	return extension;
};

const errorResponse = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (error instanceof Error && error.message === "wildix_disabled") {
		return NextResponse.json({ error: "wildix_disabled" }, { status: 403 });
	}
	if (error instanceof Error && error.message === "invalid_destination") {
		return NextResponse.json({ error: "invalid_destination" }, { status: 400 });
	}
	if (
		error instanceof Error &&
		(error.message === "wildix_identity_not_found" ||
			error.message === "wildix_identity_ambiguous")
	) {
		return NextResponse.json({ error: error.message }, { status: 400 });
	}
	if (error instanceof WildixApiError) {
		if (error.statusCode === 401 || error.statusCode === 403) {
			return NextResponse.json(
				{ error: "wildix_auth_failed" },
				{ status: 503 },
			);
		}
		if (error.statusCode === 504) {
			return NextResponse.json({ error: "wildix_timeout" }, { status: 504 });
		}
		return NextResponse.json({ error: "wildix_error" }, { status: 502 });
	}
	if (error instanceof z.ZodError) {
		return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
	}
	return NextResponse.json({ error: "wildix_call_failed" }, { status: 400 });
};

export const POST = async (request: Request) => {
	try {
		const authState = await auth();
		if (!authState.userId) throw new Error("unauthenticated");
		const access = await resolveOperatorWorkspaceAccessForRequest({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
			request,
			userMetadata: authState.user?.user_metadata as
				| Record<string, unknown>
				| undefined,
		});
		if (access.status !== "active" || !access.workspace?.id) {
			throw new Error("forbidden");
		}
		const payload = originateSchema.parse(await request.json());
		const operatorEmail = authState.user?.email?.trim();
		if (!operatorEmail || !authState.user?.email_confirmed_at) {
			throw new Error("wildix_identity_not_found");
		}
		if (!isPhoneLikeDestination(payload.destination)) {
			throw new Error("invalid_destination");
		}
		const overview = (await getSettingsOverview(
			access.workspace.id,
		)) as SettingsOverviewWithDeveloper;
		const integration = getWildixIntegration(overview);
		if (
			integration?.enabled !== true ||
			typeof integration.endpointUrl !== "string" ||
			!integration.endpointUrl.trim()
		) {
			throw new Error("wildix_disabled");
		}
		const baseUrl = normalizeWildixWmsDomain(integration.endpointUrl);
		const destination = await resolveVisibleConversationDestination({
			conversationId: payload.conversationId,
			requestedDestination: payload.destination,
			workspaceId: access.workspace.id,
		});
		const token = await readWorkspaceSecret({
			workspaceId: access.workspace.id,
			kind: WILDIX_WMS_TOKEN_SECRET_KIND,
		});
		if (!token) throw new Error("wildix_disabled");
		const extension = await resolveWildixExtension({
			baseUrl,
			token,
			userEmail: operatorEmail,
		});
		const response = await wildixFetch<{ readonly message?: string }>({
			method: "POST",
			baseUrl,
			path: "/api/v2/call-control/make-call",
			token,
			query: { user: extension },
			body: { destination },
		});
		return NextResponse.json({
			ok: true,
			message: response.message ?? "Call originate accepted",
		});
	} catch (error) {
		return errorResponse(error);
	}
};
