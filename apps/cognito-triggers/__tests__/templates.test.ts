// Custom-message rendering: the GoTrue templates in supabase/templates are the
// one source of truth; only the placeholders change (ADR auth §3.6, §9 item 7).
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
	CONFIRMATION_SUBJECT,
	escapeHtml,
	RECOVERY_SUBJECT,
	renderEmail,
	safeNextPath,
} from "../src/templates";
import type { CustomMessageEvent, StringMap } from "../src/types";
import { COGNITO_USERNAME, customMessageEvent } from "./events";
import { createHarness, SITE_URL } from "./harness";

const repoRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../..",
);
const read = (file: string) => readFileSync(path.join(repoRoot, file), "utf8");

const TOKEN_HASH = `${Buffer.from(COGNITO_USERNAME).toString("base64url")}.{####}`;
const BARE_REDIRECT = "https%3A%2F%2Fapp.example.test%2Fauth%2Fcallback";

const substitute = (template: string, values: Record<string, string>) =>
	Object.entries(values).reduce(
		(html, [name, value]) => html.replaceAll(`{{ .${name} }}`, () => value),
		template,
	);

const render = async (
	source: CustomMessageEvent["triggerSource"],
	clientMetadata?: StringMap,
	overrides?: StringMap,
) => {
	const event = await createHarness().handler(
		customMessageEvent(source, clientMetadata, overrides),
	);
	return String(event.response.emailMessage);
};

describe("confirmation email (CustomMessage_SignUp / _ResendCode)", () => {
	test("equals supabase/templates/confirmation.html with only the placeholders substituted", async () => {
		const expected = substitute(read("supabase/templates/confirmation.html"), {
			SiteURL: SITE_URL,
			TokenHash: TOKEN_HASH,
			RedirectTo: `${BARE_REDIRECT}%3Fnext%3D%252Finvite%252Fabc123`,
		});
		for (const source of [
			"CustomMessage_SignUp",
			"CustomMessage_ResendCode",
		] as const) {
			const html = await render(source, { next: "/invite/abc123" });
			expect(html).toBe(expected);
			expect(html).toContain(`?token_hash=${TOKEN_HASH}&amp;type=signup&amp;`);
			expect(html).not.toContain("{{");
			expect(html.length).toBeLessThan(20_000); // Cognito silently drops longer emails
		}
	});

	test.each([
		[undefined],
		[{}],
		[{ next: "/" }],
	])("clientMetadata %j → redirect_to is the bare callback (as today's sign-up)", async (clientMetadata) => {
		const expected = substitute(read("supabase/templates/confirmation.html"), {
			SiteURL: SITE_URL,
			TokenHash: TOKEN_HASH,
			RedirectTo: BARE_REDIRECT,
		});
		expect(await render("CustomMessage_SignUp", clientMetadata)).toBe(expected);
	});
});

test("recovery email equals supabase/templates/recovery.html with only the placeholders substituted", async () => {
	const expected = substitute(read("supabase/templates/recovery.html"), {
		SiteURL: SITE_URL,
		TokenHash: TOKEN_HASH,
	});
	const html = await render("CustomMessage_ForgotPassword", { next: "/inbox" });
	expect(html).toBe(expected);
	expect(html).toContain("{####}");
	expect(html).toContain("&amp;type=recovery&amp;next=/update-password");
	expect(html).not.toContain("{{");
});

test("subjects equal supabase/config.toml", () => {
	const toml = read("supabase/config.toml");
	const subjectOf = (name: string) =>
		toml.match(
			new RegExp(
				`\\[auth\\.email\\.template\\.${name}\\]\\s*\\nsubject = "([^"]*)"`,
			),
		)?.[1];
	expect(CONFIRMATION_SUBJECT).toBe(subjectOf("confirmation"));
	expect(RECOVERY_SUBJECT).toBe(subjectOf("recovery"));
	expect([CONFIRMATION_SUBJECT, RECOVERY_SUBJECT]).toEqual([
		"Confirm your Switchbord account",
		"Reset your Switchbord password",
	]);
});

describe("injection corpus", () => {
	const hostileNext = [
		'"><script>alert(1)</script>',
		"javascript:alert(1)",
		"//evil.test",
		"/%2f/evil",
		"/%2F%2Fevil.test",
		"/\\evil.test",
		"/inbox\nSet-Cookie: x=1",
		"/inbox\r\nX-Injected: 1",
		"/inbox?next=//evil.test",
		"/a//b",
		"https://evil.test/",
		"/invite/../../evil",
		'/invite/abc"onmouseover="x',
		`/${"a".repeat(129)}`,
		"",
		"inbox",
	];

	test.each(hostileNext)("next %j is omitted", async (next) => {
		expect(safeNextPath(next)).toBeUndefined();
		const html = await render("CustomMessage_SignUp", { next });
		expect(html).toBe(await render("CustomMessage_SignUp"));
		expect(html).not.toMatch(/evil|<script|javascript:|onmouseover|Set-Cookie/);
	});

	test.each([
		"/",
		"/inbox",
		"/settings/team",
		"/invite/abc_DEF-123",
		`/invite/${"a".repeat(128)}`,
	])("next %j is kept", (next) => {
		expect(safeNextPath(next)).toBe(next);
	});

	test("non-string next values are omitted", () => {
		for (const value of [42, null, ["/inbox"], { next: "/inbox" }]) {
			expect(safeNextPath(value)).toBeUndefined();
		}
	});

	test("hostile names never reach the email", async () => {
		const names = {
			given_name: '"><script>alert(1)</script>',
			family_name: "javascript:alert(1)",
			name: "x\r\nBcc: someone@example.test",
		};
		const clean = await render("CustomMessage_SignUp", {
			next: "/invite/abc123",
		});
		const html = await render(
			"CustomMessage_SignUp",
			{ next: "/invite/abc123" },
			names,
		);
		expect(html).toBe(clean);
		expect(html).not.toMatch(/<script|javascript:|Bcc:/);
	});

	test("escapeHtml escapes every HTML-significant character", () => {
		expect(escapeHtml(`<a href="x" onclick='y'>&</a>`)).toBe(
			"&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&lt;/a&gt;",
		);
	});

	test("every inserted value is HTML-escaped", () => {
		const html = renderEmail("confirmation", {
			siteOrigin: 'https://app.example.test"><b>',
			userName: COGNITO_USERNAME,
			codeParameter: "{####}",
			next: "/inbox",
		});
		expect(html).not.toContain('"><b>');
		expect(html).toContain(
			"https://app.example.test&quot;&gt;&lt;b&gt;/auth/callback",
		);
	});
});
