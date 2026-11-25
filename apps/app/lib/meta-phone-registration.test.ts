import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listChannelsMock = vi.hoisted(() => vi.fn());
const resolveWabaManagementAccessTokenMock = vi.hoisted(() => vi.fn());
const resolveOrCreateWorkspacePhonePinMock = vi.hoisted(() => vi.fn());
const storeWorkspaceSecretMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/database", () => ({
	listChannels: listChannelsMock,
	resolveWabaManagementAccessToken: resolveWabaManagementAccessTokenMock,
	resolveOrCreateWorkspacePhonePin: resolveOrCreateWorkspacePhonePinMock,
	storeWorkspaceSecret: storeWorkspaceSecretMock,
	createAdminClient: createAdminClientMock,
}));
vi.mock("@repo/observability/error", () => ({
	captureException: captureExceptionMock,
}));

import {
	autoRegisterChannel,
	type ChannelRegistrationMeta,
	evaluateRegistrationPreflight,
	registerEmbeddedSignupPhone,
	registerPhoneNumberGuarded,
	registrationActionSchema,
} from "./meta-phone-registration";

// Synthetic identifiers and secrets only.
const WS = "ws-registration-1";
const USER = "user-registration-1";
const CHANNEL = "channel-registration-1";
const PHONE = "1000000000000001";
const WABA = "2000000000000001";
const TOKEN = "SLOT_TOKEN_should_never_leak_0001";
const PIN = "246810";

// ── fake audit_logs ledger ─────────────────────────────────────────
type Row = Record<string, unknown> & { metadata: Record<string, unknown> };
const events: string[] = [];
const ledger = {
	rows: [] as Row[],
	failCount: false,
	failInsert: false,
	failUpdate: false,
	countQueue: [] as number[],
};
const readColumn = (row: Row, column: string) =>
	column.startsWith("metadata->>")
		? row.metadata[column.slice("metadata->>".length)]
		: row[column];
const filterBuilder = (
	onRun: (rows: Row[]) => unknown,
): Record<string, unknown> => {
	const filters: ((row: Row) => boolean)[] = [];
	const builder: Record<string, unknown> = {
		eq: (column: string, value: string) => {
			filters.push((row) => readColumn(row, column) === value);
			return builder;
		},
		neq: (column: string, value: string) => {
			filters.push((row) => readColumn(row, column) !== value);
			return builder;
		},
		gte: (column: string, value: string) => {
			filters.push((row) => String(readColumn(row, column)) >= value);
			return builder;
		},
		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in tests.
		then: (
			resolve: (value: unknown) => unknown,
			reject: (e: unknown) => unknown,
		) =>
			Promise.resolve()
				.then(() =>
					onRun(ledger.rows.filter((row) => filters.every((f) => f(row)))),
				)
				.then(resolve, reject),
	};
	return builder;
};
const fakeAdmin = {
	from: (table: string) => {
		if (table !== "audit_logs") throw new Error(`unexpected ${table}`);
		return {
			select: () =>
				filterBuilder((rows) => {
					events.push("ledger:count");
					if (ledger.failCount) return { count: null, error: { message: "x" } };
					const queued = ledger.countQueue.shift();
					return { count: queued ?? rows.length, error: null };
				}),
			insert: (row: Row) => {
				const run = () => {
					events.push(`ledger:insert:${String(row.action)}`);
					if (ledger.failInsert) return { data: null, error: { message: "x" } };
					const stored = {
						id: ledger.rows.length + 1,
						created_at: new Date().toISOString(),
						...row,
					} as Row;
					ledger.rows.push(stored);
					return { data: { id: stored.id }, error: null };
				};
				return {
					select: () => ({ single: async () => run() }),
					// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in tests.
					then: (
						resolve: (value: unknown) => unknown,
						reject: (e: unknown) => unknown,
					) => Promise.resolve().then(run).then(resolve, reject),
				};
			},
			update: (values: { metadata: Record<string, unknown> }) =>
				filterBuilder((rows) => {
					events.push("ledger:update");
					if (ledger.failUpdate) throw new Error("update failed");
					for (const row of rows) row.metadata = values.metadata;
					return { error: null };
				}),
		};
	},
};
const seedAttempts = (count: number, outcome = "error") => {
	for (let i = 0; i < count; i++) {
		ledger.rows.push({
			id: 1000 + i,
			workspace_id: WS,
			actor_user_id: USER,
			action: "phone_registration_attempt",
			entity_type: "whatsapp_phone_number",
			resource_id: PHONE,
			created_at: new Date().toISOString(),
			metadata: { phoneNumberId: PHONE, outcome },
		});
	}
};

