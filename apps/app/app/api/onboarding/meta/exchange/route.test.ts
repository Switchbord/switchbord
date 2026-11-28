import { randomUUID } from "node:crypto";
import { EMBEDDED_SIGNUP_AUDIT_ACTION } from "@repo/domain";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	readDiscoverySignerPreview,
	savePairedDiscoveryToken,
} from "../../../../../../../packages/database/src/adapters/discovery-pairing";
import { resolvePhoneDiscoveryCredentials } from "../../../../../../../packages/database/src/adapters/provider-accounts";
import {
	readDiscoverySecretWithRevision,
	readWorkspaceSecret,
	storeWorkspaceSecret,
} from "../../../../../../../packages/database/src/vault-store";

const requireChannelConfigAccessMock = vi.hoisted(() => vi.fn());
const keysMock = vi.hoisted(() => vi.fn());
const exchangeEmbeddedSignupCodeMock = vi.hoisted(() => vi.fn());
const debugTokenMock = vi.hoisted(() => vi.fn());
const getWabaDetailsMock = vi.hoisted(() => vi.fn());
const listWabaPhoneNumbersMock = vi.hoisted(() => vi.fn());
const registerPhoneNumberForCloudApiMock = vi.hoisted(() => vi.fn());
const subscribeAppToWabaMock = vi.hoisted(() => vi.fn());
const storeWorkspaceSecretMock = vi.hoisted(() => vi.fn());
const importMetaPhoneNumberForWorkspaceMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const listWhatsappProviderAccountsForWorkspaceMock = vi.hoisted(() => vi.fn());
const setProviderAccountCredentialKindMock = vi.hoisted(() => vi.fn());
const allocateWabaTokenSlotKindMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());
// BORD-1133: the shared guarded register (real lib/meta-phone-registration).
const getPhoneNumberStatusMock = vi.hoisted(() => vi.fn());
const getWabaReviewStatusMock = vi.hoisted(() => vi.fn());
const setPhoneNumberTwoStepPinMock = vi.hoisted(() => vi.fn());
const resolveOrCreateWorkspacePhonePinMock = vi.hoisted(() => vi.fn());

// Error classes mirroring @repo/whatsapp shapes so `instanceof` checks pass.
// Hoisted so they are available inside the (hoisted) vi.mock factory below.
const { MetaOnboardingApiError, MetaPhoneNumberApiError } = vi.hoisted(() => {
	class MetaOnboardingApiError extends Error {
		httpStatus: number;
		constructor(message: string) {
			super(message);
			this.name = "MetaOnboardingApiError";
			this.httpStatus = 502;
		}
	}
	class MetaPhoneNumberApiError extends Error {
		httpStatus: number;
		code?: number;
		fbtraceId?: string;
		raw?: unknown;
		constructor(
			message: string,
			extra: { code?: number; fbtraceId?: string; raw?: unknown } = {},
		) {
			super(message);
			this.name = "MetaPhoneNumberApiError";
			this.httpStatus = 400;
			this.code = extra.code;
			this.fbtraceId = extra.fbtraceId;
			this.raw = extra.raw;
		}
	}
	return { MetaOnboardingApiError, MetaPhoneNumberApiError };
});

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: requireChannelConfigAccessMock,
}));

vi.mock("@repo/database/keys", () => ({
	keys: keysMock,
}));

