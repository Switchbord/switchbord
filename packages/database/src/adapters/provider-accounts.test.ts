import { beforeEach, describe, expect, it, vi } from "vitest";

// Deterministic vault: token per kind, no pg/Supabase.
const secretByKind = new Map<string, string | undefined>();
vi.mock("../vault-store", () => ({
	readDiscoverySecretWithRevision: vi.fn(async (_ws: string, kind: string) => {
		const secret = secretByKind.get(kind);
		return secret ? { secret } : undefined;
	}),
	readStoredWorkspaceSecret: vi.fn(async (input: { kind: string }) =>
		secretByKind.get(input.kind),
	),
	readWorkspaceSecret: vi.fn(
		async (input: { kind: string; fallbackValue?: string }) =>
			secretByKind.has(input.kind)
				? secretByKind.get(input.kind)
				: input.fallbackValue,
	),
}));

// keys() supplies the env fallback token.
const envKeys: { WHATSAPP_META_ACCESS_TOKEN?: string; SELF_HOSTED?: string } =
	{};
vi.mock("../../keys", () => ({ keys: () => envKeys }));
// deployment-mode.ts counts workspaces; here the deployment is one tenant
// unless a test says otherwise.
const deployment = vi.hoisted(() => ({ workspaces: 1 }));
vi.mock("../deployment-mode", () => ({
	isSingleTenantSelfHosted: async () =>
		envKeys.SELF_HOSTED === "true" && deployment.workspaces <= 1,
}));

import {
	readDiscoverySecretWithRevision,
	readStoredWorkspaceSecret,
} from "../vault-store";
import {
	allocateWabaTokenSlotKind,
	resolveChannelAccessToken,
	resolvePhoneDiscoveryCredentials,
	resolveWabaManagementAccessToken,
	WABA_TOKEN_SLOT_KINDS,
} from "./provider-accounts";

// ── Minimal Supabase admin mock ───────────────────────────────────
// Supports the .from(table).select(...).eq(...).maybeSingle() chains used by
// resolveWhatsappProviderAccountForChannel and readWhatsappProviderAccountById.
type Row = Record<string, unknown> | null;
const makeAdmin = (rows: { channel?: Row; providerAccount?: Row }) => {
	const makeChain = (result: { data: Row; error: null }) => {
		const chain: Record<string, unknown> = {};
		for (const m of ["select", "eq"]) {
			chain[m] = () => chain;
		}
		chain.maybeSingle = async () => result;
		chain.single = async () => result;
		return chain;
	};
	return {
		from(table: string) {
			if (table === "channels") {
				return makeChain({ data: rows.channel ?? null, error: null });
			}
			if (table === "whatsapp_provider_accounts") {
				return makeChain({ data: rows.providerAccount ?? null, error: null });
			}
			return makeChain({ data: null, error: null });
		},
		// biome-ignore lint/suspicious/noExplicitAny: test mock
	} as any;
};

const WS = "ws-1";
const CH = "channel-1";
const WABA = "waba-1";

beforeEach(() => {
	secretByKind.clear();
	envKeys.WHATSAPP_META_ACCESS_TOKEN = undefined;
	envKeys.SELF_HOSTED = undefined;
	deployment.workspaces = 1;
});