// ── fake Graph API ────────────────────────────────────────────────────────
type MetaFailure = {
	readonly code: number;
	readonly message?: string;
	readonly details?: string;
};
const meta = {
	status: {} as Record<string, unknown>,
	statusAfter: undefined as Record<string, unknown> | undefined,
	wabaReview: "APPROVED" as string | MetaFailure,
	register: undefined as MetaFailure | Error | undefined,
};
const graphCalls: { kind: string; auth?: string; body?: unknown }[] = [];
const metaErrorResponse = (failure: MetaFailure) =>
	new Response(
		JSON.stringify({
			error: {
				message: failure.message ?? "Meta rejected the request",
				code: failure.code,
				...(failure.details
					? {
							error_data: {
								messaging_product: "whatsapp",
								details: failure.details,
							},
						}
					: {}),
				fbtrace_id: `trace-${failure.code}`,
			},
		}),
		{ status: 400, headers: { "Content-Type": "application/json" } },
	);
const ok = (body: unknown) =>
	new Response(JSON.stringify(body), {
		status: 200,
		headers: { "Content-Type": "application/json" },
	});
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
	if (new URL(url).pathname.endsWith(`/${WABA}/phone_numbers`)) {
		return ok({ data: [{ id: PHONE }] });
	}
	const parsed = new URL(url);
	const segments = parsed.pathname.split("/").filter(Boolean).slice(1);
	const method = init?.method ?? "GET";
	const kind =
		method === "GET"
			? segments[0] === WABA
				? "waba_review"
				: "status"
			: segments[1] === "register"
				? "register"
				: (segments[1] ?? "set_pin");
	const auth = (init?.headers as Record<string, string> | undefined)
		?.Authorization;
	graphCalls.push({
		kind,
		auth,
		body: init?.body ? JSON.parse(String(init.body)) : undefined,
	});
	events.push(`meta:${kind}`);
	if (kind === "status") {
		const registered = graphCalls.some((call) => call.kind === "register");
		return ok(registered && meta.statusAfter ? meta.statusAfter : meta.status);
	}
	if (kind === "waba_review") {
		return typeof meta.wabaReview === "string"
			? ok({ account_review_status: meta.wabaReview })
			: metaErrorResponse(meta.wabaReview);
	}
	if (kind === "register" && meta.register) {
		if (meta.register instanceof Error) throw meta.register;
		return metaErrorResponse(meta.register);
	}
	return ok({ success: true });
});

const PENDING = {
	id: PHONE,
	status: "PENDING",
	code_verification_status: "VERIFIED",
	name_status: "APPROVED",
	platform_type: "NOT_APPLICABLE",
	is_on_biz_app: false,
	account_mode: "LIVE",
	quality_rating: "NA",
	verified_name: "Example Support",
	display_phone_number: "+1 555-010-0000",
	health_status: { can_send_message: "AVAILABLE" },
};
const CONNECTED = {
	...PENDING,
	status: "CONNECTED",
	platform_type: "CLOUD_API",
};

