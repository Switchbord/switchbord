import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
	getSettingsOverview,
	readWorkspaceSecret,
	updateDeveloperIntegrations,
	updateWorkspaceSecrets,
} from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireDeveloperConfigAccess } from "@/lib/settings-auth";

export const runtime = "nodejs";

const GB_AGENT_CONNECTOR_ID = "gb-customer-agent" as const;
const GB_AGENT_CONNECTOR_NAME = "GB customer agent" as const;
const GB_AGENT_SECRET_KIND = "gb-agent-tool-surface-token" as const;
const GB_AGENT_NOTES = "Draft-only external agent connector" as const;

const QUERY_CREDENTIAL_KEYS = new Set([
	"accesstoken",
	"apikey",
	"authorization",
	"bearer",
	"bearertoken",
	"key",
	"secret",
	"token",
	"xaccesstoken",
]);

const credentialKey = (key: string) =>
	key.toLowerCase().replaceAll(/[-_]/g, "");

const hasCredentialQueryParams = (url: URL) =>
	Array.from(url.searchParams.keys()).some((key) => {
		const normalized = credentialKey(key);
		return (
			QUERY_CREDENTIAL_KEYS.has(normalized) ||
			normalized.includes("token") ||
			normalized.includes("secret") ||
			normalized.includes("password") ||
			normalized.includes("passwd") ||
			normalized.includes("privatekey") ||
			normalized.includes("credential") ||
			normalized.includes("authorization") ||
			normalized.includes("bearer")
		);
	});

const isPrivateIpAddress = (address: string) => {
	const family = isIP(address);
	if (family === 4) {
		const parts = address.split(".").map((part) => Number.parseInt(part, 10));
		const [a = 0, b = 0] = parts;
		return (
			a === 0 ||
			a === 10 ||
			a === 127 ||
			(a === 100 && b >= 64 && b <= 127) ||
			(a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 0) ||
			(a === 192 && b === 168) ||
			(a === 198 && (b === 18 || b === 19 || b === 51)) ||
			(a === 203 && b === 0) ||
			a >= 224
		);
	}
	if (family === 6) {
		const normalized = address.toLowerCase();
		if (normalized.startsWith("::ffff:")) {
			return isPrivateIpAddress(normalized.replace("::ffff:", ""));
		}
		const firstBlock = Number.parseInt(normalized.split(":")[0] ?? "0", 16);
		return (
			normalized === "::" ||
			normalized === "::1" ||
			(firstBlock >= 0xfc00 && firstBlock <= 0xfdff) ||
			(firstBlock >= 0xfe80 && firstBlock <= 0xfebf) ||
			(firstBlock >= 0xff00 && firstBlock <= 0xffff) ||
			normalized.startsWith("2001:db8:")
		);
	}
	return true;
};

const parseSafeEndpointUrl = (value: string) => {
	try {
		const url = new URL(value);
		if (url.protocol !== "https:" || !url.hostname) return null;
		if (url.username || url.password || url.hash) return null;
		if (hasCredentialQueryParams(url)) return null;
		const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
		if (
			["localhost", "local", "internal"].includes(hostname) ||
			hostname.endsWith(".localhost") ||
			hostname.endsWith(".local") ||
			hostname.endsWith(".internal")
		) {
			return null;
		}
		if (isIP(hostname) && isPrivateIpAddress(hostname)) return null;
		return url;
	} catch {
		return null;
	}
};

const endpointUrlSchema = z
	.string()
	.trim()
	.max(2048)
	.refine(
		(value) => parseSafeEndpointUrl(value) !== null,
		"endpointUrl must be an HTTPS URL without embedded credentials",
	);

const connectorSaveSchema = z.object({
	enabled: z.boolean().optional().default(true),
	endpointUrl: endpointUrlSchema,
	bearerToken: z.string().trim().min(6).max(4096).optional(),
	testConnection: z.boolean().optional().default(false),
});

type OverviewCredential = {
	readonly id: string;
	readonly configured: boolean;
	readonly maskedValue?: string;
	readonly validationStatus: "unknown" | "valid" | "invalid";
};

type OverviewIntegration = {
	readonly id: string;
	readonly name: string;
	readonly category: "crm" | "provider" | "marketing" | "support";
	readonly status: "configured" | "attention" | "planned";
	readonly enabled: boolean;
	readonly endpointUrl: string;
	readonly notes: string;
};

type SettingsOverviewWithDeveloper = {
	readonly developer: {
		readonly integrations?: readonly OverviewIntegration[];
		readonly credentials?: readonly OverviewCredential[];
	};
};

type SafeConnectorStatus = {
	readonly id: typeof GB_AGENT_CONNECTOR_ID;
	readonly name: typeof GB_AGENT_CONNECTOR_NAME;
	readonly enabled: boolean;
	readonly status: "configured" | "attention" | "planned";
	readonly endpointUrl: string;
	readonly notes: typeof GB_AGENT_NOTES;
	readonly tokenConfigured: boolean;
	readonly maskedToken?: string;
	readonly validationStatus: "unknown" | "valid" | "invalid";
};

const connectorInstall = (input: {
	readonly enabled: boolean;
	readonly endpointUrl: string;
	readonly tokenConfigured: boolean;
}): OverviewIntegration => ({
	id: GB_AGENT_CONNECTOR_ID,
	name: GB_AGENT_CONNECTOR_NAME,
	category: "support",
	status:
		input.enabled && input.endpointUrl && input.tokenConfigured
			? "configured"
			: "attention",
	enabled: input.enabled,
	endpointUrl: input.endpointUrl,
	notes: GB_AGENT_NOTES,
});

