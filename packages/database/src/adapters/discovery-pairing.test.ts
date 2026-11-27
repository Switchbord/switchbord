import { createHmac, randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import type { Json } from "../../types";
import {
	readDiscoverySecretWithRevision,
	storeDiscoveryTokenWithRevision,
} from "../vault-store";
import {
	readDiscoverySignerPreview,
	savePairedDiscoveryToken,
} from "./discovery-pairing";
import { resolvePhoneDiscoveryCredentials } from "./provider-accounts";

vi.mock("../vault-store", async (original) => ({
	...(await original<typeof import("../vault-store")>()),
	readDiscoverySecretWithRevision: vi.fn(),
	storeDiscoveryTokenWithRevision: vi.fn(),
}));
vi.mock("../admin-client", () => ({ createAdminClient: () => admin }));

const ws = randomUUID();
const tokenKind = "meta-access-token";
const signerKind = "webhook-signing-secret";
type Stored = { secret: string; revision: string };
const next = (secret: string): Stored => ({ secret, revision: randomUUID() });
let token: Stored;
let signer: Stored | undefined;
let metadata: Record<string, Json>;
let storageError: boolean;
let beforePublish: (() => void) | undefined;
const admin = {
	from(table: string) {
		expect(table).toBe("workspaces");
		let update: typeof metadata | undefined;
		let timestamp: string | undefined;
		let projection: string;
		const chain = {
			select(columns: string) {
				projection = columns;
				return chain;
			},
			update(value: { metadata: typeof metadata }) {
				update = value.metadata;
				return chain;
			},
			eq(key: string, value: string) {
				if (key === "id") expect(value).toBe(ws);
				else if (key === "updated_at") timestamp = value;
				else throw new Error("unexpected filter");
				return chain;
			},
			async single() {
				if (storageError)
					return { data: null, error: { message: "synthetic storage error" } };
				if (update) {
					expect(timestamp).toBe("fixed");
					beforePublish?.();
					metadata = update;
					return { data: { id: ws }, error: null };
				}
				if (projection === "metadata, updated_at")
					return { data: { metadata, updated_at: "fixed" }, error: null };
				expect(projection).toBe("pair:metadata->phoneDiscoveryPair");
				return {
					data: { pair: metadata.phoneDiscoveryPair ?? null },
					error: null,
				};
			},
		};
		return chain;
	},
} as unknown as Parameters<typeof resolvePhoneDiscoveryCredentials>[0];
const resolve = () =>
	resolvePhoneDiscoveryCredentials(admin, { workspaceId: ws });
const save = (revision: string, secret = token.secret) =>
	savePairedDiscoveryToken({
		workspaceId: ws,
		actorUserId: randomUUID(),
		secret,
		discoverySignerRevision: revision,
	});
beforeEach(() => {
	vi.resetAllMocks();
	token = next(randomUUID());
	signer = next(randomUUID());
	metadata = { unrelated: true };
	storageError = false;
	beforePublish = undefined;
	vi.mocked(readDiscoverySecretWithRevision).mockImplementation(
		async (w, kind) => {
			expect(w).toBe(ws);
			return kind === tokenKind ? token : signer;
		},
	);
	vi.mocked(storeDiscoveryTokenWithRevision).mockImplementation(
		async ({ workspaceId, secret }) => {
			expect(workspaceId).toBe(ws);
			token = next(secret);
			return token.revision;
		},
	);
});
const pair = async () => {
	const preview = await readDiscoverySignerPreview(ws);
	if (!preview) throw new Error();
	await save(preview.revision);
};
const configuredSigner = () => {
	if (!signer) throw new Error("missing fixture");
	return signer;
};

it("keeps legacy bearer-only, pairs with an explicitly confirmed masked signer, never persists Graph proof", async () => {
	await expect(resolve()).resolves.toEqual({ accessToken: token.secret });
	expect(readDiscoverySecretWithRevision).not.toHaveBeenCalledWith(
		ws,
		signerKind,
	);
	const appSecret = configuredSigner().secret;
	await pair();
	await expect(resolve()).resolves.toEqual({
		accessToken: token.secret,
		appSecret,
	});
	expect(metadata.unrelated).toBe(true);
	const persisted = JSON.stringify(metadata);
	for (const value of [
		token.secret,
		appSecret,
		createHmac("sha256", appSecret).update(token.secret).digest("hex"),
	])
		expect(persisted).not.toContain(value);
});
it("requires fresh confirmation after signer rotation even with identical bytes and mask", async () => {
	await pair();
	const previous = configuredSigner();
	signer = next(previous.secret);
	await expect(resolve()).resolves.toEqual({ accessToken: token.secret });
	vi.mocked(storeDiscoveryTokenWithRevision).mockClear();
	await expect(save(previous.revision)).rejects.toThrow(
		"discovery_signer_changed",
	);
	expect(storeDiscoveryTokenWithRevision).not.toHaveBeenCalled();
	await pair();
	await expect(resolve()).resolves.toEqual({
		accessToken: token.secret,
		appSecret: previous.secret,
	});
});
it("a replacement between token commit and publication of the receipt cannot inherit it", async () => {
	beforePublish = () => {
		token = next(token.secret);
	};
	await expect(pair()).rejects.toThrow("discovery_credentials_changed");
	await expect(resolve()).resolves.toEqual({ accessToken: token.secret });
});
it("does not acknowledge a pair if the signer rotates while the token is being saved", async () => {
	beforePublish = () => {
		signer = next(configuredSigner().secret);
	};
	await expect(pair()).rejects.toThrow("discovery_credentials_changed");
	await expect(resolve()).resolves.toEqual({ accessToken: token.secret });
});
it("does not return the old pair if the token rotates during the signer read", async () => {
	await pair();
	vi.mocked(readDiscoverySecretWithRevision).mockImplementation(
		async (_ws, kind) => {
			if (kind === tokenKind) return token;
			token = next(token.secret);
			return signer;
		},
	);
	await expect(resolve()).rejects.toThrow("discovery_credentials_changed");
});
it("fails closed on a forged receipt, metadata read failure or signer read failure", async () => {
	await pair();
	const real = metadata.phoneDiscoveryPair as Record<string, Json>;
	metadata.phoneDiscoveryPair = { ...real, attestation: "0".repeat(64) };
	await expect(resolve()).rejects.toThrow("discovery_pair_invalid");
	metadata.phoneDiscoveryPair = real;
	storageError = true;
	await expect(resolve()).rejects.toThrow("discovery_pair_store_unavailable");
	storageError = false;
	vi.mocked(readDiscoverySecretWithRevision)
		.mockResolvedValueOnce(token)
		.mockRejectedValueOnce(new Error("vault_read_error"));
	await expect(resolve()).rejects.toThrow("vault_read_error");
	signer = undefined;
	await expect(resolve()).resolves.toEqual({ accessToken: token.secret });
});
it("an unsuccessful receipt write cannot authorize the already-committed replacement", async () => {
	await pair();
	vi.mocked(storeDiscoveryTokenWithRevision).mockImplementationOnce(
		async ({ secret }) => {
			token = next(secret);
			storageError = true;
			return token.revision;
		},
	);
	await expect(save(configuredSigner().revision)).rejects.toThrow(
		"discovery_pair_store_unavailable",
	);
	storageError = false;
	await expect(resolve()).resolves.toEqual({ accessToken: token.secret });
});
