/**
 * BORD-1113 (A8, C4): tenant secrets on a KMS envelope (VAULT_BACKEND=kms).
 * vault-store.ts dispatches here; its TTL cache, negative cache, singleflight
 * and generation guard wrap this backend exactly like the Vault one.
 */
import {
	createKmsTenantSecretStore,
	type KmsTenantSecretStore,
} from "./kms-store";

export {
	DEFAULT_TENANT_SECRETS_KMS_KEY_ID,
	DEFAULT_TENANT_SECRETS_REGION,
	resolveTenantSecretReader,
	resolveTenantSecretsConfig,
	resolveVaultBackend,
	type TenantSecretsConfig,
	type VaultBackend,
} from "./config";
export {
	buildEncryptionContext,
	canonicalAad,
	decryptWithDataKey,
	ENCRYPTION_PURPOSE,
	ENVELOPE_CONTEXT_VERSION,
	type EncryptionContext,
	encryptWithDataKey,
	openTenantSecret,
	type SealedEnvelope,
	sealTenantSecret,
	type TenantSecretsKms,
	verifyTokenLookupHash,
} from "./envelope";
export {
	createKmsTenantSecretStore,
	type KmsTenantSecretStore,
	type KmsTenantSecretStoreDeps,
	TENANT_SECRET_RPCS,
	type TenantSecretBindingRow,
	type TenantSecretRpcClient,
} from "./kms-store";

let overrideStore: KmsTenantSecretStore | undefined;
let sharedStore: KmsTenantSecretStore | undefined;

/** The process-wide KMS store (created on first use; no AWS call until a read/write). */
export const getKmsTenantSecretStore = (): KmsTenantSecretStore => {
	if (overrideStore) {
		return overrideStore;
	}
	sharedStore ??= createKmsTenantSecretStore();
	return sharedStore;
};

/** Test seam: replace (or with undefined, restore) the process-wide store. */
export const _setKmsTenantSecretStoreForTests = (
	store: KmsTenantSecretStore | undefined,
): void => {
	overrideStore = store;
};