const mergeConnectorIntegration = (
	overview: SettingsOverviewWithDeveloper,
	connector: OverviewIntegration,
): readonly OverviewIntegration[] => [
	...(overview.developer.integrations ?? []).filter(
		(integration) => integration.id !== GB_AGENT_CONNECTOR_ID,
	),
	connector,
];

const toSafeConnectorStatus = (
	overview: SettingsOverviewWithDeveloper,
): SafeConnectorStatus => {
	const integration = overview.developer.integrations?.find(
		(candidate) => candidate.id === GB_AGENT_CONNECTOR_ID,
	);
	const credential = overview.developer.credentials?.find(
		(candidate) => candidate.id === GB_AGENT_SECRET_KIND,
	);

	return {
		id: GB_AGENT_CONNECTOR_ID,
		name: GB_AGENT_CONNECTOR_NAME,
		enabled: integration?.enabled ?? false,
		status: integration?.status ?? "planned",
		endpointUrl: integration?.endpointUrl ?? "",
		notes: GB_AGENT_NOTES,
		tokenConfigured: credential?.configured ?? false,
		maskedToken: credential?.maskedValue,
		validationStatus: credential?.validationStatus ?? "unknown",
	};
};

const hasQueryCredentials = (request: Request) =>
	hasCredentialQueryParams(new URL(request.url));

const errorResponse = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (error instanceof Error && error.message === "supabase_db_url_missing") {
		return NextResponse.json(
			{ error: "workspace_secret_store_unavailable" },
			{ status: 503 },
		);
	}
	if (
		(error instanceof Error && error.message === "invalid_payload") ||
		error instanceof z.ZodError
	) {
		return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
	}
	return NextResponse.json(
		{ error: "gb_agent_connector_update_failed" },
		{ status: 400 },
	);
};

const assertPublicEndpoint = async (endpointUrl: string) => {
	const url = parseSafeEndpointUrl(endpointUrl);
	if (!url) throw new Error("invalid_payload");
	const results = await lookup(url.hostname, { all: true, verbatim: true });
	if (results.some((result) => isPrivateIpAddress(result.address))) {
		throw new Error("invalid_payload");
	}
	if (results.length === 0) {
		throw new Error("invalid_payload");
	}
	return { address: results[0].address, url };
};

const runTestConnection = async (input: {
	readonly endpointUrl: string;
	readonly workspaceId: string;
	readonly bearerToken?: string;
}) => {
	const endpoint = await assertPublicEndpoint(input.endpointUrl);
	const token =
		input.bearerToken ??
		(await readWorkspaceSecret({
			workspaceId: input.workspaceId,
			kind: GB_AGENT_SECRET_KIND,
		}));

	if (!token) {
		return { ok: false, status: 0, error: "missing_token" } as const;
	}

	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 5000);
	try {
		const fetchUrl = new URL(endpoint.url.toString());
		const originalHost = fetchUrl.host;
		fetchUrl.hostname = endpoint.address;
		const response = await fetch(fetchUrl, {
			method: "GET",
			redirect: "manual",
			headers: {
				Accept: "application/json",
				Authorization: `Bearer ${token}`,
				Host: originalHost,
			},
			signal: controller.signal,
		});
		let capabilitiesCount = 0;
		try {
			const body = (await response.json()) as { capabilities?: unknown };
			capabilitiesCount = Array.isArray(body.capabilities)
				? body.capabilities.length
				: 0;
		} catch {
			capabilitiesCount = 0;
		}
		return {
			ok: response.ok,
			status: response.status,
			capabilitiesCount,
		} as const;
	} catch {
		return { ok: false, status: 0, error: "connection_failed" } as const;
	} finally {
		clearTimeout(timeout);
	}
};

export const GET = async () => {
	try {
		const { workspaceId } = await requireDeveloperConfigAccess();
		const overview = (await getSettingsOverview(
			workspaceId,
		)) as SettingsOverviewWithDeveloper;
		return NextResponse.json({ connector: toSafeConnectorStatus(overview) });
	} catch (error) {
		return errorResponse(error);
	}
};

export const POST = async (request: Request) => {
	try {
		const { userId, workspaceId } = await requireDeveloperConfigAccess();
		if (hasQueryCredentials(request)) {
			return NextResponse.json(
				{ error: "query_credentials_rejected" },
				{ status: 400 },
			);
		}

		const payload = connectorSaveSchema.parse(await request.json());
		if (payload.testConnection) {
			await assertPublicEndpoint(payload.endpointUrl);
		}
		let overview: SettingsOverviewWithDeveloper;
		if (payload.bearerToken) {
			overview = (await updateWorkspaceSecrets({
				actorUserId: userId,
				workspaceId,
				secrets: [{ kind: GB_AGENT_SECRET_KIND, value: payload.bearerToken }],
			})) as SettingsOverviewWithDeveloper;
		} else {
			overview = (await getSettingsOverview(
				workspaceId,
			)) as SettingsOverviewWithDeveloper;
		}

		const tokenConfigured =
			payload.bearerToken !== undefined ||
			(toSafeConnectorStatus(overview).tokenConfigured ?? false);
		const integration = connectorInstall({
			enabled: payload.enabled,
			endpointUrl: payload.endpointUrl,
			tokenConfigured,
		});
		overview = (await updateDeveloperIntegrations(
			mergeConnectorIntegration(overview, integration),
			workspaceId,
		)) as SettingsOverviewWithDeveloper;

		const connector = toSafeConnectorStatus(overview);
		const test = payload.testConnection
			? await runTestConnection({
					endpointUrl: payload.endpointUrl,
					workspaceId,
					bearerToken: payload.bearerToken,
				})
			: undefined;

		return NextResponse.json({
			connector,
			...(test ? { test } : {}),
		});
	} catch (error) {
		return errorResponse(error);
	}
};
