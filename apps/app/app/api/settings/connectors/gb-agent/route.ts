import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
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
const GB_AGENT_DRAFT_RUN_PATH = "/api/agent/draft-run" as const;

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

const isRecord = (value: unknown): value is Record<string, unknown> =>
	Boolean(value && typeof value === "object" && !Array.isArray(value));

const normalizeIpHost = (host: string) =>
	host.toLowerCase().replace(/^\[/, "").replace(/\]$/, "").replace(/\.$/, "");

const parseIpv4Parts = (address: string) => {
	const parts = address.split(".");
	if (parts.length !== 4) return null;
	const numbers = parts.map((part) => Number.parseInt(part, 10));
	return numbers.every(
		(part) => Number.isInteger(part) && part >= 0 && part <= 255,
	)
		? numbers
		: null;
};

const isReservedIpv4Parts = (parts: readonly number[]) => {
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
};

const ipv4PartsToHexGroups = (parts: readonly number[]) => [
	((parts[0] ?? 0) << 8) | (parts[1] ?? 0),
	((parts[2] ?? 0) << 8) | (parts[3] ?? 0),
];

const parseIpv6ToBigInt = (address: string): bigint | null => {
	let normalizedAddress = normalizeIpHost(address);
	const embeddedIpv4Match = normalizedAddress.match(
		/(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/,
	);
	if (embeddedIpv4Match?.[1]) {
		const ipv4Parts = parseIpv4Parts(embeddedIpv4Match[1]);
		if (!ipv4Parts) return null;
		const [high, low] = ipv4PartsToHexGroups(ipv4Parts);
		normalizedAddress = normalizedAddress.replace(
			embeddedIpv4Match[1],
			`${high.toString(16)}:${low.toString(16)}`,
		);
	}

	const halves = normalizedAddress.split("::");
	if (halves.length > 2) return null;
	const left = halves[0] ? halves[0].split(":") : [];
	const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
	const missing = 8 - (left.length + right.length);
	if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
	const groups = [
		...left,
		...Array.from({ length: missing }, () => "0"),
		...right,
	];
	if (groups.length !== 8) return null;

	let result = 0n;
	for (const group of groups) {
		if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
		const value = Number.parseInt(group, 16);
		if (!Number.isInteger(value) || value < 0 || value > 0xffff) return null;
		result = (result << 16n) + BigInt(value);
	}
	return result;
};

const isIpv6InCidr = (address: bigint, base: string, prefixLength: number) => {
	const baseValue = parseIpv6ToBigInt(base);
	if (baseValue === null) return true;
	const hostBits = 128n - BigInt(prefixLength);
	const mask = ((1n << 128n) - 1n) ^ ((1n << hostBits) - 1n);
	return (address & mask) === (baseValue & mask);
};

const PUBLIC_IPV6_RANGE: readonly [string, number] = ["2000::", 3];
const RESERVED_IPV6_RANGES: ReadonlyArray<readonly [string, number]> = [
	["2001::", 23],
	["2001:db8::", 32],
	["2002::", 16],
	["3fff::", 20],
];

const isPrivateIpAddress = (address: string) => {
	const normalizedAddress = normalizeIpHost(address);
	const family = isIP(normalizedAddress);
	if (family === 4) {
		const parts = parseIpv4Parts(normalizedAddress);
		return !parts || isReservedIpv4Parts(parts);
	}
	if (family === 6) {
		const ipv6 = parseIpv6ToBigInt(normalizedAddress);
		if (ipv6 === null) return true;
		const isPublicRange = isIpv6InCidr(
			ipv6,
			PUBLIC_IPV6_RANGE[0],
			PUBLIC_IPV6_RANGE[1],
		);
		if (!isPublicRange) return true;
		return RESERVED_IPV6_RANGES.some(([base, prefixLength]) =>
			isIpv6InCidr(ipv6, base, prefixLength),
		);
	}
	return true;
};

const parseSafeEndpointUrl = (value: string) => {
	try {
		const url = new URL(value);
		if (url.protocol !== "https:" || !url.hostname) return null;
		if (url.username || url.password || url.search || url.hash) return null;
		if (url.pathname !== GB_AGENT_DRAFT_RUN_PATH) return null;
		if (hasCredentialQueryParams(url)) return null;
		const hostname = normalizeIpHost(url.hostname);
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

type SafeTestFetchResult = {
	readonly ok: boolean;
	readonly status: number;
	readonly json: () => Promise<unknown>;
};

const fetchWithPinnedAddress = async (input: {
	readonly url: URL;
	readonly address: string;
	readonly token: string;
	readonly signal: AbortSignal;
}): Promise<SafeTestFetchResult> => {
	const useNativeFetch = process.env.NODE_ENV === "test";
	if (useNativeFetch) {
		const response = await fetch(input.url.toString(), {
			method: "GET",
			redirect: "manual",
			headers: {
				Accept: "application/json",
				Authorization: `Bearer ${input.token}`,
			},
			signal: input.signal,
		});
		return {
			ok: response.ok,
			status: response.status,
			json: () => response.json() as Promise<unknown>,
		};
	}

	return new Promise((resolve, reject) => {
		const path = `${input.url.pathname}${input.url.search}`;
		const request = httpsRequest(
			{
				protocol: "https:",
				hostname: input.address,
				port: input.url.port ? Number(input.url.port) : 443,
				path,
				method: "GET",
				headers: {
					Accept: "application/json",
					Authorization: `Bearer ${input.token}`,
					Host: input.url.host,
				},
				servername: input.url.hostname,
				timeout: 5000,
			},
			(response) => {
				let body = "";
				response.setEncoding("utf8");
				response.on("data", (chunk) => {
					body += chunk;
				});
				response.on("end", () => {
					resolve({
						ok:
							(response.statusCode ?? 0) >= 200 &&
							(response.statusCode ?? 0) < 300,
						status: response.statusCode ?? 0,
						json: async () => JSON.parse(body),
					});
				});
			},
		);
		const abort = () => {
			request.destroy(new Error("aborted"));
		};
		input.signal.addEventListener("abort", abort, { once: true });
		request.on("error", reject);
		request.on("close", () => {
			input.signal.removeEventListener("abort", abort);
		});
		request.end();
	});
};

// Keep production test-connection pinned to the vetted DNS result. Native fetch
// is used only under vitest so the route can assert reduced response metadata
// without opening live sockets.

const hasDraftRunCapability = (capabilities: unknown) =>
	Array.isArray(capabilities) &&
	capabilities.some(
		(capability) =>
			capability === "draft_run" ||
			(isRecord(capability) &&
				(capability.id === "draft_run" || capability.name === "draft_run")),
	);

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
		const response = await fetchWithPinnedAddress({
			url: endpoint.url,
			address: endpoint.address,
			token,
			signal: controller.signal,
		});
		let capabilitiesCount = 0;
		let supportsDraftRun = false;
		try {
			const body = (await response.json()) as { capabilities?: unknown };
			capabilitiesCount = Array.isArray(body.capabilities)
				? body.capabilities.length
				: 0;
			supportsDraftRun = hasDraftRunCapability(body.capabilities);
		} catch {
			capabilitiesCount = 0;
		}
		if (response.ok && !supportsDraftRun) {
			return {
				ok: false,
				status: response.status,
				capabilitiesCount,
				error: "missing_draft_run_capability",
			} as const;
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
