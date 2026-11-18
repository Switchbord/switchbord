/**
 * Test support for the ticket and authorizer suites: key pairs generated at
 * test time (no key material in the repository) and a raw compact-JWS forger,
 * so tests can build hostile tokens (other algorithms, extra header fields,
 * non-canonical JSON) that `mintRealtimeTicket` refuses to produce.
 */
import {
	createHmac,
	generateKeyPairSync,
	type KeyObject,
	sign,
} from "node:crypto";

export type KeyPair = {
	readonly publicKey: KeyObject;
	readonly privateKey: KeyObject;
};

export const generateP256KeyPair = (): KeyPair =>
	generateKeyPairSync("ec", { namedCurve: "P-256" });

export const generateP384KeyPair = (): KeyPair =>
	generateKeyPairSync("ec", { namedCurve: "P-384" });

export const generateRsaKeyPair = (): KeyPair =>
	generateKeyPairSync("rsa", { modulusLength: 2048 });

export const spkiPem = (key: KeyObject): string =>
	key.export({ type: "spki", format: "pem" }).toString();

export const pkcs8Pem = (key: KeyObject): string =>
	key.export({ type: "pkcs8", format: "pem" }).toString();

export const b64url = (value: string | Uint8Array): string =>
	(typeof value === "string"
		? Buffer.from(value, "utf8")
		: Buffer.from(value)
	).toString("base64url");

export type Signer = (signingInput: string) => Uint8Array;

export const es256Signer =
	(privateKey: KeyObject): Signer =>
	(input) =>
		sign("sha256", Buffer.from(input, "ascii"), {
			key: privateKey,
			dsaEncoding: "ieee-p1363",
		});

/** ES256 with the DER signature encoding (≈ 70 bytes instead of 64). */
export const es256DerSigner =
	(privateKey: KeyObject): Signer =>
	(input) =>
		sign("sha256", Buffer.from(input, "ascii"), privateKey);

export const es384Signer =
	(privateKey: KeyObject): Signer =>
	(input) =>
		sign("sha384", Buffer.from(input, "ascii"), {
			key: privateKey,
			dsaEncoding: "ieee-p1363",
		});

export const rs256Signer =
	(privateKey: KeyObject): Signer =>
	(input) =>
		sign("sha256", Buffer.from(input, "ascii"), privateKey);

/** HS256 keyed with arbitrary text (the classic "public key as HMAC secret" confusion). */
export const hs256Signer =
	(macKeyText: string): Signer =>
	(input) =>
		createHmac("sha256", macKeyText).update(input).digest();

export const emptySigner: Signer = () => new Uint8Array();

/** A compact JWS from raw header and payload JSON text, signed by `signer`. */
export const forgeCompact = (
	headerJson: string,
	payloadJson: string,
	signer: Signer,
): string => {
	const signingInput = `${b64url(headerJson)}.${b64url(payloadJson)}`;
	return `${signingInput}.${b64url(signer(signingInput))}`;
};

/** A compact JWS from header and claim objects (serialized with `JSON.stringify`). */
export const forgeTicket = (
	header: Record<string, unknown>,
	claims: Record<string, unknown>,
	signer: Signer,
): string =>
	forgeCompact(JSON.stringify(header), JSON.stringify(claims), signer);
