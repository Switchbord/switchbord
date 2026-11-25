/**
 * BORD-1112: the `token_hash` of our Cognito email links. PR C
 * (apps/cognito-triggers/src/templates.ts, renderEmail) writes
 * `Buffer.from(userName, "utf8").toString("base64url") + "." + codeParameter`
 * and Cognito substitutes the code for `{####}`.
 */
import { describe, expect, it } from "vitest";
import { encodeCognitoTokenHash, parseCognitoTokenHash } from "./token-hash";

const USERNAME = "0bc02321-1509-4e19-a267-26c34e6352b2";

/** PR C's encoder, verbatim. */
const encodeLikeTriggers = (userName: string, codeParameter: string) =>
	`${Buffer.from(userName, "utf8").toString("base64url")}.${codeParameter}`;

describe("parseCognitoTokenHash", () => {
	it("decodes the link format the custom-message trigger writes", () => {
		expect(
			parseCognitoTokenHash(encodeLikeTriggers(USERNAME, "123456")),
		).toEqual({ username: USERNAME, code: "123456" });
	});

	it("matches the golden vector shared with PR C", () => {
		// base64url of the fake USERNAME above + "." + a fake code (not a secret).
		const tokenHash = "MGJjMDIzMjEtMTUwOS00ZTE5LWEyNjctMjZjMzRlNjM1MmIy.123456"; // gitleaks:allow
		expect(encodeLikeTriggers(USERNAME, "123456")).toBe(tokenHash);
		expect(encodeCognitoTokenHash(USERNAME, "123456")).toBe(tokenHash);
		expect(parseCognitoTokenHash(tokenHash)).toEqual({
			username: USERNAME,
			code: "123456",
		});
	});

	it("accepts 6 to 8 digit codes and usernames up to 128 characters", () => {
		for (const code of ["000000", "1234567", "12345678"]) {
			expect(
				parseCognitoTokenHash(encodeLikeTriggers(USERNAME, code))?.code,
			).toBe(code);
		}
		const longest = "u".repeat(128);
		expect(
			parseCognitoTokenHash(encodeLikeTriggers(longest, "123456"))?.username,
		).toBe(longest);
	});

	it.each([
		["null", null],
		["undefined", undefined],
		["empty", ""],
		["no separator", "MGJjMDIzMjE123456"],
		["two separators", `${encodeLikeTriggers(USERNAME, "123456")}.1`],
		["empty username", ".123456"],
		["empty code", `${encodeLikeTriggers(USERNAME, "")}`],
		["unsubstituted placeholder", encodeLikeTriggers(USERNAME, "{####}")],
		["5-digit code", encodeLikeTriggers(USERNAME, "12345")],
		["9-digit code", encodeLikeTriggers(USERNAME, "123456789")],
		["letters in code", encodeLikeTriggers(USERNAME, "12345a")],
		["code with whitespace", encodeLikeTriggers(USERNAME, "123456 ")],
		["standard base64 characters", "MGJj+DIz/jE=.123456"],
		["padding", `${Buffer.from("ab").toString("base64url")}==.123456`],
		["non-canonical base64url", "YWJjZB.123456"],
		[
			"username over 128 characters",
			encodeLikeTriggers("u".repeat(129), "123456"),
		],
		[
			"control character in username",
			encodeLikeTriggers("user\nname", "123456"),
		],
		["space in username", encodeLikeTriggers("user name", "123456")],
		[
			"invalid UTF-8",
			`${Buffer.from([0xc3, 0x28]).toString("base64url")}.123456`,
		],
		["oversized input", `${"A".repeat(600)}.123456`],
	])("rejects %s", (_label, value) => {
		expect(parseCognitoTokenHash(value)).toBeNull();
	});
});
