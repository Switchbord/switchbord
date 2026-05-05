import { createAdminClient } from "@repo/database";
import { APP_PACKAGE_VERSION, getAppVersionTag } from "@/lib/app-version";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const noStoreHeaders = {
	"Cache-Control": "no-store, no-cache, must-revalidate",
	"CDN-Cache-Control": "no-store",
	"Vercel-CDN-Cache-Control": "no-store",
};

// In-memory guard so a single warm serverless instance doesn't hammer Supabase
// with an upsert on every /api/version request. Cold starts will retry once.
let lastUpsertedVersion: string | null = null;

const recordReleaseIfNew = async (version: string) => {
	if (lastUpsertedVersion === version) return;
	try {
		const admin = createAdminClient();
		// Upsert on unique(version) — insert-if-missing, no-op-if-present. A
		// fresh INSERT fires postgres_changes INSERT to all subscribed clients;
		// subsequent requests for the same version are no-ops after the first.
		// biome-ignore lint/suspicious/noExplicitAny: app_releases types regenerate after migrations apply in preview/prod.
		const { error } = await (admin as any)
			.from("app_releases")
			.upsert({ version }, { onConflict: "version", ignoreDuplicates: true });
		if (!error) {
			lastUpsertedVersion = version;
		}
	} catch {
		// Never fail the health-check-style /api/version response on a DB hiccup.
	}
};

export const GET = async () => {
	const version = getAppVersionTag();
	// Fire-and-forget; the response does not depend on the DB write succeeding.
	void recordReleaseIfNew(version);
	return Response.json(
		{
			version,
			packageVersion: APP_PACKAGE_VERSION,
		},
		{ headers: noStoreHeaders },
	);
};
