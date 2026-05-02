import rootPackage from "../../../package.json";

export const APP_PACKAGE_VERSION = rootPackage.version;

const shortSha = (value: string | undefined) => {
	const normalized = value?.trim();
	return normalized ? normalized.slice(0, 12) : null;
};

export const resolveAppBuildId = () =>
	shortSha(process.env.BUILD_VERSION) ??
	shortSha(process.env.VERCEL_GIT_COMMIT_SHA) ??
	shortSha(process.env.RAILWAY_GIT_COMMIT_SHA) ??
	shortSha(process.env.GITHUB_SHA) ??
	shortSha(process.env.npm_package_version) ??
	"dev";

export const getAppVersionTag = () =>
	`${APP_PACKAGE_VERSION}+${resolveAppBuildId()}`;