describe("WABA management credentials", () => {
	const adminWithAccount = (
		options: { fail?: boolean; slot?: string } = {},
	) => {
		const account = {
			id: "slot-account",
			workspace_id: WS,
			waba_id: WABA,
			is_active: true,
			credential_secret_kind: options.slot ?? "meta-access-token-2",
		};
		const chain = {
			select: () => chain,
			eq: () => chain,
			order: (column: string) =>
				column === "created_at"
					? Promise.resolve({
							data: [account],
							error: options.fail ? { message: "lookup failed" } : null,
						})
					: chain,
		};
		return { from: () => chain } as unknown as Parameters<
			typeof resolveWabaManagementAccessToken
		>[0];
	};

	it("prefers the WABA slot, then the workspace default, never hosted env", async () => {
		envKeys.WHATSAPP_META_ACCESS_TOKEN = "synthetic-env";
		secretByKind.set("meta-access-token-2", "synthetic-slot");
		const resolve = () =>
			resolveWabaManagementAccessToken(adminWithAccount(), {
				workspaceId: WS,
				wabaId: WABA,
			});
		await expect(resolve()).resolves.toBe("synthetic-slot");
		secretByKind.set("meta-access-token-2", "  ");
		secretByKind.set("meta-access-token", "synthetic-default");
		await expect(resolve()).resolves.toBe("synthetic-default");
		secretByKind.clear();
		await expect(resolve()).resolves.toBeUndefined();
		envKeys.SELF_HOSTED = "true";
		await expect(resolve()).resolves.toBe("synthetic-env");
		// Fail safe: SELF_HOSTED=true on a multi-tenant database never makes the
		// env token every workspace's token.
		deployment.workspaces = 2;
		await expect(resolve()).resolves.toBeUndefined();
	});

	it("never infers a pair from the slot, legacy default, or equal env token", async () => {
		const accessToken = "same synthetic token";
		const appSecret = "synthetic signer";
		const read = vi.mocked(readStoredWorkspaceSecret);
		const resolve = async () => {
			read.mockClear();
			vi.mocked(readDiscoverySecretWithRevision).mockClear();
			return resolvePhoneDiscoveryCredentials(adminWithAccount(), {
				workspaceId: WS,
				wabaId: WABA,
			});
		};
		const reads = () =>
			read.mock.calls.map(([input]) => {
				expect(input.workspaceId).toBe(WS);
				return input.kind;
			});
		envKeys.SELF_HOSTED = "true";
		envKeys.WHATSAPP_META_ACCESS_TOKEN = accessToken;
		secretByKind.set("meta-access-token", accessToken);
		secretByKind.set("meta-access-token-2", accessToken);
		secretByKind.set("webhook-signing-secret", appSecret);
		await expect(resolve()).resolves.toEqual({ accessToken });
		expect(reads()).toEqual(["meta-access-token-2"]);
		expect(readDiscoverySecretWithRevision).not.toHaveBeenCalled();
		secretByKind.delete("meta-access-token-2");
		await expect(resolve()).resolves.toEqual({ accessToken });
		expect(reads()).toEqual(["meta-access-token-2"]);
		expect(vi.mocked(readDiscoverySecretWithRevision).mock.calls).toEqual([
			[WS, "meta-access-token"],
		]);
		secretByKind.delete("meta-access-token");
		await expect(resolve()).resolves.toEqual({ accessToken });
		expect(reads()).toEqual(["meta-access-token-2"]);
		envKeys.SELF_HOSTED = undefined;
		await expect(resolve()).resolves.toBeUndefined();
		expect(reads()).toEqual(["meta-access-token-2"]);
	});

	it("preserves a default with no signer but never downgrades on a vault read failure", async () => {
		const accessToken = "synthetic default";
		secretByKind.set("meta-access-token", accessToken);
		const resolve = () =>
			resolvePhoneDiscoveryCredentials(adminWithAccount(), { workspaceId: WS });
		await expect(resolve()).resolves.toEqual({ accessToken });
		vi.mocked(readDiscoverySecretWithRevision).mockRejectedValueOnce(
			new Error("vault_read_error"),
		);
		await expect(resolve()).rejects.toThrow("vault_read_error");
	});
	it("rejects an unexpected account credential kind before any secret read", async () => {
		vi.clearAllMocks();
		await expect(
			resolvePhoneDiscoveryCredentials(
				adminWithAccount({ slot: "meta-verify-token" }),
				{ workspaceId: WS, wabaId: WABA },
			),
		).rejects.toThrow("invalid_waba_token_slot");
		expect(readStoredWorkspaceSecret).not.toHaveBeenCalled();
		expect(readDiscoverySecretWithRevision).not.toHaveBeenCalled();
	});

	it("fails closed if the WABA-account lookup fails", async () => {
		secretByKind.set("meta-access-token", "synthetic-default");
		await expect(
			resolveWabaManagementAccessToken(adminWithAccount({ fail: true }), {
				workspaceId: WS,
				wabaId: WABA,
			}),
		).rejects.toThrow("lookup failed");
	});
});