const metaOf = (
	overrides: Partial<ChannelRegistrationMeta> = {},
): ChannelRegistrationMeta => ({
	status: "PENDING",
	codeVerificationStatus: "VERIFIED",
	nameStatus: "APPROVED",
	newNameStatus: null,
	platformType: "NOT_APPLICABLE",
	isOnBizApp: false,
	accountMode: "LIVE",
	qualityRating: "NA",
	healthCanSend: "AVAILABLE",
	verifiedName: null,
	displayPhoneNumber: null,
	wabaReviewStatus: "APPROVED",
	...overrides,
});

const registerCalls = () =>
	graphCalls.filter((call) => call.kind === "register");
const writeCalls = () =>
	graphCalls.filter((call) => !["status", "waba_review"].includes(call.kind));
const autoRegister = (expectedTarget = `"${PHONE}:${WABA}"`) =>
	autoRegisterChannel({
		workspaceId: WS,
		userId: USER,
		channelId: CHANNEL,
		expectedTarget,
		source: "import",
	});

const consoleSpies: ReturnType<typeof vi.spyOn>[] = [];

beforeEach(() => {
	vi.clearAllMocks();
	events.length = 0;
	graphCalls.length = 0;
	ledger.rows = [];
	ledger.failCount = false;
	ledger.failInsert = false;
	ledger.failUpdate = false;
	ledger.countQueue = [];
	meta.status = PENDING;
	meta.statusAfter = CONNECTED;
	meta.wabaReview = "APPROVED";
	meta.register = undefined;
	vi.stubGlobal("fetch", fetchMock);
	createAdminClientMock.mockReturnValue(fakeAdmin);
	listChannelsMock.mockResolvedValue([
		{
			id: CHANNEL,
			provider: "meta_whatsapp_cloud",
			phoneNumberId: PHONE,
			wabaId: WABA,
		},
	]);
	resolveWabaManagementAccessTokenMock.mockResolvedValue(TOKEN);
	resolveOrCreateWorkspacePhonePinMock.mockResolvedValue({
		pin: PIN,
		created: false,
	});
	for (const method of ["log", "info", "warn", "error", "debug"] as const) {
		consoleSpies.push(vi.spyOn(console, method).mockImplementation(() => {}));
	}
});

afterEach(() => {
	vi.unstubAllGlobals();
	for (const spy of consoleSpies.splice(0)) spy.mockRestore();
});

const expectNoSecrets = (value: unknown) => {
	const text = JSON.stringify(value) ?? "";
	expect(text).not.toContain(TOKEN);
	expect(text).not.toContain(PIN);
};

describe("evaluateRegistrationPreflight", () => {
	const budget = { used72h: 0, localCap: 8 };
	it.each([
		["PENDING + VERIFIED", metaOf(), true, true, []],
		[
			"CONNECTED + CLOUD_API",
			metaOf({ status: "CONNECTED", platformType: "CLOUD_API" }),
			false,
			false,
			[],
		],
		["coexistence", metaOf({ isOnBizApp: true }), false, false, []],
		[
			"NOT_VERIFIED",
			metaOf({ codeVerificationStatus: "NOT_VERIFIED" }),
			true,
			false,
			["verification_required"],
		],
		[
			"unknown verification",
			metaOf({ codeVerificationStatus: null }),
			true,
			false,
			["verification_required"],
		],
		[
			"name NONE",
			metaOf({ nameStatus: "NONE" }),
			true,
			false,
			["display_name_unavailable"],
		],
		[
			"name EXPIRED",
			metaOf({ nameStatus: "EXPIRED" }),
			true,
			false,
			["display_name_unavailable"],
		],
		["name unknown", metaOf({ nameStatus: null }), true, true, []],
		[
			"WABA review PENDING",
			metaOf({ wabaReviewStatus: "PENDING" }),
			true,
			false,
			["waba_review_not_approved"],
		],
		["WABA review unknown", metaOf({ wabaReviewStatus: null }), true, true, []],
		[
			"ordered blockers",
			metaOf({
				codeVerificationStatus: "EXPIRED",
				nameStatus: "NONE",
				wabaReviewStatus: "REJECTED",
			}),
			true,
			false,
			[
				"verification_required",
				"display_name_unavailable",
				"waba_review_not_approved",
			],
		],
	] as const)("%s", (_label, input, needsRegistration, canRegister, blockers) => {
		expect(evaluateRegistrationPreflight(input, budget)).toEqual({
			needsRegistration,
			canRegister,
			blockers,
		});
	});

	it("cannot register once the local budget is spent", () => {
		expect(
			evaluateRegistrationPreflight(metaOf(), { used72h: 8, localCap: 8 })
				.canRegister,
		).toBe(false);
	});
});

