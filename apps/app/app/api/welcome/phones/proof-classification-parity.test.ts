import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import path from "node:path";
import { resolveProviderApiVersion } from "@repo/whatsapp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

vi.mock("@/lib/settings-auth", () => ({
	requireChannelConfigAccess: async () => ({ workspaceId: "fixture" }),
}));
vi.mock("@repo/database", () => ({
	createAdminClient: vi.fn(),
	resolvePhoneDiscoveryCredentials: async () => ({
		accessToken: "fixture-token",
	}),
}));
vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));
vi.mock("@/lib/meta-phone-registration", () => ({
	autoRegisterChannel: vi.fn(),
}));

afterEach(() => vi.unstubAllGlobals());

const scripts = path.resolve(import.meta.dirname, "../../../../../../scripts");
const version = resolveProviderApiVersion();
const base = `https://graph.facebook.com/${version}/`;
const fields = "fields=id%2Cdisplay_phone_number";
const edge = `${base}101/phone_numbers?${fields}`;
const next = `${edge}&after=A`;
const node = `${base}202?${fields}`;
const row = { id: "202", display_phone_number: "+1 202 555 0147" };
const reply = (url: string, body: object, status = 200) => ({
	url,
	text: JSON.stringify(body),
	status,
});
const found = reply(edge, {
	data: [row],
	paging: { next: "unused", cursors: { after: "A" } },
});
const ambiguous = reply(edge, { error: { code: 100 } }, 400);
const readable = reply(node, row);
const token = "fixture-token";
const secret = "fixture-key";
const proof = createHmac("sha256", secret).update(token).digest("hex");

function checkCli(pages: ReturnType<typeof reply>[], expected: object) {
	// Use the public entry; the existing preload replaces getpass/curl and
	// emits a fixed marker per verified GET, including any unexpected call.
	const child = spawnSync(
		process.execPath,
		[
			"--import",
			path.join(scripts, "test-fixtures/known-phone-cli-preload.mjs"),
			path.join(scripts, "whatsapp-check.mjs"),
			"--app-secret-proof",
			"--waba",
			"101",
			"--phone-id",
			row.id,
			"--number",
			row.display_phone_number,
		],
		{
			input: JSON.stringify({ pages, token, secret, proof }),
			encoding: "utf8",
			stdio: ["pipe", "pipe", "pipe", "pipe"],
			timeout: 5_000,
			env: { NODE_ENV: "test", WHATSAPP_META_API_VERSION: version },
		},
	);
	expect(child.status).toBe(1);
	expect(String(child.output[3]).trim().split("\n")).toEqual([
		"prompt:token",
		"prompt:secret",
		...pages.map(() => "pinned GET"),
	]);
	expect(JSON.parse(child.stdout)).toEqual(expected);
}

const required = "appsecret_proof_required";
const invalid = "appsecret_proof_invalid";
const unavailable = "waba_unavailable";
// Both web views have one proof recovery message; CLI distinguishes the cause.
const webCode = {
	[required]: "meta_phone_app_proof",
	[invalid]: "meta_phone_app_proof",
	[unavailable]: "meta_phone_waba_unavailable",
	retry: "meta_phone_retry",
	incomplete: "meta_phone_list_incomplete",
	request_failed: "meta_phone_list_failed",
};
type Case = [
	label: string,
	message: unknown,
	status: keyof typeof webCode,
	httpStatus?: number,
	metaCode?: number,
	transient?: boolean,
];
const cases: Case[] = [
	[
		"reported requirement",
		"API calls from the server require an appsecret_proof argument",
		required,
	],
	[
		"prefixed requirement",
		"(#100) The parameter appsecret_proof is required",
		required,
	],
	["missing argument", "The appsecret_proof argument is missing", required],
	["missing first", "Missing appsecret_proof", required],
	[
		"parameter before name",
		"The parameter appsecret_proof is invalid",
		invalid,
	],
	[
		"parameter after name",
		"(#100) The appsecret_proof parameter is invalid",
		invalid,
	],
	[
		"invalid first",
		"Invalid appsecret_proof provided in the API argument",
		invalid,
	],
	["bare 100", undefined, unavailable],
	[
		"incidental mention",
		"This field does not require an appsecret_proof argument",
		unavailable,
	],
	["non-string", { detail: "Invalid appsecret_proof" }, unavailable],
	[
		"word split at inspection limit",
		`${"appsecret_proof is invalid".padStart(512)}ated`,
		unavailable,
	],
	[
		"explicit diagnosis with long detail",
		`appsecret_proof is invalid. ${"x".repeat(512)}`,
		invalid,
	],
	[
		"past inspection limit",
		`${" ".repeat(512)}Invalid appsecret_proof`,
		unavailable,
	],
	[
		"proof before generic retry code",
		"Invalid appsecret_proof",
		invalid,
		400,
		1,
	],
	["generic retry code", undefined, "retry", 400, 1],
	["explicit transient", "Invalid appsecret_proof", "retry", 400, 100, true],
	["timeout", "Invalid appsecret_proof", "retry", 408],
	["rate limit", "Invalid appsecret_proof", "retry", 429],
	["server failure", "Invalid appsecret_proof", "retry", 503],
	["partial HTTP response", "Invalid appsecret_proof", "incomplete", 206],
	["redirect response", "Invalid appsecret_proof", "request_failed", 302],
];

describe.each(
	cases,
)("%s", (_, message, status, httpStatus = 400, metaCode = 100, transient) => {
	const error = { error: { code: metaCode, message, is_transient: transient } };
	const diagnostics = { httpStatus, metaCode };
	const proofFailure = status === invalid || status === required;

	for (const later of [false, true]) {
		const phase = later ? "continuation after target" : "first page";
		const pages = [
			...(later ? [found] : []),
			reply(later ? next : edge, error, httpStatus),
		];
		it.each(["picker", "identity"])(`%s: ${phase}`, async (view) => {
			let reads = 0;
			vi.stubGlobal("fetch", async () => {
				const p = pages[reads++];
				return new Response(p.text, { status: p.status });
			});
			const query = view === "identity" ? "&view=identity" : "";
			const res = await GET(
				new Request(
					`http://fixture.invalid/api/welcome/phones?wabaId=101${query}`,
				),
			);
			expect(reads).toBe(pages.length);
			expect(res.status).toBe(502);
			const body = await res.json();
			expect(body.error).toBe(
				later && !proofFailure ? webCode.incomplete : webCode[status],
			);
			expect(body).not.toHaveProperty("phones");
			expect(body.diagnostics.httpStatus).toBe(httpStatus);
		});
		it(`CLI: ${phase}`, () => {
			if (later) {
				checkCli(pages, {
					status: "incomplete",
					diagnostics,
					...(proofFailure && { reason: status }),
				});
			} else if (status === unavailable) {
				checkCli([...pages, readable], {
					status,
					diagnostics,
					phoneProbe: "readable_phone_only",
				});
			} else {
				checkCli(pages, { status, diagnostics });
			}
		});
	}
	it("CLI: permitted direct probe retains the original edge diagnosis", () => {
		checkCli([ambiguous, reply(node, error, httpStatus)], {
			status: unavailable,
			diagnostics: { httpStatus: 400, metaCode: 100 },
			phoneProbe: proofFailure ? status : "unavailable",
		});
	});
});