vi.mock("../../../../../../../packages/database/src/admin-client", () => ({
	createAdminClient: createAdminClientMock,
}));
vi.mock(
	"../../../../../../../packages/database/src/tenant-secrets/aws-kms",
	async () => {
		const { createFakeTenantSecretsKms } = await import(
			"../../../../../../../packages/database/src/tenant-secrets/fake-kms"
		);
		return { createAwsTenantSecretsKms: () => createFakeTenantSecretsKms() };
	},
);

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	storeWorkspaceSecret: storeWorkspaceSecretMock,
	importMetaPhoneNumberForWorkspace: importMetaPhoneNumberForWorkspaceMock,
	listWhatsappProviderAccountsForWorkspace:
		listWhatsappProviderAccountsForWorkspaceMock,
	setProviderAccountCredentialKind: setProviderAccountCredentialKindMock,
	allocateWabaTokenSlotKind: allocateWabaTokenSlotKindMock,
	WHATSAPP_PROVIDER_ACCOUNT_CREDENTIAL_KIND: "meta-access-token",
	resolveOrCreateWorkspacePhonePin: resolveOrCreateWorkspacePhonePinMock,
	listChannels: vi.fn(),
	resolveChannelAccessToken: vi.fn(),
}));

vi.mock("@repo/whatsapp", () => ({
	listWabaPhoneNumbers: listWabaPhoneNumbersMock,
	registerPhoneNumberForCloudApi: registerPhoneNumberForCloudApiMock,
	getPhoneNumberStatus: getPhoneNumberStatusMock,
	getWabaReviewStatus: getWabaReviewStatusMock,
	setPhoneNumberTwoStepPin: setPhoneNumberTwoStepPinMock,
	requestPhoneNumberVerificationCode: vi.fn(),
	verifyPhoneNumberCode: vi.fn(),
	MetaPhoneNumberApiError,
}));

vi.mock("@repo/whatsapp/onboarding", () => ({
	exchangeEmbeddedSignupCode: exchangeEmbeddedSignupCodeMock,
	debugToken: debugTokenMock,
	getWabaDetails: getWabaDetailsMock,
	subscribeAppToWaba: subscribeAppToWabaMock,
	MetaOnboardingApiError,
}));

vi.mock("@repo/observability/error", () => ({
	captureException: captureExceptionMock,
}));

import { POST } from "./route";

const BUSINESS_TOKEN = "SECRET_BUSINESS_TOKEN_should_never_leak";
const WORKSPACE_PIN = "246810";

// Phone status as normalised by @repo/whatsapp getPhoneNumberStatus.
const PENDING_STATUS = {
	id: "phone-1",
	status: "PENDING",
	codeVerificationStatus: "VERIFIED",
	nameStatus: "APPROVED",
	newNameStatus: null,
	verifiedName: "Acme Support",
	displayPhoneNumber: "+1 555 010 0000",
	platformType: "NOT_APPLICABLE",
	isOnBizApp: false,
	accountMode: "LIVE",
	qualityRating: "NA",
	healthCanSend: "AVAILABLE",
};

// Minimal stand-in for the audit ledger and separate onboarding telemetry.
type LedgerRow = {
	table?: string;
	action?: string;
	step_name?: string;
	resource_id?: string;
	metadata: Record<string, unknown>;
};
const ledgerRows: LedgerRow[] = [];
const ledgerFilter = (onRun: () => unknown) => {
	const builder: Record<string, unknown> = {
		eq: () => builder,
		neq: () => builder,
		gte: () => builder,
		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in tests.
		then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
			Promise.resolve().then(onRun).then(resolve, reject),
	};
	return builder;
};
const fakeAdminClient = () => ({
	from: (table: string) => ({
		select: () =>
			ledgerFilter(() => ({
				count: ledgerRows.filter(
					(row) => row.action === "phone_registration_attempt",
				).length,
				error: null,
			})),
		insert: (row: LedgerRow) => {
			const run = () => {
				ledgerRows.push({ ...row, table });
				return { data: { id: ledgerRows.length }, error: null };
			};
			return {
				select: () => ({ single: async () => run() }),
				// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in tests.
				then: (
					resolve: (v: unknown) => unknown,
					reject: (e: unknown) => unknown,
				) => Promise.resolve().then(run).then(resolve, reject),
			};
		},
		update: () => ledgerFilter(() => ({ error: null })),
	}),
});

