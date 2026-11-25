// Trigger behaviour per Cognito trigger source (ADR impl/adr/auth.md §3.6).
import { afterEach, describe, expect, test, vi } from "vitest";
import {
	GENERIC_ERROR_MESSAGE,
	IDENTITY_TIMEOUT_MS,
	PROVISION_BUDGET_MS,
} from "../src/handler";
import type { CognitoTriggerEvent } from "../src/types";
import {
	COGNITO_USERNAME,
	customMessageEvent,
	EMAIL,
	FIXTURE_PASSWORD,
	LEGACY_UID,
	migrationEvent,
	NAMES,
	NEW_UID,
	postConfirmationEvent,
	preSignUpEvent,
	preTokenEvent,
} from "./events";
import {
	createHarness,
	hangUntilAborted,
	jsonResponse,
	type RecordedCall,
} from "./harness";

type HarnessOptions = Parameters<typeof createHarness>[0];

const outcomes = (logs: string[]) =>
	logs.map((line) => JSON.parse(line).outcome as string);

const PROFILE = {
	firstName: "Fixture",
	lastName: "Operator",
	fullName: "Fixture Operator",
};

const expectGenericRejection = async (promise: Promise<unknown>) => {
	const error = await promise.then(
		() => undefined,
		(caught: unknown) => caught,
	);
	expect(error).toBeInstanceOf(Error);
	expect((error as Error).name).toBe("Error");
	expect((error as Error).message).toBe(GENERIC_ERROR_MESSAGE);
};

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("user migration", () => {
	test("UserMigration_Authentication: migrate → CONFIRMED user with the legacy uid", async () => {
		const h = createHarness({
			reply: () => jsonResponse({ ok: true, uid: LEGACY_UID, ...PROFILE }),
		});
		const event = await h.handler(
			migrationEvent("UserMigration_Authentication"),
		);

		expect(h.calls.map((call) => call.json)).toEqual([
			{ op: "migrate", email: EMAIL, password: FIXTURE_PASSWORD },
		]);
		expect(event.response).toEqual({
			userAttributes: {
				email: EMAIL,
				email_verified: "true",
				"custom:uid": LEGACY_UID,
				...NAMES,
			},
			finalUserStatus: "CONFIRMED",
			messageAction: "SUPPRESS",
		});
		expect(h.logs).toEqual([
			'{"triggerSource":"UserMigration_Authentication","outcome":"migrated"}',
		]);
	});

	test("UserMigration_ForgotPassword: lookup → attributes, no final status, names only when present", async () => {
		const h = createHarness({
			reply: () => jsonResponse({ ok: true, uid: LEGACY_UID, firstName: " " }),
		});
		const event = await h.handler(
			migrationEvent("UserMigration_ForgotPassword"),
		);

		expect(h.calls.map((call) => call.json)).toEqual([
			{ op: "lookup", email: EMAIL },
		]);
		expect(event.response).toEqual({
			userAttributes: {
				email: EMAIL,
				email_verified: "true",
				"custom:uid": LEGACY_UID,
			},
			messageAction: "SUPPRESS",
		});
	});

	const failures: [string, HarnessOptions, CognitoTriggerEvent?][] = [
		["ok:false", { reply: () => jsonResponse({ ok: false }) }],
		["ok without uid", { reply: () => jsonResponse({ ok: true }) }],
		[
			"non-UUID uid",
			{ reply: () => jsonResponse({ ok: true, uid: "user-1" }) },
		],
		["HTTP 401", { reply: () => new Response("", { status: 401 }) }],
		["HTTP 503", { reply: () => new Response("", { status: 503 }) }],
		[
			"network error",
			{ reply: () => Promise.reject(new TypeError("fetch failed")) },
		],
		["endpoint unset", { env: { SB_IDENTITY_ENDPOINT: undefined } }],
		[
			"plain-http endpoint",
			{
				env: {
					SB_IDENTITY_ENDPOINT:
						"http://app.example.test/api/internal/cognito/identity",
				},
			},
		],
		["secret ARN unset", { env: { SB_IDENTITY_SECRET_ARN: undefined } }],
		[
			"empty password",
			{},
			migrationEvent("UserMigration_Authentication", { password: "" }),
		],
		[
			"username is not an email",
			{},
			{
				...migrationEvent("UserMigration_Authentication"),
				userName: COGNITO_USERNAME,
			},
		],
	];

	test.each(
		failures,
	)("throws the one generic error: %s", async (_label, options, event) => {
		const h = createHarness({
			reply: () => jsonResponse({ ok: true, uid: LEGACY_UID }),
			...options,
		});
		const input = event ?? migrationEvent("UserMigration_Authentication");
		await expectGenericRejection(h.handler(input));
		expect(input.response).toEqual({});
	});
});

