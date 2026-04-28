import type { Route } from "next";

const APP_ORIGIN = "https://app.switchbord.ai";

const hasUnsafePathCharacters = (value: string): boolean => {
	if (value.includes("\\")) return true;

	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code <= 31 || code === 127) return true;
	}

	return false;
};

export const parseSafeNextPath = (candidate: string | null): URL | null => {
	if (!candidate?.startsWith("/") || candidate.startsWith("//")) {
		return null;
	}

	if (hasUnsafePathCharacters(candidate) || /%2f/i.test(candidate)) {
		return null;
	}

	let decodedCandidate = candidate;
	try {
		decodedCandidate = decodeURIComponent(candidate);
	} catch {
		return null;
	}

	if (
		hasUnsafePathCharacters(decodedCandidate) ||
		!decodedCandidate.startsWith("/") ||
		decodedCandidate.startsWith("//")
	) {
		return null;
	}

	const decodedUrl = new URL(decodedCandidate, APP_ORIGIN);
	const decodedCanonical = `${decodedUrl.pathname}${decodedUrl.search}${decodedUrl.hash}`;
	if (
		decodedUrl.origin !== APP_ORIGIN ||
		decodedCanonical !== decodedCandidate
	) {
		return null;
	}

	const url = new URL(candidate, APP_ORIGIN);
	if (url.origin !== APP_ORIGIN) {
		return null;
	}

	const canonical = `${url.pathname}${url.search}${url.hash}`;
	if (canonical !== candidate) {
		return null;
	}

	return url;
};

export const sanitizeNextPath = (candidate: string | null): Route => {
	const safeUrl = parseSafeNextPath(candidate);
	if (!safeUrl) {
		return "/" as Route;
	}

	return `${safeUrl.pathname}${safeUrl.search}${safeUrl.hash}` as Route;
};

export const appendNextParam = (path: Route, nextPath: Route): Route => {
	if (nextPath === "/") {
		return path;
	}

	const params = new URLSearchParams({ next: nextPath });
	return `${path}?${params.toString()}` as Route;
};
