import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Real requireChannelConfigAccess + settingsAuthErrorResponse; only the auth
// session and the membership resolver are mocked (role matrix below).
const authMock = vi.hoisted(() => vi.fn());
const resolveOperatorWorkspaceAccessForRequestMock = vi.hoisted(() => vi.fn());
const listChannelsMock = vi.hoisted(() => vi.fn());
const resolveWabaManagementAccessTokenMock = vi.hoisted(() => vi.fn());
const resolveOrCreateWorkspacePhonePinMock = vi.hoisted(() => vi.fn());
const storeWorkspaceSecretMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest:
		resolveOperatorWorkspaceAccessForRequestMock,
}));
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

import { GET, POST } from "./route";

// Synthetic identifiers and secrets only.
const WS = "ws-registration-route";
const USER = "user-registration-route";
const CHANNEL = "channel-default";
const SLOT_CHANNEL = "channel-second-waba";
const PHONE = "1000000000000001";
const SLOT_PHONE = "1000000000000002";
const WABA = "2000000000000001";
const SLOT_WABA = "2000000000000002";
const DEFAULT_TOKEN = "DEFAULT_TOKEN_should_never_leak_0001";
const SLOT_TOKEN = "SLOT_TOKEN_should_never_leak_0002";
const WORKSPACE_PIN = "246810";
const OPERATOR_PIN = "135791";

// ── fake audit_logs ledger ─────────────────────────────────────────
type Row = Record<string, unknown> & { metadata: Record<string, unknown> };
const events: string[] = [];
const ledger = {
	rows: [] as Row[],
	failCount: false,
	failInsert: false,
};
const readColumn = (row: Row, column: string) =>
	column.startsWith("metadata->>")
		? row.metadata[column.slice("metadata->>".length)]
		: row[column];
const filterBuilder = (onRun: (rows: Row[]) => unknown) => {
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
		then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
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
					return ledger.failCount
						? { count: null, error: { message: "db down" } }
						: { count: rows.length, error: null };
				}),
			insert: (row: Row) => {
				const run = () => {
					events.push(`ledger:insert:${String(row.action)}`);
					if (ledger.failInsert) {
						return { data: null, error: { message: "db down" } };
					}
					const stored = {
						id: `row-${ledger.rows.length + 1}`,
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
						resolve: (v: unknown) => unknown,
						reject: (e: unknown) => unknown,
					) => Promise.resolve().then(run).then(resolve, reject),
				};
			},
			update: (values: { metadata: Record<string, unknown> }) =>
				filterBuilder((rows) => {
					events.push("ledger:update");
					for (const row of rows) row.metadata = values.metadata;
					return { error: null };
				}),
		};
	},
};
const seedAttempts = (count: number, phoneNumberId = PHONE) => {
	for (let i = 0; i < count; i++) {
		ledger.rows.push({
			id: `seed-${i}`,
			workspace_id: WS,
			actor_user_id: USER,
			action: "phone_registration_attempt",
			entity_type: "whatsapp_phone_number",
			resource_id: phoneNumberId,
			created_at: new Date().toISOString(),
			metadata: { phoneNumberId, outcome: "error" },
		});
	}
};

// ── fake Graph API (real @repo/whatsapp helpers over a stubbed fetch) ─────
type MetaFailure = {
	readonly code: number;
	readonly message?: string;
	readonly details?: string;
};
type GraphKind =
	| "status"
	| "waba_review"
	| "register"
	| "set_pin"
	| "request_code"
	| "verify_code";