// A single workspace row shared by the manual save and both discovery reads.
const workspaceTable = (id: string) => {
	let metadata: Record<string, unknown> = {};
	let version = 0;
	const query = (patch?: { metadata: typeof metadata }) => {
		const filters = new Map<string, string>();
		let fields: string;
		const builder = {
			eq(column: string, value: string) {
				filters.set(column, value);
				return builder;
			},
			select(columns: string) {
				fields = columns;
				return builder;
			},
			single() {
				const updated_at = new Date(version).toISOString();
				if (
					filters.get("id") !== id ||
					(patch && filters.get("updated_at") !== updated_at)
				) {
					return { data: null, error: { message: "no matching workspace" } };
				}
				if (patch && fields === "id") {
					metadata = patch.metadata;
					version++;
					return { data: { id }, error: null };
				}
				if (fields === "metadata, updated_at")
					return { data: { metadata, updated_at }, error: null };
				if (fields === "pair:metadata->phoneDiscoveryPair")
					return {
						data: { pair: metadata.phoneDiscoveryPair ?? null },
						error: null,
					};
				throw new Error("unexpected workspace projection");
			},
		};
		return builder;
	};
	return { select: (fields: string) => query().select(fields), update: query };
};

// Simulate only RPC storage; sealing, revision derivation and authenticated
// reads are performed by the production KMS tenant-secret store.
const envelopeRpc = () => {
	const rows = new Map<string, Record<string, unknown>>();
	return async (fn: string, args: Record<string, unknown>) => {
		const key = `${args.p_workspace_id}/${args.p_secret_kind}`;
		if (fn === "sb_tenant_secret_read") {
			return { data: rows.get(key) ?? null, error: null };
		}
		if (fn !== "sb_tenant_secret_upsert") throw new Error("unexpected RPC");
		rows.set(key, {
			kms_key_arn: args.p_kms_key_arn,
			encrypted_data_key: args.p_encrypted_data_key,
			iv: args.p_iv,
			ciphertext: args.p_ciphertext,
			auth_tag: args.p_auth_tag,
			context_version: args.p_context_version,
		});
		return { data: null, error: null };
	};
};

