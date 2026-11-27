/**
 * BORD-1113 (A8, C4): the VAULT_BACKEND=kms store.
 *
 * Every database access is a service-role RPC through the supabase-js admin
 * client (no pg.Pool, no SUPABASE_DB_URL), so the same code runs against
 * Supabase and, with DB_BACKEND=bridge, against Aurora behind the PostgREST
 * bridge. The RPCs live in
 * supabase/migrations/20261118201300_tenant_secret_envelopes.sql:
 * SECURITY DEFINER, empty search_path, EXECUTE for service_role only, plus an
 * in-function auth.role() = 'service_role' check. The read RPC writes one
 * app_private.tenant_secret_reads row per call in the same round trip; the
 * caller's in-process cache (vault-store.ts) keeps that to one per cache miss.
 */
import { createHash } from "node:crypto";
import type {
	CredentialValidationStatus,
	WorkspaceSecretKind,
} from "@repo/domain";
import { createAdminClient } from "../admin-client";
import { createAwsTenantSecretsKms } from "./aws-kms";
import { resolveTenantSecretsConfig, type TenantSecretsConfig } from "./config";
import {
	buildEncryptionContext,
	openTenantSecret,
	type SealedEnvelope,
	sealTenantSecret,
	type TenantSecretsKms,
	verifyTokenLookupHash,
} from "./envelope";

export const TENANT_SECRET_RPCS = [
	"sb_tenant_secret_read",
	"sb_tenant_secret_upsert",
	"sb_tenant_secret_list_bindings",
	"sb_tenant_secret_update_validation",
	"sb_tenant_secret_resolve_verify_token",
] as const;

type RpcResult = {
	readonly data: unknown;
	readonly error: { readonly message: string } | null;
};
type RpcFn = (
	fn: (typeof TENANT_SECRET_RPCS)[number],
	args: Record<string, unknown>,
) => PromiseLike<RpcResult>;

/** A supabase-js client (service role) or a test double with the same rpc(). */
export type TenantSecretRpcClient = { readonly rpc: unknown };

/** Same shape as the bindings rows vault-store.ts maps with toBinding(). */
export type TenantSecretBindingRow = {
	readonly secret_kind: WorkspaceSecretKind;
	readonly masked_hint: string | null;
	readonly last_validated_at: string | null;
	readonly validation_status: CredentialValidationStatus;
	readonly last_error_code: string | null;
	readonly last_error_message: string | null;
	readonly last_validated_details: string | null;
	readonly rotated_at: string | null;
};

type ReadInput = {
	readonly workspaceId: string;
	readonly kind: WorkspaceSecretKind;
};

type StoreInput = ReadInput & {
	readonly secret: string;
	readonly maskedHint: string;
	readonly actorUserId?: string;
};

type RevisionedSecret = { readonly secret: string; readonly revision: string };

export type KmsTenantSecretStore = {
	read(input: ReadInput): Promise<string | undefined>;
	readWithRevision(input: ReadInput): Promise<RevisionedSecret | undefined>;
	store(input: StoreInput): Promise<void>;
	storeWithRevision(input: StoreInput): Promise<string>;
	listBindings(workspaceId: string): Promise<readonly TenantSecretBindingRow[]>;
	updateValidation(input: {
		readonly workspaceId: string;
		readonly kind: WorkspaceSecretKind;
		readonly validationStatus: CredentialValidationStatus;
		readonly lastErrorCode?: string;
		readonly errorMessage?: string;
		readonly validationDetails?: Readonly<Record<string, unknown>>;
	}): Promise<void>;
	resolveWorkspaceByVerifyToken(token: string): Promise<string | undefined>;
};

export type KmsTenantSecretStoreDeps = {
	/** Defaults to the service-role admin client. */
	readonly client?: () => TenantSecretRpcClient;
	/** Defaults to the AWS KMS adapter (lazy SDK import, one client per config). */
	readonly kms?: (config: TenantSecretsConfig) => TenantSecretsKms;
	readonly env?: () => Readonly<Record<string, string | undefined>>;
};

let sharedAwsKms: { signature: string; kms: TenantSecretsKms } | undefined;

const defaultKms = (config: TenantSecretsConfig): TenantSecretsKms => {
	const signature = [
		config.region,
		config.credentialSource,
		config.roleArn ?? "",
	].join("|");
	if (sharedAwsKms?.signature !== signature) {
		sharedAwsKms = { signature, kms: createAwsTenantSecretsKms(config) };
	}
	return sharedAwsKms.kms;
};

const base64 = (value: Uint8Array) => Buffer.from(value).toString("base64");

// Only this digest is disclosable. It identifies a seal, not its plaintext;
// the IV and tag have fixed widths, so the binary encoding is unambiguous.
const envelopeRevision = (envelope: SealedEnvelope): string =>
	createHash("sha256")
		.update("sb12-tenant-secret-revision:v1\0")
		.update(envelope.encryptedDataKey)
		.update(envelope.iv)
		.update(envelope.authTag)
		.digest("hex");

