#!/usr/bin/env node
import { META_API_VERSION_DEFAULT } from "../packages/whatsapp/templates.ts";
import {
	makeGraphGet,
	parseTargetArgs,
	readHiddenCredential,
} from "./lib/known-phone-cli.mjs";

const usage =
	"node scripts/whatsapp-check.mjs [--plan] [--app-secret-proof] --waba WABA_ID --phone-id PHONE_ID --number +COUNTRYCODE_NUMBER";
function plan(t, v) {
	return `PLAN ONLY — no requests; no credentials needed.\n1. GET graph.facebook.com/${v}/${t.wabaId}/phone_numbers?fields=id,display_phone_number (all pages). Match ${t.phoneId} and ${t.expectedNumber}; both must agree.\n2. Only an ambiguous account-access error on the first page permits a GET of the specified phone. This can isolate phone-only access; it cannot establish membership. Stop on a proof error.\n3. After an exact match, check the phone registration state. Do not register an already connected number; route coexistence separately. Require owner approval for any registration or PIN operation.\n4. Confirm the intended app subscription, callback challenge and signed event. Only after consent send a controlled test from this phone and match its message ID to delivered status. This command performs none of those writes.`;
}
async function main(args) {
	if (args.length === 1 && args[0] === "--help") {
		console.log(usage);
		return 0;
	}
	let parsed;
	try {
		parsed = parseTargetArgs(args);
	} catch {
		console.error(usage);
		return 2;
	}
	const { target } = parsed;
	const version =
		process.env.WHATSAPP_META_API_VERSION?.trim() ||
		process.env.WHATSAPP_PROVIDER_API_VERSION?.trim() ||
		META_API_VERSION_DEFAULT;
	if (!/^v[0-9]{1,3}\.[0-9]{1,2}$/.test(version)) {
		console.error("Invalid Graph API version.");
		return 2;
	}
	if (parsed.plan) {
		console.log(plan(target, version));
		return 0;
	}
	if (!process.stdin.isTTY || !process.stderr.isTTY) {
		console.error(
			"Use your own interactive terminal for hidden token entry, or use --plan.",
		);
		return 2;
	}
	const { checkKnownPhone } = await import("./lib/known-phone-discovery.mjs");
	const token = readHiddenCredential("Fresh system-user token (hidden): ");
	const appSecret = parsed.withProof
		? readHiddenCredential("Issuing app's secret (hidden): ")
		: undefined;
	const result = await checkKnownPhone(
		target,
		makeGraphGet(target, token, version, { appSecret }),
	);
	// The diagnostic engine returns only bounded enums and numeric diagnostic fields, never provider rows or messages.
	console.log(JSON.stringify(result));
	return result.status === "match" ? 0 : 1;
}
try {
	process.exitCode = await main(process.argv.slice(2));
} catch {
	console.error("Check could not finish. No settings were changed.");
	process.exitCode = 2;
}