describe("registrationActionSchema", () => {
	it.each([
		[{ action: "register" }, true],
		[{ action: "register", pin: "012345" }, true],
		[{ action: "register", pin: "12345" }, false],
		[{ action: "register", pin: "1234567" }, false],
		[{ action: "register", pin: 123456 }, false],
		[{ action: "reset_pin_and_register" }, true],
		[{ action: "reset_pin_and_register", pin: "123456" }, false],
		[{ action: "request_code", codeMethod: "SMS" }, true],
		[{ action: "request_code", codeMethod: "VOICE", language: "en_US" }, true],
		[{ action: "request_code", codeMethod: "EMAIL" }, false],
		[
			{ action: "request_code", codeMethod: "SMS", language: "en US<script>" },
			false,
		],
		[{ action: "verify_code", code: "123-456" }, true],
		[{ action: "verify_code", code: "12" }, false],
		[{ action: "verify_code", code: "abc123" }, false],
		[{ action: "deregister" }, false],
		[{}, false],
		[null, false],
	])("%j → %s", (body, valid) => {
		expect(registrationActionSchema.safeParse(body).success).toBe(valid);
	});

	it("strips spaces and hyphens from the verification code", () => {
		expect(
			registrationActionSchema.parse({
				action: "verify_code",
				code: " 12-34 56 ",
			}),
		).toEqual({ action: "verify_code", code: "123456" });
	});
});

