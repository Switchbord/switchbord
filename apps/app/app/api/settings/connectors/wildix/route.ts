import {
	getSettingsOverview,
	updateDeveloperIntegrations,
	updateWorkspaceSecrets,
} from "@repo/database";
import {
	WILDIX_CLICK_TO_CALL_INTEGRATION_ID,
	WILDIX_CLICK_TO_CALL_INTEGRATION_NAME,
	WILDIX_CLICK_TO_CALL_INTEGRATION_NOTES,
	WILDIX_WMS_TOKEN_SECRET_KIND,
} from "@repo/domain";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireDeveloperConfigAccess } from "@/lib/settings-auth";

export const runtime = "nodejs";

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
		readonly credentials?: ReadonlyArray<{
			readonly id: string;
			readonly configured?: boolean;
			readonly maskedValue?: string;
			readonly validationStatus?: string;
		}>;
	};
};

type WildixConnectorStatus = {
	readonly id: typeof WILDIX_CLICK_TO_CALL_INTEGRATION_ID;
	readonly name: typeof WILDIX_CLICK_TO_CALL_INTEGRATION_NAME;
	readonly enabled: boolean;
	readonly status: OverviewIntegration["status"];
	readonly wmsDomain: string;
	readonly tokenConfigured: boolean;
	readonly maskedToken?: string;
	readonly validationStatus: string;
};

const CREDENTIAL_QUERY_KEYS = new Set([
	"accesstoken",
	"apikey",
	"authorization",
	"bearer",
	"key",
	"secret",
	"token",
]);

const normalizedCredentialKey = (key: string) =>
	key.toLowerCase().replaceAll(/[-_]/g, "");

const hasCredentialQueryParams = (url: URL) =>
	Array.from(url.searchParams.keys()).some((key) => {
		const normalized = normalizedCredentialKey(key);
		return (
			CREDENTIAL_QUERY_KEYS.has(normalized) ||
			normalized.includes("token") ||
			normalized.includes("secret") ||
			normalized.includes("password") ||
			normalized.includes("credential") ||
			normalized.includes("authorization") ||
			normalized.includes("bearer")
		);
	});

export const normalizeWildixWmsDomain = (value: string): string => {
	const raw = value.trim();
	if (!raw) return "";
	const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
	let url: URL;
	try {
		url = new URL(withScheme);
	} catch {
		throw new Error("invalid_wildix_domain");
	}
	if (url.protocol !== "https:" || url.username || url.password) {
		throw new Error("invalid_wildix_domain");
	}
	if (url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
		throw new Error("invalid_wildix_domain");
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
		throw new Error("invalid_wildix_domain");
	}
	return `https://${normalizedHost}`;
};

const connectorSaveSchema = z.object({
	enabled: z.boolean(),
	wmsDomain: z.string().trim().max(160).optional().default(""),
	wmsToken: z.string().trim().max(4096).optional(),
});

const connectorInstall = (input: {
	readonly enabled: boolean;
	readonly wmsDomain: string;
	readonly tokenConfigured: boolean;
}): OverviewIntegration => ({
	id: WILDIX_CLICK_TO_CALL_INTEGRATION_ID,
	name: WILDIX_CLICK_TO_CALL_INTEGRATION_NAME,
	category: "support",
	status:
		input.enabled && input.wmsDomain && input.tokenConfigured
			? "configured"
			: "planned",
	enabled: input.enabled,
	endpointUrl: input.wmsDomain,
	notes: WILDIX_CLICK_TO_CALL_INTEGRATION_NOTES,
});

const mergeConnectorIntegration = (
	overview: SettingsOverviewWithDeveloper,
	connector: OverviewIntegration,
): readonly OverviewIntegration[] => [
	...(overview.developer.integrations ?? []).filter(
		(integration) => integration.id !== WILDIX_CLICK_TO_CALL_INTEGRATION_ID,
	),
	connector,
];

const toSafeConnectorStatus = (
	overview: SettingsOverviewWithDeveloper,
): WildixConnectorStatus => {
	const integration = overview.developer.integrations?.find(
		(candidate) => candidate.id === WILDIX_CLICK_TO_CALL_INTEGRATION_ID,
	);
	const credential = overview.developer.credentials?.find(
		(candidate) => candidate.id === WILDIX_WMS_TOKEN_SECRET_KIND,
	);
	return {
		id: WILDIX_CLICK_TO_CALL_INTEGRATION_ID,
		name: WILDIX_CLICK_TO_CALL_INTEGRATION_NAME,
		enabled: integration?.enabled ?? false,
		status: integration?.status ?? "planned",
		wmsDomain: integration?.endpointUrl ?? "",
		tokenConfigured: credential?.configured ?? false,
		maskedToken: credential?.maskedValue,
		validationStatus: credential?.validationStatus ?? "unknown",
	};
};

const errorResponse = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (error instanceof Error && error.message === "wildix_config_incomplete") {
		return NextResponse.json(
			{ error: "wildix_config_incomplete" },
			{ status: 400 },
		);
	}
	if (
		(error instanceof Error && error.message === "invalid_wildix_domain") ||
		error instanceof z.ZodError
	) {
		return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
	}
	if (error instanceof Error && error.message === "supabase_db_url_missing") {
		return NextResponse.json(
			{ error: "workspace_secret_store_unavailable" },
			{ status: 503 },
		);
	}
	return NextResponse.json(
		{ error: "wildix_connector_update_failed" },
		{ status: 400 },
	);
};

const hasQueryCredentials = (request: Request) =>
	hasCredentialQueryParams(new URL(request.url));

export const GET = async (request: Request) => {
	try {
		if (hasQueryCredentials(request)) {
			return NextResponse.json(
				{ error: "query_credentials_rejected" },
				{ status: 400 },
			);
		}
		const { workspaceId } = await requireDeveloperConfigAccess();
		const overview = (await getSettingsOverview(
			workspaceId,
		)) as unknown as SettingsOverviewWithDeveloper;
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
		const normalizedDomain = normalizeWildixWmsDomain(payload.wmsDomain);
		let overview = (await getSettingsOverview(
			workspaceId,
		)) as unknown as SettingsOverviewWithDeveloper;
		const existingStatus = toSafeConnectorStatus(overview);
		const tokenConfigured =
			Boolean(payload.wmsToken) || existingStatus.tokenConfigured;
		if (payload.enabled && (!normalizedDomain || !tokenConfigured)) {
			throw new Error("wildix_config_incomplete");
		}
		if (payload.wmsToken) {
			overview = (await updateWorkspaceSecrets({
				actorUserId: userId,
				workspaceId,
				secrets: [
					{ kind: WILDIX_WMS_TOKEN_SECRET_KIND, value: payload.wmsToken },
				],
			})) as unknown as SettingsOverviewWithDeveloper;
		}
		const integration = connectorInstall({
			enabled: payload.enabled,
			wmsDomain: normalizedDomain,
			tokenConfigured,
		});
		overview = (await updateDeveloperIntegrations(
			mergeConnectorIntegration(overview, integration),
			workspaceId,
		)) as unknown as SettingsOverviewWithDeveloper;
		return NextResponse.json({ connector: toSafeConnectorStatus(overview) });
	} catch (error) {
		return errorResponse(error);
	}
};
