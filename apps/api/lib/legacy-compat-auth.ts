import { createHash, timingSafeEqual } from "node:crypto";

const LEGACY_COMPAT_SECRET_HEADER = "x-switchbord-compat-secret";

const digestSecret = (value: string) =>
	createHash("sha256").update(value).digest();

const readConfiguredSecret = () =>
	process.env.SWITCHBORD_LEGACY_COMPAT_SECRET ?? process.env.INTERNAL_API_KEY;

export const validateLegacyCompatSecret = (request: Request) => {
	const configuredSecret = readConfiguredSecret();
	if (!configuredSecret) {
		return false;
	}

	const providedSecret = request.headers.get(LEGACY_COMPAT_SECRET_HEADER);
	if (!providedSecret) {
		return false;
	}

	return timingSafeEqual(
		digestSecret(providedSecret),
		digestSecret(configuredSecret),
	);
};

export const rejectUnauthorizedLegacyCompatRequest = () =>
	Response.json({ error: "unauthorized" }, { status: 401 });