describe("autoRegisterChannel", () => {
	it("registers once with the channel token and the existing workspace PIN", async () => {
		const outcome = await autoRegister();

		expect(outcome).toEqual({
			status: "registered",
			meta: expect.objectContaining({
				status: "CONNECTED",
				platformType: "CLOUD_API",
				wabaReviewStatus: "APPROVED",
			}),
		});
		expect(resolveWabaManagementAccessTokenMock).toHaveBeenCalledWith(
			fakeAdmin,
			{
				workspaceId: WS,
				wabaId: WABA,
			},
		);
		expect(resolveOrCreateWorkspacePhonePinMock).toHaveBeenCalledWith({
			workspaceId: WS,
			actorUserId: USER,
		});
		expect(registerCalls()).toEqual([
			{
				kind: "register",
				auth: `Bearer ${TOKEN}`,
				body: { messaging_product: "whatsapp", pin: PIN },
			},
		]);
		expect(events).toEqual([
			"meta:status",
			"meta:waba_review",
			"ledger:count",
			"ledger:insert:phone_registration_attempt",
			"ledger:count",
			"meta:register",
			"ledger:update",
			"ledger:insert:phone_registered",
			"meta:status",
		]);
		expect(ledger.rows.map((row) => [row.action, row.metadata])).toEqual([
			[
				"phone_registration_attempt",
				{
					phoneNumberId: PHONE,
					channelId: CHANNEL,
					action: "register",
					source: "import",
					outcome: "success",
				},
			],
			[
				"phone_registered",
				{ phoneNumberId: PHONE, channelId: CHANNEL, source: "import" },
			],
		]);
		expect(ledger.rows.every((row) => row.actor_user_id === USER)).toBe(true);
		expectNoSecrets(ledger.rows);
		expectNoSecrets(outcome);
		expect(storeWorkspaceSecretMock).not.toHaveBeenCalled();
	});

	it("makes no write when the number is already CONNECTED on Cloud API", async () => {
		meta.status = CONNECTED;
		await expect(autoRegister()).resolves.toMatchObject({
			status: "already_registered",
		});
		expect(writeCalls()).toEqual([]);
		expect(ledger.rows).toEqual([]);
		expect(resolveOrCreateWorkspacePhonePinMock).not.toHaveBeenCalled();
	});

	it("skips coexistence numbers without a write", async () => {
		meta.status = { ...PENDING, is_on_biz_app: true };
		await expect(autoRegister()).resolves.toMatchObject({
			status: "skipped",
			reason: "coexistence",
		});
		expect(writeCalls()).toEqual([]);
		expect(ledger.rows).toEqual([]);
	});

	it("skips blocked numbers and reports the blockers", async () => {
		meta.status = { ...PENDING, code_verification_status: "NOT_VERIFIED" };
		meta.wabaReview = "PENDING";
		await expect(autoRegister()).resolves.toEqual({
			status: "skipped",
			reason: "blocked",
			blockers: ["verification_required", "waba_review_not_approved"],
			attempts: { used72h: 0, localCap: 8 },
		});
		expect(writeCalls()).toEqual([]);
	});

	it("treats a failed WABA review read as unknown, not a blocker", async () => {
		meta.wabaReview = { code: 200, message: "No permission" };
		await expect(autoRegister()).resolves.toMatchObject({
			status: "registered",
			meta: { wabaReviewStatus: null },
		});
		expect(registerCalls()).toHaveLength(1);
	});

	it("skips once the local 72 h budget is spent (no insert, no write)", async () => {
		seedAttempts(8);
		await expect(autoRegister()).resolves.toEqual({
			status: "skipped",
			reason: "budget_exhausted",
			attempts: { used72h: 8, localCap: 8 },
		});
		expect(writeCalls()).toEqual([]);
		expect(ledger.rows).toHaveLength(8);
	});

	it("does not count attempts that never reached Meta", async () => {
		seedAttempts(4, "budget_exhausted");
		seedAttempts(4, "aborted");
		seedAttempts(7);
		await expect(autoRegister()).resolves.toMatchObject({
			status: "registered",
		});
	});

	it("skips without any Meta call when the channel has no token", async () => {
		resolveWabaManagementAccessTokenMock.mockResolvedValue(undefined);
		await expect(autoRegister()).resolves.toEqual({
			status: "skipped",
			reason: "token_missing",
		});
		expect(graphCalls).toEqual([]);
	});

	it.each([
		["a placeholder phone id", { phoneNumberId: "ws-1-phone" }],
		["a website widget", { provider: "website_widget" }],
	])("skips %s as not registrable", async (_label, overrides) => {
		listChannelsMock.mockResolvedValue([
			{
				id: CHANNEL,
				provider: "meta_whatsapp_cloud",
				phoneNumberId: PHONE,
				wabaId: WABA,
				...overrides,
			},
		]);
		await expect(autoRegister()).resolves.toEqual({
			status: "skipped",
			reason: "not_registrable",
		});
		expect(graphCalls).toEqual([]);
		expect(resolveWabaManagementAccessTokenMock).not.toHaveBeenCalled();
	});

	it("skips a channel that is not in the caller's workspace", async () => {
		listChannelsMock.mockResolvedValue([]);
		await expect(autoRegister()).resolves.toEqual({
			status: "skipped",
			reason: "not_registrable",
		});
		expect(listChannelsMock).toHaveBeenCalledWith(WS);
	});

	it("preserves an import when its channel points to a replacement phone", async () => {
		await expect(autoRegister(`"1000000000000009:${WABA}"`)).resolves.toEqual({
			status: "skipped",
			reason: "not_registrable",
		});
		expect(resolveWabaManagementAccessTokenMock).not.toHaveBeenCalled();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(ledger.rows).toEqual([]);
	});

	it("does not register a saved phone that Meta does not list under its WABA", async () => {
		fetchMock.mockResolvedValueOnce(ok({ data: [{ id: "1000000000000009" }] }));
		await expect(autoRegister()).resolves.toMatchObject({
			status: "skipped",
			reason: "not_registrable",
		});
		expect(ledger.rows).toEqual([]);
		expect(writeCalls()).toEqual([]);
	});

	it("maps a Meta register failure, settles the ledger row and never retries", async () => {
		meta.register = {
			code: 133005,
			message: `PIN ${PIN} mismatch`,
			details: `token ${TOKEN} was used`,
		};

		const outcome = await autoRegister();

		expect(outcome).toEqual({
			status: "failed",
			error: "pin_mismatch",
			metaCode: 133005,
			fbtraceId: "trace-133005",
			detail: "PIN [redacted] mismatch — token [redacted] was used",
			attempts: { used72h: 1, localCap: 8 },
		});
		expect(registerCalls()).toHaveLength(1);
		expect(ledger.rows[0]?.metadata).toEqual({
			phoneNumberId: PHONE,
			channelId: CHANNEL,
			action: "register",
			source: "import",
			outcome: "error",
			stage: "register",
			metaCode: 133005,
			fbtraceId: "trace-133005",
		});
		expect(captureExceptionMock).toHaveBeenCalledTimes(1);
		expectNoSecrets(outcome);
		expectNoSecrets(ledger.rows);
		expectNoSecrets(
			captureExceptionMock.mock.calls.map(([error, context]) => [
				(error as Error).message,
				error,
				context,
			]),
		);
		for (const spy of consoleSpies) expectNoSecrets(spy.mock.calls);
	});

	it("fails closed without a Meta write when the ledger is unavailable", async () => {
		ledger.failCount = true;
		await expect(autoRegister()).resolves.toEqual({
			status: "failed",
			error: "registration_ledger_unavailable",
		});
		expect(writeCalls()).toEqual([]);

		ledger.failCount = false;
		ledger.failInsert = true;
		await expect(autoRegister()).resolves.toEqual({
			status: "failed",
			error: "registration_ledger_unavailable",
		});
		expect(writeCalls()).toEqual([]);
	});

	it("never throws: an internal failure becomes registration_action_failed", async () => {
		listChannelsMock.mockRejectedValue(
			new Error(`transport rejected ${TOKEN}`),
		);
		await expect(autoRegister()).resolves.toEqual({
			status: "failed",
			error: "registration_action_failed",
		});
		expect(captureExceptionMock).toHaveBeenCalledWith(
			expect.any(Error),
			expect.objectContaining({ stage: "auto_register", source: "import" }),
		);
		expectNoSecrets(
			captureExceptionMock.mock.calls.map(([error, context]) => [
				(error as Error).message,
				(error as Error).cause,
				context,
			]),
		);
	});
});