const parseEnvelope = (data: unknown): SealedEnvelope => {
	const row = data as Record<string, unknown> | null;
	const field = (name: string): Buffer => {
		const value = row?.[name];
		if (typeof value !== "string" || value.length === 0) {
			throw new Error("vault_envelope_invalid: malformed envelope row");
		}
		return Buffer.from(value, "base64");
	};
	const kmsKeyArn = row?.kms_key_arn;
	const contextVersion = row?.context_version;
	if (typeof kmsKeyArn !== "string" || typeof contextVersion !== "number") {
		throw new Error("vault_envelope_invalid: malformed envelope row");
	}
	return {
		kmsKeyArn,
		encryptedDataKey: field("encrypted_data_key"),
		iv: field("iv"),
		ciphertext: field("ciphertext"),
		authTag: field("auth_tag"),
		contextVersion,
	};
};

export const createKmsTenantSecretStore = (
	deps: KmsTenantSecretStoreDeps = {},
): KmsTenantSecretStore => {
	const getClient = deps.client ?? createAdminClient;
	const getKms = deps.kms ?? defaultKms;
	const getEnv = deps.env ?? (() => process.env);

	const rpc: RpcFn = async (fn, args) => {
		const client = getClient() as TenantSecretRpcClient;
		const call = (client.rpc as RpcFn).bind(client);
		const result = await call(fn, args);
		if (result.error) {
			// Same prefix as the Vault path: never cached, never "missing".
			throw new Error(`vault_rpc_error: ${result.error.message}`);
		}
		return result;
	};

	const readWithRevision = async ({
		workspaceId,
		kind,
	}: ReadInput): Promise<RevisionedSecret | undefined> => {
		buildEncryptionContext(workspaceId, kind);
		const config = resolveTenantSecretsConfig(getEnv());
		const kms = getKms(config);
		const { data } = await rpc("sb_tenant_secret_read", {
			p_workspace_id: workspaceId,
			p_secret_kind: kind,
			p_reader: config.reader,
		});
		if (data === null || data === undefined) {
			return undefined;
		}
		const envelope = parseEnvelope(data);
		const plaintext = await openTenantSecret({
			kms,
			keyId: config.keyId,
			workspaceId,
			kind,
			envelope,
		});
		const secret = plaintext.trim();
		return secret
			? { secret, revision: envelopeRevision(envelope) }
			: undefined;
	};

	const storeWithRevision = async ({
		workspaceId,
		kind,
		secret,
		maskedHint,
		actorUserId,
	}: StoreInput): Promise<string> => {
		const config = resolveTenantSecretsConfig(getEnv());
		const sealed = await sealTenantSecret({
			kms: getKms(config),
			keyId: config.keyId,
			workspaceId,
			kind,
			plaintext: secret,
		});
		await rpc("sb_tenant_secret_upsert", {
			p_workspace_id: workspaceId,
			p_secret_kind: kind,
			p_kms_key_arn: sealed.kmsKeyArn,
			p_encrypted_data_key: base64(sealed.encryptedDataKey),
			p_iv: base64(sealed.iv),
			p_ciphertext: base64(sealed.ciphertext),
			p_auth_tag: base64(sealed.authTag),
			p_context_version: sealed.contextVersion,
			p_lookup_sha256:
				kind === "meta-verify-token"
					? base64(verifyTokenLookupHash(secret))
					: null,
			p_masked_hint: maskedHint,
			p_actor_user_id: actorUserId ?? null,
		});
		return envelopeRevision(sealed);
	};

	return {
		readWithRevision,
		async read(input) {
			return (await readWithRevision(input))?.secret;
		},
		storeWithRevision,
		async store(input) {
			await storeWithRevision(input);
		},

		async listBindings(workspaceId) {
			const { data } = await rpc("sb_tenant_secret_list_bindings", {
				p_workspace_id: workspaceId,
			});
			return Array.isArray(data) ? (data as TenantSecretBindingRow[]) : [];
		},

		async updateValidation(input) {
			await rpc("sb_tenant_secret_update_validation", {
				p_workspace_id: input.workspaceId,
				p_secret_kind: input.kind,
				p_validation_status: input.validationStatus,
				p_last_error_code: input.lastErrorCode ?? null,
				p_last_error_message: input.errorMessage ?? null,
				p_last_validated_details: input.validationDetails ?? null,
			});
		},

		async resolveWorkspaceByVerifyToken(token) {
			const { data } = await rpc("sb_tenant_secret_resolve_verify_token", {
				p_lookup_sha256: base64(verifyTokenLookupHash(token)),
			});
			return typeof data === "string" && data ? data : undefined;
		},
	};
};
