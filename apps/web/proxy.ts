import { noseconeOptions, securityMiddleware } from "@repo/security/proxy";

export const config = {
	matcher: [
		"/((?!_next/static|_next/image|favicon.ico|.*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
	],
};

export default securityMiddleware(noseconeOptions);
