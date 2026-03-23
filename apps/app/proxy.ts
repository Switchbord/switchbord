import { mergeProxyResponses, updateSession } from "@repo/auth/proxy";
import {
	noseconeOptions,
	noseconeOptionsWithToolbar,
	securityMiddleware,
} from "@repo/security/proxy";
import type { NextRequest } from "next/server";
import { env } from "./env";

const securityHeaders = env.FLAGS_SECRET
	? securityMiddleware(noseconeOptionsWithToolbar)
	: securityMiddleware(noseconeOptions);

const proxy = async (request: NextRequest) => {
	const authResponse = await updateSession(request);
	const securityResponse = await Promise.resolve(securityHeaders());
	return mergeProxyResponses(authResponse, securityResponse);
};

export default proxy;

export const config = {
	matcher: [
		// Skip Next.js internals and all static files, unless found in search params
		"/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
		// Always run for API routes
		"/(api|trpc)(.*)",
	],
};