const makeRequest = (body: unknown) =>
	new Request("http://localhost/api/onboarding/meta/exchange", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

const validBody = (overrides: Record<string, unknown> = {}) => ({
	code: "auth-code",
	wabaId: "waba-1",
	phoneNumberId: "phone-1",
	path: "onboard",
	...overrides,
});

const wireHappyPath = () => {
	requireChannelConfigAccessMock.mockResolvedValue({
		workspaceId: "ws-1",
		userId: "u-1",
	});
	keysMock.mockReturnValue({
		META_APP_ID: "app-123",
		META_APP_SECRET: "app-secret",
	});
	exchangeEmbeddedSignupCodeMock.mockResolvedValue({
		accessToken: BUSINESS_TOKEN,
	});
	debugTokenMock.mockResolvedValue({
		isValid: true,
		scopes: ["whatsapp_business_management", "whatsapp_business_messaging"],
		granularScopes: [],
		grantedWabaIds: ["waba-1"],
	});
	getWabaDetailsMock.mockResolvedValue({ id: "waba-1", name: "Acme WABA" });
	listWabaPhoneNumbersMock.mockResolvedValue([
		{
			id: "phone-1",
			display_phone_number: "+1 555 010 0000",
			verified_name: "Acme Support",
		},
	]);
	registerPhoneNumberForCloudApiMock.mockResolvedValue({ success: true });
	subscribeAppToWabaMock.mockResolvedValue({ success: true });
	storeWorkspaceSecretMock.mockResolvedValue(undefined);
	importMetaPhoneNumberForWorkspaceMock.mockResolvedValue({
		channel: { id: "channel-1" },
		imported: true,
	});
	createAdminClientMock.mockReturnValue(fakeAdminClient());
	getPhoneNumberStatusMock.mockResolvedValue(PENDING_STATUS);
	getWabaReviewStatusMock.mockResolvedValue({
		accountReviewStatus: "APPROVED",
	});
	setPhoneNumberTwoStepPinMock.mockResolvedValue({ success: true });
	resolveOrCreateWorkspacePhonePinMock.mockResolvedValue({
		pin: WORKSPACE_PIN,
		created: false,
	});
	// Default-WABA path: no existing provider accounts → token stored under
	// 'meta-access-token', no slot allocation, no credential-kind update.
	listWhatsappProviderAccountsForWorkspaceMock.mockResolvedValue([]);
	setProviderAccountCredentialKindMock.mockResolvedValue(undefined);
	allocateWabaTokenSlotKindMock.mockReturnValue("meta-access-token-2");
	// Deterministic-ish randomness is fine; we never assert on it.
};

describe("POST /api/onboarding/meta/exchange", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		ledgerRows.length = 0;
		delete process.env.NEXT_PUBLIC_API_URL;
	});

	it("(a) completes the onboard path and never leaks secrets", async () => {
		wireHappyPath();
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(200);
		const raw = await response.text();
		const body = JSON.parse(raw) as Record<string, unknown>;

		expect(body).toEqual({
			channelId: "channel-1",
			wabaId: "waba-1",
			phoneNumberId: "phone-1",
			displayName: "Acme Support",
			phoneRegistered: true,
			marketingMessagesEnabled: false,
		});

		// Leak guard: the raw JSON must not contain any secret material.
		expect(raw).not.toContain(BUSINESS_TOKEN);
		expect(raw.toLowerCase()).not.toContain("token");
		expect(raw).not.toContain("app-secret");
		// BORD-1133: the PIN is the workspace PIN from the shared helper (never a
		// fresh overwrite); it is used for the register call and never returned.
		expect(resolveOrCreateWorkspacePhonePinMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			actorUserId: "u-1",
		});
		expect(registerPhoneNumberForCloudApiMock).toHaveBeenCalledWith({
			phoneNumberId: "phone-1",
			accessToken: BUSINESS_TOKEN,
			pin: WORKSPACE_PIN,
		});
		expect(raw).not.toContain(WORKSPACE_PIN);
	});

	it("(b) completes the migrate path", async () => {
		wireHappyPath();
		const response = await POST(
			makeRequest(
				validBody({ path: "migrate", includeMarketingMessages: true }),
			),
		);
		expect(response.status).toBe(200);
		const body = (await response.json()) as Record<string, unknown>;
		expect(body.phoneRegistered).toBe(true);
		expect(body.marketingMessagesEnabled).toBe(true);
		expect(body.channelId).toBe("channel-1");
	});

	it("does not carry a manual discovery pairing over to the Embedded Signup token", async ({
		onTestFinished,
	}) => {
		wireHappyPath();
		vi.stubEnv("VAULT_BACKEND", "kms");
		onTestFinished(() => {
			vi.unstubAllEnvs();
		});
		keysMock.mockReturnValue({
			...keysMock(),
			NEXT_PUBLIC_SUPABASE_URL: "https://unused.invalid",
			SUPABASE_SECRET_KEY: "fixture",
		});
		const workspaceId = randomUUID();
		const actorUserId = randomUUID();
		const tokenA = randomUUID();
		const signer = randomUUID();
		requireChannelConfigAccessMock.mockResolvedValue({
			workspaceId,
			userId: actorUserId,
		});
		const workspace = workspaceTable(workspaceId);
		const ledger = fakeAdminClient();
		createAdminClientMock.mockReturnValue({
			from: (table: string) =>
				table === "workspaces" ? workspace : ledger.from(table),
			rpc: envelopeRpc(),
		});
		storeWorkspaceSecretMock.mockImplementation(storeWorkspaceSecret);
		const discover = () =>
			resolvePhoneDiscoveryCredentials(createAdminClientMock(), {
				workspaceId,
			});

		const inbound = { workspaceId, kind: "webhook-signing-secret" } as const;
		await storeWorkspaceSecret({ ...inbound, actorUserId, secret: signer });
		const preview = await readDiscoverySignerPreview(workspaceId);
		if (!preview) throw new Error("expected stored signer");
		await savePairedDiscoveryToken({
			workspaceId,
			actorUserId,
			secret: tokenA,
			discoverySignerRevision: preview.revision,
		});
		const paired = await discover();
		expect(paired?.accessToken === tokenA).toBe(true);
		expect(paired?.appSecret === signer).toBe(true);
		const readToken = () =>
			readDiscoverySecretWithRevision(workspaceId, "meta-access-token");
		const revisionA = (await readToken())?.revision;
		expect(revisionA).toEqual(expect.any(String));

		// The POST (not the fixture) must replace A under the default kind.
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(200);
		const replaced = await discover();
		expect(replaced?.accessToken === BUSINESS_TOKEN).toBe(true);
		expect(replaced?.appSecret === undefined).toBe(true);
		const revisionB = (await readToken())?.revision;
		expect(revisionB).toEqual(expect.any(String));
		expect(revisionB).not.toBe(revisionA);
		expect((await readWorkspaceSecret(inbound)) === signer).toBe(true);
		expect((await readDiscoverySignerPreview(workspaceId))?.revision).toBe(
			preview.revision,
		);
	});

	it("(b2) stores an additional WABA under a slot kind and sets credential_secret_kind", async () => {
		wireHappyPath();
		// An existing default WABA already occupies 'meta-access-token'.
		listWhatsappProviderAccountsForWorkspaceMock.mockResolvedValue([
			{
				id: "pa-default",
				wabaId: "other-waba",
				credentialSecretKind: "meta-access-token",
				isDefault: true,
			},
		]);
		// After import, this WABA's provider account exists.
		importMetaPhoneNumberForWorkspaceMock.mockImplementation(async () => {
			listWhatsappProviderAccountsForWorkspaceMock.mockResolvedValue([
				{
					id: "pa-default",
					wabaId: "other-waba",
					credentialSecretKind: "meta-access-token",
					isDefault: true,
				},
				{
					id: "pa-2",
					wabaId: "waba-1",
					credentialSecretKind: "meta-access-token",
					isDefault: false,
				},
			]);
			return { channel: { id: "channel-2" }, imported: true };
		});

		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(200);

		// Token stored under the allocated slot kind, NOT 'meta-access-token'.
		const tokenStore = storeWorkspaceSecretMock.mock.calls.find(
			(c) =>
				(c[0] as { secret?: string }).secret ===
				"SECRET_BUSINESS_TOKEN_should_never_leak",
		)?.[0] as { kind: string } | undefined;
		expect(tokenStore?.kind).toBe("meta-access-token-2");
		// The default WABA's 'meta-access-token' was never overwritten.
		expect(
			storeWorkspaceSecretMock.mock.calls.some(
				(c) =>
					(c[0] as { kind: string }).kind === "meta-access-token" &&
					(c[0] as { secret?: string }).secret ===
						"SECRET_BUSINESS_TOKEN_should_never_leak",
			),
		).toBe(false);
		// The provider account was pointed at the slot kind.
		expect(setProviderAccountCredentialKindMock).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				providerAccountId: "pa-2",
				kind: "meta-access-token-2",
			}),
		);
	});

	it("(c) returns embedded_signup_disabled when META_APP_ID is unset", async () => {
		wireHappyPath();
		keysMock.mockReturnValue({ META_APP_SECRET: "app-secret" });
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(404);
		const body = (await response.json()) as { error: string };
		expect(body.error).toBe("embedded_signup_disabled");
		expect(exchangeEmbeddedSignupCodeMock).not.toHaveBeenCalled();
	});

	it("(d) returns insufficient_scopes when a scope is missing", async () => {
		wireHappyPath();
		debugTokenMock.mockResolvedValue({
			isValid: true,
			scopes: ["whatsapp_business_management"],
			granularScopes: [],
			grantedWabaIds: ["waba-1"],
		});
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(403);
		const body = (await response.json()) as { error: string; detail: string };
		expect(body.error).toBe("insufficient_scopes");
		expect(body.detail).toContain("whatsapp_business_messaging");
	});

	it("(e) returns waba_not_granted when wabaId is not in grantedWabaIds", async () => {
		wireHappyPath();
		debugTokenMock.mockResolvedValue({
			isValid: true,
			scopes: ["whatsapp_business_management", "whatsapp_business_messaging"],
			granularScopes: [],
			grantedWabaIds: ["other-waba"],
		});
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(403);
		const body = (await response.json()) as { error: string };
		expect(body.error).toBe("waba_not_granted");
		expect(getWabaDetailsMock).not.toHaveBeenCalled();
	});

	it("(f) returns phone_not_in_waba when the phone is missing from the WABA", async () => {
		wireHappyPath();
		listWabaPhoneNumbersMock.mockResolvedValue([
			{ id: "some-other-phone", verified_name: "Other" },
		]);
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(403);
		const body = (await response.json()) as { error: string };
		expect(body.error).toBe("phone_not_in_waba");
	});

	it("(g) tolerates register failure in migrate path (phoneRegistered:false, 200)", async () => {
		wireHappyPath();
		registerPhoneNumberForCloudApiMock.mockRejectedValue(
			new MetaPhoneNumberApiError("Phone number already registered"),
		);
		const response = await POST(makeRequest(validBody({ path: "migrate" })));
		expect(response.status).toBe(200);
		const body = (await response.json()) as { phoneRegistered: boolean };
		expect(body.phoneRegistered).toBe(false);
		// Subscription + import still happen.
		expect(subscribeAppToWabaMock).toHaveBeenCalled();
		expect(importMetaPhoneNumberForWorkspaceMock).toHaveBeenCalled();
	});

	it("(h) stores meta-access-token BEFORE calling importMetaPhoneNumberForWorkspace", async () => {
		wireHappyPath();
		const order: string[] = [];
		storeWorkspaceSecretMock.mockImplementation(
			async (input: { kind: string }) => {
				if (input.kind === "meta-access-token") {
					order.push("store-access-token");
				}
			},
		);
		importMetaPhoneNumberForWorkspaceMock.mockImplementation(async () => {
			order.push("import");
			return { channel: { id: "channel-1" }, imported: true };
		});
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(200);
		expect(order).toEqual(["store-access-token", "import"]);
	});

	it("surfaces a 502 without provider text on subscribe failure", async () => {
		wireHappyPath();
		subscribeAppToWabaMock.mockRejectedValue(
			new MetaOnboardingApiError(`Meta subscribe rejected ${BUSINESS_TOKEN}`),
		);
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(502);
		const raw = await response.text();
		const body = JSON.parse(raw) as { error: string; detail: string };
		expect(body.error).toBe("subscribe_failed");
		expect(body.detail).toBeUndefined();
		expect(raw).not.toContain(BUSINESS_TOKEN);
		// BORD-1133: subscribe runs BEFORE register, so nothing was registered.
		expect(registerPhoneNumberForCloudApiMock).not.toHaveBeenCalled();
		expect(getPhoneNumberStatusMock).not.toHaveBeenCalled();
	});

	it("surfaces a 502 code_exchange_failed when the code exchange is rejected", async () => {
		wireHappyPath();
		exchangeEmbeddedSignupCodeMock.mockRejectedValue(
			new MetaOnboardingApiError("Invalid verification code"),
		);
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(502);
		const raw = await response.text();
		const body = JSON.parse(raw) as { error: string; detail: string };
		expect(body.error).toBe("code_exchange_failed");
		expect(body.detail).toBeUndefined();
		expect(raw).not.toContain(BUSINESS_TOKEN);
		// No secrets were persisted because exchange failed first.
		expect(storeWorkspaceSecretMock).not.toHaveBeenCalled();
	});

	it("returns 401 when unauthenticated", async () => {
		keysMock.mockReturnValue({
			META_APP_ID: "app-123",
			META_APP_SECRET: "app-secret",
		});
		requireChannelConfigAccessMock.mockRejectedValue(
			new Error("unauthenticated"),
		);
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(401);
	});

	it("returns 400 on an invalid body", async () => {
		const response = await POST(makeRequest({ code: "x" }));
		expect(response.status).toBe(400);
	});

	it("(i) reuses the existing workspace PIN: no new meta-phone-pin write", async () => {
		wireHappyPath();
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(200);
		expect(
			storeWorkspaceSecretMock.mock.calls.some(
				(c) => (c[0] as { kind: string }).kind === "meta-phone-pin",
			),
		).toBe(false);
		expect(registerPhoneNumberForCloudApiMock).toHaveBeenCalledTimes(1);
		expect(registerPhoneNumberForCloudApiMock.mock.calls[0]?.[0]).toMatchObject(
			{ pin: WORKSPACE_PIN },
		);
	});

	it("(j) subscribes BEFORE registering, then stores the token and imports", async () => {
		wireHappyPath();
		const order: string[] = [];
		subscribeAppToWabaMock.mockImplementation(async () => {
			order.push("subscribe");
			return { success: true };
		});
		getPhoneNumberStatusMock.mockImplementation(async () => {
			order.push("status");
			return PENDING_STATUS;
		});
		registerPhoneNumberForCloudApiMock.mockImplementation(async () => {
			order.push("register");
			return { success: true };
		});
		storeWorkspaceSecretMock.mockImplementation(
			async (input: { kind: string }) => {
				order.push(`store:${input.kind}`);
			},
		);
		importMetaPhoneNumberForWorkspaceMock.mockImplementation(async () => {
			order.push("import");
			return { channel: { id: "channel-1" }, imported: true };
		});
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(200);
		expect(order).toEqual([
			"store:meta-verify-token",
			"subscribe",
			"status",
			"register",
			"status",
			"store:meta-access-token",
			"import",
		]);
		// The attempt is in the ledger with the ES source and no secret.
		const attempt = ledgerRows.find(
			(row) => row.action === "phone_registration_attempt",
		);
		expect(attempt?.metadata).toMatchObject({
			phoneNumberId: "phone-1",
			source: "embedded_signup",
		});
		expect(JSON.stringify(ledgerRows)).not.toContain(BUSINESS_TOKEN);
		expect(JSON.stringify(ledgerRows)).not.toContain(WORKSPACE_PIN);
	});

	it("(k) skips register when the number is already CONNECTED on Cloud API", async () => {
		wireHappyPath();
		getPhoneNumberStatusMock.mockResolvedValue({
			...PENDING_STATUS,
			status: "CONNECTED",
			platformType: "CLOUD_API",
		});
		const response = await POST(makeRequest(validBody({ path: "migrate" })));
		expect(response.status).toBe(200);
		const body = (await response.json()) as Record<string, unknown>;
		expect(body.phoneRegistered).toBe(true);
		expect(body.registrationError).toBeUndefined();
		expect(registerPhoneNumberForCloudApiMock).not.toHaveBeenCalled();
		expect(resolveOrCreateWorkspacePhonePinMock).not.toHaveBeenCalled();
		expect(importMetaPhoneNumberForWorkspaceMock).toHaveBeenCalled();
	});

	it("(l) skips register for a coexistence (is_on_biz_app) number", async () => {
		wireHappyPath();
		getPhoneNumberStatusMock.mockResolvedValue({
			...PENDING_STATUS,
			isOnBizApp: true,
		});
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(200);
		const body = (await response.json()) as Record<string, unknown>;
		expect(body.phoneRegistered).toBe(true);
		expect(registerPhoneNumberForCloudApiMock).not.toHaveBeenCalled();
		expect(setPhoneNumberTwoStepPinMock).not.toHaveBeenCalled();
	});

	it("(m) returns a mapped registrationError without leaking secrets", async () => {
		wireHappyPath();
		registerPhoneNumberForCloudApiMock.mockRejectedValue(
			new MetaPhoneNumberApiError(`PIN ${WORKSPACE_PIN} mismatch`, {
				code: 133005,
				fbtraceId: "trace-es-1",
				raw: {
					error: {
						message: `PIN ${WORKSPACE_PIN} mismatch`,
						code: 133005,
						error_data: { details: `token ${BUSINESS_TOKEN} rejected` },
					},
				},
			}),
		);
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(200);
		const raw = await response.text();
		const body = JSON.parse(raw) as Record<string, unknown>;
		expect(body.phoneRegistered).toBe(false);
		expect(body.registrationError).toEqual({
			error: "pin_mismatch",
			metaCode: 133005,
			fbtraceId: "trace-es-1",
			detail: "PIN [redacted] mismatch — token [redacted] rejected",
		});
		expect(registerPhoneNumberForCloudApiMock).toHaveBeenCalledTimes(1);
		expect(raw).not.toContain(BUSINESS_TOKEN);
		expect(raw).not.toContain(WORKSPACE_PIN);
		const captured = JSON.stringify(
			captureExceptionMock.mock.calls.map(([error, context]) => [
				error instanceof Error ? error.message : error,
				error,
				context,
			]),
		);
		expect(captured).not.toContain(BUSINESS_TOKEN);
		expect(captured).not.toContain(WORKSPACE_PIN);
		// Onboarding still completes (non-fatal), and the event records the code.
		expect(importMetaPhoneNumberForWorkspaceMock).toHaveBeenCalled();
		expect(
			ledgerRows.find((row) => row.step_name === "embedded_signup_completed")
				?.metadata,
		).toMatchObject({
			phoneRegistered: false,
			registrationError: "pin_mismatch",
		});
	});

	it("(o) records a server-only Embedded Signup marker for the number, even when registration is skipped", async () => {
		wireHappyPath();
		// Already registered: no ledger attempt row, so only the marker proves
		// the number came through Embedded Signup.
		getPhoneNumberStatusMock.mockResolvedValue({
			...PENDING_STATUS,
			status: "CONNECTED",
			platformType: "CLOUD_API",
		});
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(200);
		expect(registerPhoneNumberForCloudApiMock).not.toHaveBeenCalled();
		const marker = ledgerRows.find(
			(row) => row.action === EMBEDDED_SIGNUP_AUDIT_ACTION,
		);
		// audit_logs, which members cannot write (BORD-1085), never the
		// member-writable onboarding_events telemetry.
		expect(marker).toMatchObject({
			table: "audit_logs",
			resource_id: "phone-1",
			metadata: {
				source: "embedded_signup",
				wabaId: "waba-1",
				phoneNumberId: "phone-1",
				channelId: "channel-1",
			},
		});
		expect(JSON.stringify(marker)).not.toContain(BUSINESS_TOKEN);
	});

	it("(n) reports a preflight blocker instead of registering", async () => {
		wireHappyPath();
		getPhoneNumberStatusMock.mockResolvedValue({
			...PENDING_STATUS,
			codeVerificationStatus: "NOT_VERIFIED",
		});
		const response = await POST(makeRequest(validBody()));
		expect(response.status).toBe(200);
		const body = (await response.json()) as Record<string, unknown>;
		expect(body.phoneRegistered).toBe(false);
		expect(body.registrationError).toEqual({ error: "verification_required" });
		expect(registerPhoneNumberForCloudApiMock).not.toHaveBeenCalled();
	});
});