describe("pre sign-up", () => {
	test("PreSignUp_SignUp: allowed by signup-check; never auto-confirms or auto-verifies", async () => {
		const h = createHarness({
			reply: () => jsonResponse({ ok: true, allowed: true }),
		});
		const input = preSignUpEvent("PreSignUp_SignUp");
		input.response = {
			autoConfirmUser: true,
			autoVerifyEmail: true,
			autoVerifyPhone: true,
		};
		const event = await h.handler(input);

		expect(h.calls.map((call) => call.json)).toEqual([
			{ op: "signup-check", email: EMAIL, uid: NEW_UID },
		]);
		expect(event.response).toEqual({
			autoConfirmUser: false,
			autoVerifyEmail: false,
			autoVerifyPhone: false,
		});
		expect(outcomes(h.logs)).toEqual(["allowed"]);
	});

	test("PreSignUp_SignUp sends custom:uid lowercased, the form provision and the uid claim use", async () => {
		const h = createHarness({
			reply: () => jsonResponse({ ok: true, allowed: true }),
		});
		await h.handler(
			preSignUpEvent("PreSignUp_SignUp", {
				"custom:uid": NEW_UID.toUpperCase(),
			}),
		);
		expect(h.calls.map((call) => call.json)).toEqual([
			{ op: "signup-check", email: EMAIL, uid: NEW_UID },
		]);
	});

	// PR D's signup-check after the uid-claim fix (auth-tasks "Security fix
	// addendum"): `uid` is required, and `allowed` holds only when no auth.users
	// row has that email AND none has that id.
	const LEGACY_EMAIL = "legacy@example.test";
	const identityStore = (call: RecordedCall) => {
		const { email, uid } = call.json;
		if (typeof uid !== "string") return new Response("", { status: 400 });
		const rows = [{ id: LEGACY_UID, email: LEGACY_EMAIL }];
		return jsonResponse({
			ok: true,
			allowed: !rows.some((row) => row.id === uid || row.email === email),
		});
	};

	test.each([
		["a new email and a new uid", "allowed", {}, NEW_UID],
		[
			"the uid of an existing user (uid takeover)",
			"rejected",
			{ "custom:uid": LEGACY_UID },
			LEGACY_UID,
		],
		[
			"the email of an existing user",
			"rejected",
			{ email: LEGACY_EMAIL },
			NEW_UID,
		],
	])("PreSignUp_SignUp against the identity store: %s → %s", async (_label, outcome, overrides, sentUid) => {
		const h = createHarness({ reply: identityStore });
		const settled = await h
			.handler(preSignUpEvent("PreSignUp_SignUp", overrides))
			.then(
				() => "allowed",
				(error: Error) => error.message,
			);
		expect(settled).toBe(
			outcome === "allowed" ? "allowed" : GENERIC_ERROR_MESSAGE,
		);
		expect(h.calls.map((call) => call.json.uid)).toEqual([sentUid]);
		expect(outcomes(h.logs)).toEqual([outcome]);
	});

	test.each([
		["allowed:false", () => jsonResponse({ ok: true, allowed: false })],
		["ok:false", () => jsonResponse({ ok: false })],
		["allowed missing", () => jsonResponse({ ok: true })],
		[
			"allowed not a boolean",
			() => jsonResponse({ ok: true, allowed: "true" }),
		],
		["identity unavailable", () => new Response("", { status: 500 })],
		["uid refused (HTTP 400)", () => new Response("", { status: 400 })],
		["HTTP 401", () => new Response("", { status: 401 })],
		["network error", () => Promise.reject(new TypeError("fetch failed"))],
	])("PreSignUp_SignUp rejects when %s", async (_label, reply) => {
		const h = createHarness({ reply });
		await expectGenericRejection(h.handler(preSignUpEvent("PreSignUp_SignUp")));
		expect(h.calls).toHaveLength(1);
	});

	test(`PreSignUp_SignUp rejects when signup-check times out (${IDENTITY_TIMEOUT_MS} ms)`, async () => {
		vi.useFakeTimers();
		const h = createHarness({ reply: hangUntilAborted });
		const settled = expectGenericRejection(
			h.handler(preSignUpEvent("PreSignUp_SignUp")),
		);
		await vi.advanceTimersByTimeAsync(IDENTITY_TIMEOUT_MS);
		await settled;
		expect(h.calls[0].signal?.aborted).toBe(true);
		expect(outcomes(h.logs)).toEqual(["timeout"]);
	});

	test.each([
		[undefined],
		[""],
		["not-a-uuid"],
		[` ${NEW_UID}`],
		[`${NEW_UID}\n`],
		[`{${NEW_UID}}`],
		[NEW_UID.replaceAll("-", "")],
	])("PreSignUp_SignUp without a UUID custom:uid (%j) is rejected before any call", async (uid) => {
		const h = createHarness({
			reply: () => jsonResponse({ ok: true, allowed: true }),
		});
		const event = preSignUpEvent("PreSignUp_SignUp", { "custom:uid": uid });
		await expectGenericRejection(h.handler(event));
		expect(h.calls).toHaveLength(0);
	});

	test("PreSignUp_AdminCreateUser is allowed without a call", async () => {
		const h = createHarness();
		const event = await h.handler(preSignUpEvent("PreSignUp_AdminCreateUser"));
		expect(event.response).toEqual({
			autoConfirmUser: false,
			autoVerifyEmail: false,
			autoVerifyPhone: false,
		});
		expect(h.calls).toHaveLength(0);
	});

	test("PreSignUp_ExternalProvider is rejected until federation ships", async () => {
		const h = createHarness({
			reply: () => jsonResponse({ ok: true, allowed: true }),
		});
		await expectGenericRejection(
			h.handler(preSignUpEvent("PreSignUp_ExternalProvider")),
		);
		expect(h.calls).toHaveLength(0);
	});
});