describe("registerPhoneNumberGuarded — ledger edge cases", () => {
	const guarded = (overrides: Record<string, unknown> = {}) =>
		registerPhoneNumberGuarded({
			workspaceId: WS,
			userId: USER,
			phoneNumberId: PHONE,
			wabaId: WABA,
			channelId: CHANNEL,
			accessToken: TOKEN,
			source: "settings",
			...overrides,
		});

	it("backs off when a concurrent attempt took the last slot (re-count)", async () => {
		ledger.countQueue = [7, 9];
		await expect(guarded()).resolves.toMatchObject({
			kind: "budget_exhausted",
			attempts: { used72h: 8, localCap: 8 },
		});
		expect(writeCalls()).toEqual([]);
		expect(ledger.rows[0]?.metadata.outcome).toBe("budget_exhausted");
		expect(resolveOrCreateWorkspacePhonePinMock).not.toHaveBeenCalled();
	});

	it("marks its row aborted when the re-count fails", async () => {
		ledger.countQueue = [0];
		const original = fakeAdmin.from;
		let counts = 0;
		createAdminClientMock.mockReturnValue({
			from: (table: string) => {
				const t = original(table);
				return {
					...t,
					select: (...args: unknown[]) => {
						counts += 1;
						if (counts === 2) throw new Error("db down");
						return (t.select as (...a: unknown[]) => unknown)(...args);
					},
				};
			},
		});
		await expect(guarded()).resolves.toEqual({ kind: "ledger_unavailable" });
		expect(ledger.rows[0]?.metadata.outcome).toBe("aborted");
		expect(writeCalls()).toEqual([]);
	});

	it("marks its row aborted and makes no Meta write when the PIN cannot be resolved", async () => {
		resolveOrCreateWorkspacePhonePinMock.mockRejectedValue(
			new Error("vault_rpc_error: down"),
		);
		await expect(guarded()).rejects.toThrow("vault_rpc_error: down");
		expect(ledger.rows[0]?.metadata.outcome).toBe("aborted");
		expect(writeCalls()).toEqual([]);
	});

	it("swallows a failed settle update after a successful register", async () => {
		ledger.failUpdate = true;
		await expect(guarded()).resolves.toMatchObject({ kind: "registered" });
		expect(registerCalls()).toHaveLength(1);
	});

	it("counts a network failure on register as an attempt and does not retry", async () => {
		meta.register = new TypeError("fetch failed");
		await expect(guarded()).rejects.toThrow("fetch failed");
		expect(registerCalls()).toHaveLength(1);
		expect(ledger.rows[0]?.metadata).toMatchObject({
			outcome: "error",
			stage: "register",
		});
	});

	it("uses an operator PIN for this one call without touching the workspace PIN", async () => {
		await expect(guarded({ operatorPin: "135791" })).resolves.toMatchObject({
			kind: "registered",
		});
		expect(registerCalls()[0]?.body).toEqual({
			messaging_product: "whatsapp",
			pin: "135791",
		});
		expect(resolveOrCreateWorkspacePhonePinMock).not.toHaveBeenCalled();
		expect(storeWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(JSON.stringify(ledger.rows)).not.toContain("135791");
	});
});

describe("registerEmbeddedSignupPhone", () => {
	const es = () =>
		registerEmbeddedSignupPhone({
			workspaceId: WS,
			userId: USER,
			phoneNumberId: PHONE,
			wabaId: WABA,
			accessToken: TOKEN,
		});

	it.each([
		["registered now", PENDING],
		["already CONNECTED", CONNECTED],
		["coexistence", { ...PENDING, is_on_biz_app: true }],
	])("phoneRegistered is true when %s", async (_label, status) => {
		meta.status = status;
		await expect(es()).resolves.toEqual({ phoneRegistered: true });
	});

	it("records the attempt without a channel id and source embedded_signup", async () => {
		await es();
		expect(ledger.rows[0]?.metadata).toEqual({
			phoneNumberId: PHONE,
			action: "register",
			source: "embedded_signup",
			outcome: "success",
		});
	});

	it("returns a mapped registrationError on a Meta failure", async () => {
		meta.register = { code: 133016, message: "Rate limited" };
		await expect(es()).resolves.toEqual({
			phoneRegistered: false,
			registrationError: {
				error: "registration_rate_limited",
				metaCode: 133016,
				fbtraceId: "trace-133016",
				detail: "Rate limited",
				retryAfterSec: 259200,
			},
		});
	});

	it("returns the first blocker when blocked", async () => {
		meta.status = { ...PENDING, name_status: "NONE" };
		await expect(es()).resolves.toEqual({
			phoneRegistered: false,
			registrationError: { error: "display_name_unavailable" },
		});
		expect(writeCalls()).toEqual([]);
	});

	it("never throws", async () => {
		resolveOrCreateWorkspacePhonePinMock.mockRejectedValue(new Error("boom"));
		await expect(es()).resolves.toEqual({
			phoneRegistered: false,
			registrationError: { error: "registration_action_failed" },
		});
	});
});