const meta = {
	status: {} as Record<string, unknown> | MetaFailure,
	statusAfter: undefined as Record<string, unknown> | undefined,
	wabaReview: "APPROVED" as string | MetaFailure,
	failures: {} as Partial<Record<GraphKind, MetaFailure>>,
	registeredOk: false,
};
const graphCalls: {
	kind: GraphKind;
	phoneOrWaba: string;
	auth?: string;
	body?: unknown;
	url: string;
}[] = [];
const isFailure = (value: unknown): value is MetaFailure =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as MetaFailure).code === "number";
const metaErrorResponse = (failure: MetaFailure) =>
	new Response(
		JSON.stringify({
			error: {
				message: failure.message ?? "Meta rejected the request",
				type: "OAuthException",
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
	if (new URL(url).pathname.endsWith("/phone_numbers")) {
		const waba = new URL(url).pathname.split("/").at(-2);
		return ok({ data: [{ id: waba === SLOT_WABA ? SLOT_PHONE : PHONE }] });
	}
	const parsed = new URL(url);
	const [, id = "", action] = parsed.pathname.split("/").filter(Boolean);
	const method = init?.method ?? "GET";
	const kind: GraphKind =
		method === "GET"
			? id === WABA || id === SLOT_WABA
				? "waba_review"
				: "status"
			: action === "register"
				? "register"
				: action === "request_code"
					? "request_code"
					: action === "verify_code"
						? "verify_code"
						: "set_pin";
	graphCalls.push({
		kind,
		phoneOrWaba: id,
		auth: (init?.headers as Record<string, string> | undefined)?.Authorization,
		body: init?.body ? JSON.parse(String(init.body)) : undefined,
		url,
	});
	events.push(`meta:${kind}`);
	const failure = meta.failures[kind];
	if (failure) return metaErrorResponse(failure);
	if (kind === "register") meta.registeredOk = true;
	if (kind === "status") {
		const status =
			meta.registeredOk && meta.statusAfter ? meta.statusAfter : meta.status;
		return isFailure(status) ? metaErrorResponse(status) : ok(status);
	}
	if (kind === "waba_review") {
		return isFailure(meta.wabaReview)
			? metaErrorResponse(meta.wabaReview)
			: ok({ account_review_status: meta.wabaReview });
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
const PENDING_META = {
	status: "PENDING",
	codeVerificationStatus: "VERIFIED",
	nameStatus: "APPROVED",
	newNameStatus: null,
	platformType: "NOT_APPLICABLE",
	isOnBizApp: false,
	accountMode: "LIVE",
	qualityRating: "NA",
	healthCanSend: "AVAILABLE",
	verifiedName: "Example Support",
	displayPhoneNumber: "+1 555-010-0000",
	wabaReviewStatus: "APPROVED",
};

// ── request helpers ───────────────────────────────────────────────────────
const routeContext = (channelId: string) => ({
	params: Promise.resolve({ channelId }),
});
const url = (channelId: string) =>
	`http://localhost/api/settings/channels/${channelId}/registration`;
const get = (channelId = CHANNEL) =>
	GET(new Request(url(channelId)), routeContext(channelId));
const post = (
	body: unknown,
	channelId = CHANNEL,
	target: string | null = channelId === SLOT_CHANNEL
		? `"${SLOT_PHONE}:${SLOT_WABA}"`
		: `"${PHONE}:${WABA}"`,
) =>
	POST(
		new Request(url(channelId), {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				...(target ? { "If-Match": target } : {}),
			},
			body: typeof body === "string" ? body : JSON.stringify(body),
		}),
		routeContext(channelId),
	);
const read = async (response: Response) => {
	const raw = await response.text();
	return { status: response.status, raw, body: JSON.parse(raw) };
};
const signIn = (role: string | null, status = "active") => {
	authMock.mockResolvedValue({
		userId: USER,
		user: {
			email: "operator@example.com",
			email_confirmed_at: "2026-01-01T00:00:00.000Z",
		},
	});
	resolveOperatorWorkspaceAccessForRequestMock.mockResolvedValue({
		status,
		role,
		workspace: {
			id: WS,
			slug: "example",
			name: "Example",
			locale: "en",
			timezone: "UTC",
		},
		nextStep: "ok",
	});
};
const calls = (kind: GraphKind) =>
	graphCalls.filter((call) => call.kind === kind);
const writeCalls = () =>
	graphCalls.filter(
		(call) => call.kind !== "status" && call.kind !== "waba_review",
	);
const ledgerWrites = () =>
	events.filter(
		(event) => event.startsWith("ledger:") && event !== "ledger:count",
	);

const consoleSpies: ReturnType<typeof vi.spyOn>[] = [];
const SECRETS = [DEFAULT_TOKEN, SLOT_TOKEN, WORKSPACE_PIN, OPERATOR_PIN];
const expectNoSecrets = (value: unknown) => {
	const text = typeof value === "string" ? value : JSON.stringify(value);
	for (const secret of SECRETS) expect(text ?? "").not.toContain(secret);
};
const expectNoSecretsAnywhere = (raw: string) => {
	expectNoSecrets(raw);
	expectNoSecrets(ledger.rows);
	expectNoSecrets(
		captureExceptionMock.mock.calls.map(([error, context]) => [
			error instanceof Error ? `${error.name}: ${error.message}` : error,
			error,
			context,
		]),
	);
	for (const spy of consoleSpies) expectNoSecrets(spy.mock.calls);
};

beforeEach(() => {
	vi.clearAllMocks();
	events.length = 0;
	graphCalls.length = 0;
	ledger.rows = [];
	ledger.failCount = false;
	ledger.failInsert = false;
	meta.status = PENDING;
	meta.statusAfter = CONNECTED;
	meta.wabaReview = "APPROVED";
	meta.failures = {};
	meta.registeredOk = false;
	vi.stubGlobal("fetch", fetchMock);
	signIn("owner");
	createAdminClientMock.mockReturnValue(fakeAdmin);
	listChannelsMock.mockImplementation(async (workspaceId: string) =>
		workspaceId === WS
			? [
					{
						id: CHANNEL,
						provider: "meta_whatsapp_cloud",
						phoneNumberId: PHONE,
						wabaId: WABA,
					},
					{
						id: SLOT_CHANNEL,
						provider: "meta_whatsapp_cloud",
						phoneNumberId: SLOT_PHONE,
						wabaId: SLOT_WABA,
					},
					{
						id: "channel-placeholder",
						provider: "meta_whatsapp_cloud",
						phoneNumberId: "ws-registration-route-phone",
						wabaId: "default-waba",
					},
					{
						id: "channel-widget",
						provider: "website_widget",
						phoneNumberId: "1000000000000009",
						wabaId: "",
					},
				]
			: [],
	);
	// Per-channel token: the second WABA has its own slot token.
	resolveWabaManagementAccessTokenMock.mockImplementation(
		async (_admin: unknown, input: { wabaId?: string }) =>
			input.wabaId === SLOT_WABA ? SLOT_TOKEN : DEFAULT_TOKEN,
	);
	resolveOrCreateWorkspacePhonePinMock.mockResolvedValue({
		pin: WORKSPACE_PIN,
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

it("rejects a missing or stale target before credential lookup or writes", async () => {
	const current = await get();
	expect(current.headers.get("ETag")).toBe(`"${PHONE}:${WABA}"`);
	resolveWabaManagementAccessTokenMock.mockClear();
	graphCalls.length = 0;
	expect(
		(await post({ action: "reset_pin_and_register" }, CHANNEL, null)).status,
	).toBe(428);
	expect(
		(
			await post(
				{ action: "reset_pin_and_register" },
				CHANNEL,
				`"${SLOT_PHONE}:${WABA}"`,
			)
		).status,
	).toBe(412);
	expect(
		(
			await post(
				{ action: "reset_pin_and_register" },
				CHANNEL,
				`"${PHONE}:${SLOT_WABA}"`,
			)
		).status,
	).toBe(412);
	expect(resolveWabaManagementAccessTokenMock).not.toHaveBeenCalled();
	expect(graphCalls).toEqual([]);
	expect(ledgerWrites()).toEqual([]);
});

describe("auth (real requireChannelConfigAccess)", () => {
	it.each(["owner", "admin"])("allows %s", async (role) => {
		signIn(role);
		expect((await get()).status).toBe(200);
	});

	it.each([
		"billing",
		"user",
		"member",
	])("returns 403 for %s without touching Meta", async (role) => {
		signIn(role);
		const getResponse = await read(await get());
		const postResponse = await read(await post({ action: "register" }));
		expect(getResponse).toMatchObject({
			status: 403,
			body: { error: "forbidden" },
		});
		expect(postResponse).toMatchObject({
			status: 403,
			body: { error: "forbidden" },
		});
		expect(graphCalls).toEqual([]);
		expect(listChannelsMock).not.toHaveBeenCalled();
		expect(captureExceptionMock).not.toHaveBeenCalled();
	});

	it("returns 401 without a user", async () => {
		authMock.mockResolvedValue({ userId: null, user: null });
		expect(await read(await get())).toMatchObject({
			status: 401,
			body: { error: "unauthenticated" },
		});
		expect(await read(await post({ action: "register" }))).toMatchObject({
			status: 401,
			body: { error: "unauthenticated" },
		});
		expect(captureExceptionMock).not.toHaveBeenCalled();
	});

	it("returns 403 for an inactive membership", async () => {
		signIn("owner", "inactive");
		expect((await get()).status).toBe(403);
		expect((await post({ action: "register" })).status).toBe(403);
		expect(captureExceptionMock).not.toHaveBeenCalled();
	});

	it("checks auth before parsing the body", async () => {
		authMock.mockResolvedValue({ userId: null, user: null });
		expect((await post("not json")).status).toBe(401);
	});
});

describe("channel and token checks", () => {
	it("returns 404 for a channel outside the caller's workspace", async () => {
		const response = await read(await get("channel-of-another-workspace"));
		expect(response).toEqual({
			status: 404,
			raw: expect.any(String),
			body: { error: "channel_not_found" },
		});
		expect(listChannelsMock).toHaveBeenCalledWith(WS);
		expect(graphCalls).toEqual([]);
		expect(
			(await post({ action: "register" }, "channel-of-another-workspace"))
				.status,
		).toBe(404);
	});

	it.each([
		"channel-placeholder",
		"channel-widget",
	])("returns 409 channel_not_registrable for %s", async (channelId) => {
		expect(await read(await get(channelId))).toMatchObject({
			status: 409,
			body: { error: "channel_not_registrable" },
		});
		expect(
			await read(await post({ action: "register" }, channelId)),
		).toMatchObject({ status: 409 });
		expect(graphCalls).toEqual([]);
		expect(resolveWabaManagementAccessTokenMock).not.toHaveBeenCalled();
	});

	it("returns 412 when the channel has no token", async () => {
		resolveWabaManagementAccessTokenMock.mockResolvedValue(undefined);
		expect(await read(await get())).toMatchObject({
			status: 412,
			body: { error: "meta_access_token_missing" },
		});
		expect(await read(await post({ action: "register" }))).toMatchObject({
			status: 412,
			body: { error: "meta_access_token_missing" },
		});
		expect(graphCalls).toEqual([]);
	});

	it("resolves the per-channel token, never a workspace-default read", async () => {
		await get(SLOT_CHANNEL);
		expect(resolveWabaManagementAccessTokenMock).toHaveBeenCalledWith(
			fakeAdmin,
			{
				workspaceId: WS,
				wabaId: SLOT_WABA,
			},
		);
		expect(graphCalls.map((call) => call.auth)).toEqual([
			`Bearer ${SLOT_TOKEN}`,
			`Bearer ${SLOT_TOKEN}`,
		]);
		expect(graphCalls.every((call) => !call.url.includes(SLOT_TOKEN))).toBe(
			true,
		);
	});
});

describe("GET preflight (zero writes)", () => {
	it("reports a PENDING, registrable number", async () => {
		seedAttempts(3);
		const response = await read(await get());
		expect(response.status).toBe(200);
		expect(response.body).toEqual({
			channelId: CHANNEL,
			phoneNumberId: PHONE,
			meta: PENDING_META,
			needsRegistration: true,
			canRegister: true,
			blockers: [],
			attempts: { used72h: 3, localCap: 8 },
		});
		expect(graphCalls.map((call) => [call.kind, call.phoneOrWaba])).toEqual([
			["status", PHONE],
			["waba_review", WABA],
		]);
		expect(writeCalls()).toEqual([]);
		expect(ledgerWrites()).toEqual([]);
		expectNoSecretsAnywhere(response.raw);
	});

	it.each([
		["CONNECTED + CLOUD_API", CONNECTED, "APPROVED", false, false, []],
		[
			"coexistence (is_on_biz_app)",
			{ ...PENDING, is_on_biz_app: true },
			"APPROVED",
			false,
			false,
			[],
		],
		[
			"NOT_VERIFIED",
			{ ...PENDING, code_verification_status: "NOT_VERIFIED" },
			"APPROVED",
			true,
			false,
			["verification_required"],
		],
		[
			"name_status NONE",
			{ ...PENDING, name_status: "NONE" },
			"APPROVED",
			true,
			false,
			["display_name_unavailable"],
		],
		[
			"WABA review not APPROVED",
			PENDING,
			"PENDING",
			true,
			false,
			["waba_review_not_approved"],
		],
	] as const)("%s", async (_label, status, review, needsRegistration, canRegister, blockers) => {
		meta.status = status;
		meta.wabaReview = review;
		const response = await read(await get());
		expect(response.status).toBe(200);
		expect(response.body).toMatchObject({
			needsRegistration,
			canRegister,
			blockers,
		});
		expect(writeCalls()).toEqual([]);
		expect(ledgerWrites()).toEqual([]);
	});

	it("treats a failed WABA review read as unknown (no blocker)", async () => {
		meta.wabaReview = { code: 200, message: "No permission" };
		const response = await read(await get());
		expect(response.status).toBe(200);
		expect(response.body).toMatchObject({
			meta: { wabaReviewStatus: null },
			blockers: [],
			canRegister: true,
		});
	});

	it("cannot register once the local budget is spent", async () => {
		seedAttempts(8);
		expect((await read(await get())).body).toMatchObject({
			needsRegistration: true,
			canRegister: false,
			attempts: { used72h: 8, localCap: 8 },
		});
	});

	it("counts only this number's attempts in this workspace", async () => {
		seedAttempts(5, SLOT_PHONE);
		ledger.rows.push({
			id: "foreign",
			workspace_id: "another-workspace",
			actor_user_id: "someone",
			action: "phone_registration_attempt",
			entity_type: "whatsapp_phone_number",
			resource_id: PHONE,
			created_at: new Date().toISOString(),
			metadata: { phoneNumberId: PHONE, outcome: "error" },
		});
		expect((await read(await get())).body).toMatchObject({
			attempts: { used72h: 0, localCap: 8 },
		});
	});

	it("maps a failed phone status read", async () => {
		meta.status = { code: 190, message: "Error validating access token" };
		const response = await read(await get());
		expect(response).toMatchObject({
			status: 403,
			body: {
				error: "meta_token_invalid",
				metaCode: 190,
				fbtraceId: "trace-190",
				detail: "Error validating access token",
			},
		});
		expectNoSecretsAnywhere(response.raw);
	});

	it("fails closed with 503 when the ledger cannot be read", async () => {
		ledger.failCount = true;
		expect(await read(await get())).toMatchObject({
			status: 503,
			body: { error: "registration_ledger_unavailable" },
		});
	});

	it("returns 500 registration_status_failed on an unexpected error", async () => {
		listChannelsMock.mockRejectedValue(new Error("db down"));
		expect(await read(await get())).toMatchObject({
			status: 500,
			body: { error: "registration_status_failed" },
		});
		expect(captureExceptionMock).toHaveBeenCalledTimes(1);
	});
});

describe("POST register", () => {
	it("returns alreadyRegistered with no write when CONNECTED on Cloud API", async () => {
		meta.status = CONNECTED;
		const response = await read(await post({ action: "register" }));
		expect(response).toEqual({
			status: 200,
			raw: expect.any(String),
			body: {
				registered: true,
				alreadyRegistered: true,
				meta: {
					...PENDING_META,
					status: "CONNECTED",
					platformType: "CLOUD_API",
				},
				attempts: { used72h: 0, localCap: 8 },
			},
		});
		expect(writeCalls()).toEqual([]);
		expect(ledger.rows).toEqual([]);
		expect(resolveOrCreateWorkspacePhonePinMock).not.toHaveBeenCalled();
	});

	it("returns 409 with the blockers and no write when blocked", async () => {
		meta.status = { ...PENDING, code_verification_status: "NOT_VERIFIED" };
		expect(await read(await post({ action: "register" }))).toMatchObject({
			status: 409,
			body: {
				error: "verification_required",
				blockers: ["verification_required"],
				attempts: { used72h: 0, localCap: 8 },
			},
		});
		expect(writeCalls()).toEqual([]);
		expect(ledger.rows).toEqual([]);
	});

	it("returns 409 coexistence_number_skip_register with no write", async () => {
		meta.status = { ...PENDING, is_on_biz_app: true };
		expect(await read(await post({ action: "register" }))).toMatchObject({
			status: 409,
			body: { error: "coexistence_number_skip_register" },
		});
		expect(writeCalls()).toEqual([]);
		expect(ledger.rows).toEqual([]);
	});

	it("registers a non-default WABA number with its slot token and the existing workspace PIN", async () => {
		meta.status = { ...PENDING, id: SLOT_PHONE };
		meta.statusAfter = { ...CONNECTED, id: SLOT_PHONE };
		const response = await read(
			await post({ action: "register" }, SLOT_CHANNEL),
		);

		expect(response.status).toBe(200);
		expect(response.body).toEqual({
			registered: true,
			alreadyRegistered: false,
			meta: { ...PENDING_META, status: "CONNECTED", platformType: "CLOUD_API" },
			attempts: { used72h: 1, localCap: 8 },
		});
		expect(calls("register")).toEqual([
			expect.objectContaining({
				phoneOrWaba: SLOT_PHONE,
				auth: `Bearer ${SLOT_TOKEN}`,
				body: { messaging_product: "whatsapp", pin: WORKSPACE_PIN },
			}),
		]);
		expect(
			graphCalls.every((call) => call.auth === `Bearer ${SLOT_TOKEN}`),
		).toBe(true);
		expect(resolveOrCreateWorkspacePhonePinMock).toHaveBeenCalledWith({
			workspaceId: WS,
			actorUserId: USER,
		});
		expect(storeWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(ledger.rows.map((row) => [row.action, row.metadata])).toEqual([
			[
				"phone_registration_attempt",
				{
					phoneNumberId: SLOT_PHONE,
					channelId: SLOT_CHANNEL,
					action: "register",
					source: "settings",
					outcome: "success",
				},
			],
			[
				"phone_registered",
				{
					phoneNumberId: SLOT_PHONE,
					channelId: SLOT_CHANNEL,
					source: "settings",
				},
			],
		]);
		expectNoSecretsAnywhere(response.raw);
	});

	it("inserts the ledger row BEFORE the register fetch", async () => {
		await post({ action: "register" });
		const insertAt = events.indexOf("ledger:insert:phone_registration_attempt");
		const registerAt = events.indexOf("meta:register");
		expect(insertAt).toBeGreaterThan(-1);
		expect(registerAt).toBeGreaterThan(insertAt);
		expect(events.slice(0, 6)).toEqual([
			"meta:status",
			"meta:waba_review",
			"ledger:count",
			"ledger:insert:phone_registration_attempt",
			"ledger:count",
			"meta:register",
		]);
	});

	it.each([
		"12345",
		"1234567",
		"12a456",
		123456,
	])("rejects operator pin %j with 400 before any Meta call", async (pin) => {
		const response = await read(await post({ action: "register", pin }));
		expect(response).toMatchObject({
			status: 400,
			body: { error: "invalid_request" },
		});
		expect(graphCalls).toEqual([]);
		expect(response.raw).not.toContain(String(pin));
	});

	it("uses an operator PIN for this one call and never stores it", async () => {
		const response = await read(
			await post({ action: "register", pin: OPERATOR_PIN }),
		);
		expect(response.status).toBe(200);
		expect(calls("register")).toHaveLength(1);
		expect(calls("register")[0]?.body).toEqual({
			messaging_product: "whatsapp",
			pin: OPERATOR_PIN,
		});
		expect(storeWorkspaceSecretMock).not.toHaveBeenCalled();
		expect(resolveOrCreateWorkspacePhonePinMock).not.toHaveBeenCalled();
		expectNoSecretsAnywhere(response.raw);
	});

	it("returns 429 with no Meta write and no insert once 8 attempts are recorded", async () => {
		seedAttempts(8);
		expect(await read(await post({ action: "register" }))).toMatchObject({
			status: 429,
			body: {
				error: "registration_budget_exhausted",
				attempts: { used72h: 8, localCap: 8 },
			},
		});
		expect(writeCalls()).toEqual([]);
		expect(ledger.rows).toHaveLength(8);
	});

	it.each([
		["count", "failCount"],
		["insert", "failInsert"],
	] as const)("returns 503 with no Meta write when the ledger %s fails", async (_label, flag) => {
		ledger[flag] = true;
		expect(await read(await post({ action: "register" }))).toMatchObject({
			status: 503,
			body: { error: "registration_ledger_unavailable" },
		});
		expect(writeCalls()).toEqual([]);
	});

	it.each([
		[133005, "pin_mismatch", 409, undefined],
		[133006, "verification_required", 409, undefined],
		[133008, "pin_attempts_locked", 429, undefined],
		[133009, "pin_entered_too_quickly", 429, undefined],
		[133015, "recently_deleted_retry_later", 409, 300],
		[133016, "registration_rate_limited", 429, 259200],
		[133000, "incomplete_deregistration", 409, undefined],
		[133004, "meta_temporarily_unavailable", 503, undefined],
		[131000, "meta_temporarily_unavailable", 503, undefined],
		[2494100, "number_in_maintenance", 503, undefined],
		[133012, "capi_companion_linked", 409, undefined],
		[131031, "account_restricted", 403, undefined],
		[2388093, "migration_not_supported", 409, undefined],
		[200, "meta_permission_denied", 403, undefined],
		[10, "meta_permission_denied", 403, undefined],
		[190, "meta_token_invalid", 403, undefined],
		[100, "meta_invalid_request", 400, undefined],
		[999999, "registration_failed", 502, undefined],
	] as const)("maps Meta %i to %s (%i) with exactly one register call", async (code, error, status, retryAfterSec) => {
		meta.failures.register = { code, message: `Meta error ${code}` };
		const response = await read(await post({ action: "register" }));
		expect(response.status).toBe(status);
		expect(response.body).toEqual({
			error,
			metaCode: code,
			fbtraceId: `trace-${code}`,
			detail: `Meta error ${code}`,
			...(retryAfterSec ? { retryAfterSec } : {}),
			attempts: { used72h: 1, localCap: 8 },
		});
		expect(calls("register")).toHaveLength(1);
		expect(ledger.rows[0]?.metadata).toMatchObject({
			outcome: "error",
			metaCode: code,
			fbtraceId: `trace-${code}`,
		});
	});

	it("never retries: a second request after a failure is one more call, not a loop", async () => {
		meta.failures.register = { code: 133004 };
		await post({ action: "register" });
		expect(calls("register")).toHaveLength(1);
		await post({ action: "register" });
		expect(calls("register")).toHaveLength(2);
		expect(
			ledger.rows.filter((row) => row.action === "phone_registration_attempt"),
		).toHaveLength(2);
	});

	it("keeps the PIN and token out of every body, ledger row, log and Sentry call", async () => {
		meta.failures.register = {
			code: 133005,
			message: `PIN ${WORKSPACE_PIN} mismatch for ${DEFAULT_TOKEN}`,
			details: `bad pin ${WORKSPACE_PIN}`,
		};
		const response = await read(await post({ action: "register" }));
		expect(response.status).toBe(409);
		expect(response.body.detail).toBe(
			"PIN [redacted] mismatch for [redacted] — bad pin [redacted]",
		);
		expect(captureExceptionMock).toHaveBeenCalledTimes(1);
		expectNoSecretsAnywhere(response.raw);
	});

	it("returns 500 registration_action_failed on an unexpected error", async () => {
		resolveOrCreateWorkspacePhonePinMock.mockRejectedValue(
			new Error("vault_rpc_error: down"),
		);
		const response = await read(await post({ action: "register" }));
		expect(response).toMatchObject({
			status: 500,
			body: { error: "registration_action_failed" },
		});
		expect(writeCalls()).toEqual([]);
		expect(ledger.rows[0]?.metadata.outcome).toBe("aborted");
		expectNoSecretsAnywhere(response.raw);
	});
});

describe("POST reset_pin_and_register", () => {
	it("sets the workspace PIN, then registers with it (in that order)", async () => {
		const response = await read(
			await post({ action: "reset_pin_and_register" }),
		);
		expect(response).toMatchObject({
			status: 200,
			body: { registered: true, alreadyRegistered: false },
		});
		expect(writeCalls().map((call) => [call.kind, call.body])).toEqual([
			["set_pin", { pin: WORKSPACE_PIN }],
			["register", { messaging_product: "whatsapp", pin: WORKSPACE_PIN }],
		]);
		expect(calls("set_pin")[0]?.url).toMatch(/\/1000000000000001$/);
		expect(
			events.indexOf("ledger:insert:phone_registration_attempt"),
		).toBeLessThan(events.indexOf("meta:set_pin"));
		expect(resolveOrCreateWorkspacePhonePinMock).toHaveBeenCalledTimes(1);
		expect(ledger.rows[0]?.metadata).toMatchObject({
			action: "reset_pin_and_register",
			outcome: "success",
		});
		expectNoSecretsAnywhere(response.raw);
	});

	it("does not register when setting the PIN fails", async () => {
		meta.failures.set_pin = { code: 100, message: "Invalid parameter" };
		expect(
			await read(await post({ action: "reset_pin_and_register" })),
		).toMatchObject({
			status: 400,
			body: { error: "meta_invalid_request", metaCode: 100 },
		});
		expect(calls("set_pin")).toHaveLength(1);
		expect(calls("register")).toEqual([]);
		expect(ledger.rows[0]?.metadata).toMatchObject({
			outcome: "error",
			stage: "set_pin",
		});
	});

	it("rejects an operator pin on reset (400)", async () => {
		expect(
			(await post({ action: "reset_pin_and_register", pin: OPERATOR_PIN }))
				.status,
		).toBe(400);
		expect(graphCalls).toEqual([]);
	});
});

describe("POST request_code", () => {
	it("makes no call when the number is already VERIFIED", async () => {
		expect(
			await read(await post({ action: "request_code", codeMethod: "SMS" })),
		).toMatchObject({ status: 200, body: { alreadyVerified: true } });
		expect(writeCalls()).toEqual([]);
		expect(ledger.rows).toEqual([]);
	});

	it("requests one code for an unverified number", async () => {
		meta.status = { ...PENDING, code_verification_status: "NOT_VERIFIED" };
		expect(
			await read(
				await post({
					action: "request_code",
					codeMethod: "VOICE",
					language: "it_IT",
				}),
			),
		).toMatchObject({ status: 200, body: { codeRequested: true } });
		expect(writeCalls().map((call) => [call.kind, call.body])).toEqual([
			["request_code", { code_method: "VOICE", language: "it_IT" }],
		]);
		expect(ledger.rows).toEqual([]);
	});

	it("treats Meta 136024 as alreadyVerified", async () => {
		meta.status = { ...PENDING, code_verification_status: "NOT_VERIFIED" };
		meta.failures.request_code = { code: 136024 };
		expect(
			await read(await post({ action: "request_code", codeMethod: "SMS" })),
		).toMatchObject({ status: 200, body: { alreadyVerified: true } });
		expect(calls("request_code")).toHaveLength(1);
	});

	it("maps other request_code failures", async () => {
		meta.status = { ...PENDING, code_verification_status: "NOT_VERIFIED" };
		meta.failures.request_code = { code: 131031 };
		expect(
			await read(await post({ action: "request_code", codeMethod: "SMS" })),
		).toMatchObject({ status: 403, body: { error: "account_restricted" } });
	});
});

describe("POST verify_code", () => {
	it("strips hyphens/spaces, verifies once and re-reads the status", async () => {
		meta.status = { ...PENDING, code_verification_status: "NOT_VERIFIED" };
		meta.statusAfter = undefined;
		const response = await read(
			await post({ action: "verify_code", code: "123-456" }),
		);
		expect(response.status).toBe(200);
		expect(response.body).toEqual({
			verified: true,
			meta: { ...PENDING_META, codeVerificationStatus: "NOT_VERIFIED" },
		});
		expect(graphCalls.map((call) => call.kind)).toEqual([
			"verify_code",
			"status",
			"waba_review",
		]);
		expect(calls("verify_code")[0]?.body).toEqual({ code: "123456" });
	});

	it("maps an invalid code (136025)", async () => {
		meta.failures.verify_code = { code: 136025 };
		expect(
			await read(await post({ action: "verify_code", code: "123456" })),
		).toMatchObject({
			status: 400,
			body: { error: "verification_code_invalid" },
		});
	});

	it.each([
		"12",
		"abcdef",
		"123456789",
	])("rejects code %j with 400", async (code) => {
		expect((await post({ action: "verify_code", code })).status).toBe(400);
		expect(graphCalls).toEqual([]);
	});
});

describe("POST body validation", () => {
	it.each([
		["an unknown action", { action: "deregister" }],
		["a missing action", {}],
		["a non-JSON body", "not json"],
		["an extra field", { action: "register", token: "x" }],
	])("returns 400 invalid_request for %s", async (_label, body) => {
		expect(await read(await post(body))).toMatchObject({
			status: 400,
			body: { error: "invalid_request" },
		});
		expect(graphCalls).toEqual([]);
		expect(listChannelsMock).not.toHaveBeenCalled();
	});
});