describe("allocateWabaTokenSlotKind", () => {
	it("picks the first free slot", () => {
		expect(allocateWabaTokenSlotKind([])).toBe("meta-access-token-2");
		expect(allocateWabaTokenSlotKind(["meta-access-token-2"])).toBe(
			"meta-access-token-3",
		);
		expect(
			allocateWabaTokenSlotKind([
				"meta-access-token",
				"meta-access-token-2",
				"meta-access-token-4",
			]),
		).toBe("meta-access-token-3");
	});

	it("throws when every slot is taken", () => {
		expect(() => allocateWabaTokenSlotKind(WABA_TOKEN_SLOT_KINDS)).toThrow(
			/token_slots_exhausted/,
		);
	});
});

describe("resolveChannelAccessToken", () => {
	it("uses the workspace-default token for a default provider account", async () => {
		secretByKind.set("meta-access-token", "DEFAULT_TOKEN");
		const admin = makeAdmin({
			channel: {
				id: CH,
				workspace_id: WS,
				waba_id: WABA,
				phone_number_id: "phone-1",
				display_name: "Acme",
				provider_account_id: "pa-1",
			},
			providerAccount: {
				id: "pa-1",
				workspace_id: WS,
				provider: "meta_whatsapp_cloud",
				waba_id: WABA,
				display_name: "Acme",
				credential_secret_kind: "meta-access-token",
				is_default: true,
				is_active: true,
				metadata: {},
				created_at: "2026-01-01",
				updated_at: "2026-01-01",
			},
		});
		const token = await resolveChannelAccessToken(admin, {
			workspaceId: WS,
			channelId: CH,
		});
		expect(token).toBe("DEFAULT_TOKEN");
	});

	it("uses the per-WABA slot token for a non-default provider account", async () => {
		secretByKind.set("meta-access-token", "DEFAULT_TOKEN");
		secretByKind.set("meta-access-token-2", "SLOT2_TOKEN");
		const admin = makeAdmin({
			channel: {
				id: CH,
				workspace_id: WS,
				waba_id: WABA,
				phone_number_id: "phone-2",
				display_name: "Beta",
				provider_account_id: "pa-2",
			},
			providerAccount: {
				id: "pa-2",
				workspace_id: WS,
				provider: "meta_whatsapp_cloud",
				waba_id: WABA,
				display_name: "Beta",
				credential_secret_kind: "meta-access-token-2",
				is_default: false,
				is_active: true,
				metadata: {},
				created_at: "2026-01-01",
				updated_at: "2026-01-01",
			},
		});
		const token = await resolveChannelAccessToken(admin, {
			workspaceId: WS,
			channelId: CH,
		});
		expect(token).toBe("SLOT2_TOKEN");
	});

	it("falls back to the workspace-default token when a slot is unpopulated", async () => {
		secretByKind.set("meta-access-token", "DEFAULT_TOKEN");
		// meta-access-token-2 intentionally NOT set.
		const admin = makeAdmin({
			channel: {
				id: CH,
				workspace_id: WS,
				waba_id: WABA,
				phone_number_id: "phone-2",
				display_name: "Beta",
				provider_account_id: "pa-2",
			},
			providerAccount: {
				id: "pa-2",
				workspace_id: WS,
				provider: "meta_whatsapp_cloud",
				waba_id: WABA,
				display_name: "Beta",
				credential_secret_kind: "meta-access-token-2",
				is_default: false,
				is_active: true,
				metadata: {},
				created_at: "2026-01-01",
				updated_at: "2026-01-01",
			},
		});
		const token = await resolveChannelAccessToken(admin, {
			workspaceId: WS,
			channelId: CH,
		});
		expect(token).toBe("DEFAULT_TOKEN");
	});

	it("falls back to the workspace token when no channelId is given", async () => {
		secretByKind.set("meta-access-token", "DEFAULT_TOKEN");
		const admin = makeAdmin({});
		const token = await resolveChannelAccessToken(admin, { workspaceId: WS });
		expect(token).toBe("DEFAULT_TOKEN");
	});

	it("falls back to env when the vault has nothing", async () => {
		envKeys.WHATSAPP_META_ACCESS_TOKEN = "ENV_TOKEN";
		const admin = makeAdmin({});
		const token = await resolveChannelAccessToken(admin, { workspaceId: WS });
		expect(token).toBe("ENV_TOKEN");
	});
});