describe("post confirmation", () => {
	test.each([
		"created",
		"exists",
	])("PostConfirmation_ConfirmSignUp provisions auth.users (%s)", async (status) => {
		const h = createHarness({
			reply: () => jsonResponse({ ok: true, status }),
		});
		const event = await h.handler(
			postConfirmationEvent("PostConfirmation_ConfirmSignUp"),
		);
		expect(h.calls.map((call) => call.json)).toEqual([
			{ op: "provision", uid: NEW_UID, email: EMAIL, ...PROFILE },
		]);
		expect(event.response).toEqual({});
		expect(outcomes(h.logs)).toEqual(["provisioned"]);
	});

	test.each([
		["conflict", () => jsonResponse({ ok: false, status: "conflict" })],
		["unknown status", () => jsonResponse({ ok: true, status: "pending" })],
		["identity unavailable", () => new Response("", { status: 502 })],
	])("PostConfirmation_ConfirmSignUp throws on %s", async (_label, reply) => {
		const h = createHarness({ reply });
		await expectGenericRejection(
			h.handler(postConfirmationEvent("PostConfirmation_ConfirmSignUp")),
		);
	});

	test("a non-UUID custom:uid is rejected before any call", async () => {
		const h = createHarness({
			reply: () => jsonResponse({ ok: true, status: "created" }),
		});
		await expectGenericRejection(
			h.handler(
				postConfirmationEvent("PostConfirmation_ConfirmSignUp", {
					"custom:uid": "not-a-uuid",
				}),
			),
		);
		expect(h.calls).toHaveLength(0);
	});

	test("a name longer than the endpoint accepts (256) is omitted, not fatal", async () => {
		const h = createHarness({
			reply: () => jsonResponse({ ok: true, status: "created" }),
		});
		await h.handler(
			postConfirmationEvent("PostConfirmation_ConfirmSignUp", {
				given_name: "x".repeat(257),
			}),
		);
		expect(h.calls[0].json).toEqual({
			op: "provision",
			uid: NEW_UID,
			email: EMAIL,
			lastName: "Operator",
			fullName: "Fixture Operator",
		});
	});

	test("PostConfirmation_ConfirmForgotPassword returns the event untouched", async () => {
		const h = createHarness();
		const input = postConfirmationEvent(
			"PostConfirmation_ConfirmForgotPassword",
		);
		const before = structuredClone(input);
		expect(await h.handler(input)).toEqual(before);
		expect(h.calls).toHaveLength(0);
	});
});

