import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types";
import { createAdminClient } from "../admin-client";
import {
	maskSecret,
	readDiscoverySecretWithRevision,
	storeDiscoveryTokenWithRevision,
} from "../vault-store";

const FIELD = "phoneDiscoveryPair";
const SIGNER = "webhook-signing-secret";
const DEFAULT_TOKEN = "meta-access-token";
type Versioned = { secret: string; revision: string };
const isObject = (
	value: Json | undefined,
): value is { [key: string]: Json | undefined } =>
	!!value && typeof value === "object" && !Array.isArray(value);

// Workspace metadata is NOT a trust boundary. This MAC authenticates only
// this workspace, this use, and these two physical writes. It isn't a Graph
// proof, and neither credential (nor a hash of its plaintext) is published.
const receipt = (workspaceId: string, token: Versioned, signer: Versioned) =>
	createHmac("sha256", signer.secret)
		.update(
			JSON.stringify([
				"switchbord:phone-discovery:pair:v1",
				workspaceId,
				token.revision,
				signer.revision,
				token.secret,
			]),
		)
		.digest("hex");

const readSigner = async (
	workspaceId: string,
): Promise<Versioned | undefined> => {
	const value = await readDiscoverySecretWithRevision(workspaceId, SIGNER);
	return value?.revision
		? { secret: value.secret, revision: value.revision }
		: undefined;
};

export const readDiscoverySignerPreview = async (workspaceId: string) => {
	const signer = await readSigner(workspaceId);
	return signer
		? { maskedHint: maskSecret(signer.secret), revision: signer.revision }
		: null;
};

export const savePairedDiscoveryToken = async (input: {
	workspaceId: string;
	actorUserId: string;
	secret: string;
	discoverySignerRevision: string;
}) => {
	const { workspaceId, actorUserId, discoverySignerRevision } = input;
	const signer = await readSigner(workspaceId).catch(() => {
		throw new Error("discovery_pair_store_unavailable");
	});
	if (!signer || signer.revision !== discoverySignerRevision)
		throw new Error("discovery_signer_changed");
	let confirmed = false;
	try {
		const admin = createAdminClient();
		const snapshot = await admin
			.from("workspaces")
			.select("metadata, updated_at")
			.eq("id", workspaceId)
			.single();
		if (snapshot.error || !snapshot.data || !isObject(snapshot.data.metadata))
			throw new Error();
		const secret = input.secret.trim();
		const revision = await storeDiscoveryTokenWithRevision({
			workspaceId,
			actorUserId,
			secret,
		});
		// updated_at (maintained by trg_workspaces_updated_at) guards the merge
		// with unrelated Settings edits. It does NOT identify either credential.
		// If a write races, a receipt can only attest our own committed token.
		const write = await admin
			.from("workspaces")
			.update({
				metadata: {
					...snapshot.data.metadata,
					[FIELD]: {
						tokenRevision: revision,
						signerRevision: signer.revision,
						attestation: receipt(workspaceId, { secret, revision }, signer),
					},
				},
			})
			.eq("id", workspaceId)
			.eq("updated_at", snapshot.data.updated_at)
			.select("id")
			.single();
		if (write.error || !write.data) throw new Error();
		// Don't acknowledge a pair that was displaced while the receipt was
		// being published. Use exactly the same checks as discovery.
		confirmed = !!(await readAttestedDiscoverySigner(admin, workspaceId, {
			secret,
			revision,
		}));
	} catch (error) {
		if (
			error instanceof Error &&
			error.message === "discovery_credentials_changed"
		)
			throw error;
		throw new Error("discovery_pair_store_unavailable");
	}
	if (!confirmed) throw new Error("discovery_credentials_changed");
};

export const readAttestedDiscoverySigner = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	token: Versioned,
) => {
	const { data, error } = await admin
		.from("workspaces")
		.select(`pair:metadata->${FIELD}`)
		.eq("id", workspaceId)
		.single();
	if (error || !data) throw new Error("discovery_pair_store_unavailable");
	const pair = data.pair;
	if (pair === null) return undefined;
	if (
		!isObject(pair) ||
		typeof pair.tokenRevision !== "string" ||
		typeof pair.signerRevision !== "string" ||
		typeof pair.attestation !== "string"
	)
		throw new Error("discovery_pair_invalid");
	if (pair.tokenRevision !== token.revision) return undefined; // Another physical write, including Embedded Signup.
	const signer = await readSigner(workspaceId);
	if (!signer || signer.revision !== pair.signerRevision) return undefined;
	const expected = Buffer.from(receipt(workspaceId, token, signer));
	const observed = Buffer.from(pair.attestation);
	if (
		observed.length !== expected.length ||
		!timingSafeEqual(expected, observed)
	)
		throw new Error("discovery_pair_invalid");
	// Bracket the signer read: a replacement during resolution means retry
	// from account selection, never send a proof assembled across snapshots.
	const current = await readDiscoverySecretWithRevision(
		workspaceId,
		DEFAULT_TOKEN,
	);
	if (current?.revision !== token.revision)
		throw new Error("discovery_credentials_changed");
	return signer.secret;
};
