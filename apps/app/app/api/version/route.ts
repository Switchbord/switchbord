import { APP_PACKAGE_VERSION, getAppVersionTag } from "@/lib/app-version";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const noStoreHeaders = {
	"Cache-Control": "no-store, no-cache, must-revalidate",
	"CDN-Cache-Control": "no-store",
	"Vercel-CDN-Cache-Control": "no-store",
};

export const GET = () =>
	Response.json(
		{
			version: getAppVersionTag(),
			packageVersion: APP_PACKAGE_VERSION,
		},
		{ headers: noStoreHeaders },
	);