describe("pre token generation (V2_0)", () => {
	const claims = (event: CognitoTriggerEvent) =>
		(event.response as { claimsAndScopeOverrideDetails?: unknown })
			.claimsAndScopeOverrideDetails as {
			idTokenGeneration: { claimsToAddOrOverride: Record<string, unknown> };
			accessTokenGeneration: { claimsToAddOrOverride: Record<string, unknown> };
		};

	test("uid + role on both tokens, sb_* profile claims on the access token only", async () => {
		const h = createHarness();
		const event = await h.handler(
			preTokenEvent("TokenGeneration_RefreshTokens", {
				email: "Operator@Example.test",
			}),
		);
		expect(event.response).toEqual({
			claimsAndScopeOverrideDetails: {
				idTokenGeneration: {
					claimsToAddOrOverride: { uid: LEGACY_UID, role: "authenticated" },
				},
				accessTokenGeneration: {
					claimsToAddOrOverride: {
						uid: LEGACY_UID,
						role: "authenticated",
						sb_email: EMAIL,
						sb_email_verified: true,
						sb_first_name: "Fixture",
						sb_last_name: "Operator",
						sb_full_name: "Fixture Operator",
					},
				},
			},
		});
		expect(h.calls).toHaveLength(0);
	});

	test("unverified email → sb_email_verified false; empty names are omitted", async () => {
		const h = createHarness();
		const event = await h.handler(
			preTokenEvent("TokenGeneration_RefreshTokens", {
				email_verified: "false",
				given_name: "  ",
				family_name: undefined,
				name: "",
			}),
		);
		expect(claims(event).accessTokenGeneration.claimsToAddOrOverride).toEqual({
			uid: LEGACY_UID,
			role: "authenticated",
			sb_email: EMAIL,
			sb_email_verified: false,
		});
	});

	test.each([
		[undefined],
		[""],
		["not-a-uuid"],
		[`${LEGACY_UID}0`],
		[` ${LEGACY_UID}`],
	])("missing or invalid custom:uid (%j) → throw, no tokens", async (uid) => {
		const h = createHarness();
		await expectGenericRejection(
			h.handler(
				preTokenEvent("TokenGeneration_RefreshTokens", { "custom:uid": uid }),
			),
		);
	});

	test("a V1_0 event is rejected (its response would silently drop our claims)", async () => {
		const h = createHarness();
		const event = {
			...preTokenEvent("TokenGeneration_HostedAuth"),
			version: "1",
		};
		await expectGenericRejection(h.handler(event));
	});

	test.each([
		"TokenGeneration_HostedAuth",
		"TokenGeneration_NewPasswordChallenge",
		"TokenGeneration_AuthenticateDevice",
		"TokenGeneration_RefreshTokens",
	] as const)("%s issues claims without calling the identity endpoint", async (source) => {
		const h = createHarness({
			reply: () => jsonResponse({ ok: true, status: "exists" }),
		});
		const event = await h.handler(preTokenEvent(source));
		expect(claims(event).idTokenGeneration.claimsToAddOrOverride.uid).toBe(
			LEGACY_UID,
		);
		expect(h.calls).toHaveLength(0);
		expect(outcomes(h.logs)).toEqual(["issued"]);
	});

	test("TokenGeneration_Authentication repairs a missing auth.users row (best effort)", async () => {
		const h = createHarness({
			reply: () => jsonResponse({ ok: true, status: "created" }),
		});
		const event = await h.handler(
			preTokenEvent("TokenGeneration_Authentication"),
		);
		expect(h.calls.map((call) => call.json)).toEqual([
			{ op: "provision", uid: LEGACY_UID, email: EMAIL, ...PROFILE },
		]);
		expect(claims(event).idTokenGeneration.claimsToAddOrOverride.uid).toBe(
			LEGACY_UID,
		);
		expect(outcomes(h.logs)).toEqual(["issued"]);
	});

	test.each([
		["conflict", () => jsonResponse({ ok: false, status: "conflict" })],
		["HTTP 500", () => new Response("", { status: 500 })],
		["network error", () => Promise.reject(new TypeError("fetch failed"))],
	])("TokenGeneration_Authentication still issues tokens when provision fails: %s", async (_label, reply) => {
		const h = createHarness({ reply });
		const event = await h.handler(
			preTokenEvent("TokenGeneration_Authentication"),
		);
		expect(claims(event).accessTokenGeneration.claimsToAddOrOverride.uid).toBe(
			LEGACY_UID,
		);
		expect(outcomes(h.logs)).toEqual(["issued_provision_failed"]);
	});

	test(`TokenGeneration_Authentication gives provision a ${PROVISION_BUDGET_MS} ms budget`, async () => {
		vi.useFakeTimers();
		const h = createHarness({ reply: hangUntilAborted });
		const pending = h.handler(preTokenEvent("TokenGeneration_Authentication"));
		await vi.advanceTimersByTimeAsync(PROVISION_BUDGET_MS - 1);
		expect(h.calls[0].signal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		const event = await pending;

		expect(PROVISION_BUDGET_MS).toBe(1_500);
		expect(h.calls[0].signal?.aborted).toBe(true);
		expect(claims(event).idTokenGeneration.claimsToAddOrOverride.uid).toBe(
			LEGACY_UID,
		);
		expect(outcomes(h.logs)).toEqual(["issued_provision_failed"]);
	});

	test("TokenGeneration_Authentication never provisions an unverified email", async () => {
		const h = createHarness({
			reply: () => jsonResponse({ ok: true, status: "created" }),
		});
		await h.handler(
			preTokenEvent("TokenGeneration_Authentication", {
				email_verified: "false",
			}),
		);
		expect(h.calls).toHaveLength(0);
		expect(outcomes(h.logs)).toEqual(["issued_provision_skipped"]);
	});
});

describe("custom message dispatch", () => {
	test.each([
		["CustomMessage_SignUp", "Confirm your Switchbord account"],
		["CustomMessage_ResendCode", "Confirm your Switchbord account"],
		["CustomMessage_ForgotPassword", "Reset your Switchbord password"],
	] as const)("%s renders the branded template", async (source, subject) => {
		const h = createHarness();
		const event = await h.handler(customMessageEvent(source));
		expect(event.response.emailSubject).toBe(subject);
		expect(event.response.emailMessage).toContain("{####}");
		expect(event.response.smsMessage).toBeNull();
		expect(h.calls).toHaveLength(0);
		expect(outcomes(h.logs)).toEqual(["rendered"]);
	});

	test.each([
		"CustomMessage_AdminCreateUser",
		"CustomMessage_UpdateUserAttribute",
		"CustomMessage_VerifyUserAttribute",
		"CustomMessage_Authentication",
	] as const)("%s keeps Cognito's default message", async (source) => {
		const input = customMessageEvent(source);
		const before = structuredClone(input);
		expect(await createHarness().handler(input)).toEqual(before);
	});

	test.each([
		[undefined],
		["not a url"],
		["http://app.example.test"],
		["https://app.example.test/app"],
	])("SITE_URL %j fails closed", async (site) => {
		const h = createHarness({ env: { SITE_URL: site } });
		await expectGenericRejection(
			h.handler(customMessageEvent("CustomMessage_SignUp")),
		);
		expect(outcomes(h.logs)).toEqual(["config_error"]);
	});

	test.each([
		[undefined],
		[""],
		['{####}"><b>'],
	])("codeParameter %j fails closed", async (codeParameter) => {
		const event = customMessageEvent("CustomMessage_SignUp");
		event.request.codeParameter = codeParameter;
		await expectGenericRejection(createHarness().handler(event));
	});
});

describe("dispatch and logging", () => {
	test.each([
		"",
		"UserMigration_Unknown",
		"TokenGeneration_ClientCredentials",
		"PreAuthentication_Authentication",
		"constructor",
	])("unknown triggerSource %j throws", async (triggerSource) => {
		const h = createHarness();
		const event = {
			...preTokenEvent("TokenGeneration_Authentication"),
			triggerSource,
		} as unknown as CognitoTriggerEvent;
		await expectGenericRejection(h.handler(event));
		expect(h.logs).toEqual([
			'{"triggerSource":"unknown","outcome":"unknown_source"}',
		]);
		expect(h.calls).toHaveLength(0);
	});

	test("one line per invocation: triggerSource + outcome only, no email, password, username or code", async () => {
		const consoleSpies = (
			["log", "info", "warn", "error", "debug"] as const
		).map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
		const scenarios: [HarnessOptions, CognitoTriggerEvent][] = [
			[
				{
					reply: () => jsonResponse({ ok: true, uid: LEGACY_UID, ...PROFILE }),
				},
				migrationEvent("UserMigration_Authentication"),
			],
			[
				{ reply: () => jsonResponse({ ok: false }) },
				migrationEvent("UserMigration_Authentication"),
			],
			[
				{ reply: () => new Response("", { status: 500 }) },
				migrationEvent("UserMigration_ForgotPassword"),
			],
			[
				{ reply: () => jsonResponse({ ok: true, allowed: false }) },
				preSignUpEvent("PreSignUp_SignUp"),
			],
			[
				{ reply: () => jsonResponse({ ok: false, status: "conflict" }) },
				postConfirmationEvent("PostConfirmation_ConfirmSignUp"),
			],
			[
				{ reply: () => Promise.reject(new TypeError(`fetch failed ${EMAIL}`)) },
				preTokenEvent("TokenGeneration_Authentication"),
			],
			[
				{},
				customMessageEvent("CustomMessage_SignUp", { next: "/invite/abc123" }),
			],
			[{}, customMessageEvent("CustomMessage_ForgotPassword")],
		];
		const lines: string[] = [];
		for (const [options, event] of scenarios) {
			const h = createHarness(options);
			await h.handler(event).catch(() => undefined);
			expect(h.logs).toHaveLength(1);
			lines.push(...h.logs);
		}

		for (const line of lines) {
			expect(Object.keys(JSON.parse(line)).sort()).toEqual([
				"outcome",
				"triggerSource",
			]);
			expect(line.toLowerCase()).not.toContain("example.test");
			expect(line).not.toContain(FIXTURE_PASSWORD);
			expect(line).not.toContain(COGNITO_USERNAME);
			expect(line).not.toContain("####");
			expect(line).not.toContain("Fixture");
		}
		for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
	});
});
