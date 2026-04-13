const apiKeysMissingTableMarkers = [
	"could not find table",
	"schema cache",
	"pgrst205",
	"does not exist",
] as const;

export const API_KEYS_MIGRATION_REQUIRED_ERROR = [
	"api",
	"keys",
	"migration",
	"required",
].join("_");

export const API_KEYS_MIGRATION_REQUIRED_MESSAGE =
	"This feature is unavailable until the latest database migrations are applied. Ask an administrator to run migrations, then retry.";

export const isApiKeysTableMissingError = (error: unknown): boolean => {
	if (!(error instanceof Error)) {
		return false;
	}

	const message = error.message.toLowerCase();
	if (!message.includes("api_keys")) {
		return false;
	}

	return apiKeysMissingTableMarkers.some((marker) => message.includes(marker));
};
