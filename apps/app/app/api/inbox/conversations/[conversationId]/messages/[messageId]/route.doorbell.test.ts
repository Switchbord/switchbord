// BORD-1091 (ADR Q §3.2 site 9): approving a WhatsApp draft enqueues
// message.dispatch directly; the route rings the outbox doorbell once, after the
// insert, through the database package (a no-op unless OUTBOX_DOORBELL=sqs).
// Its own PostgREST requests stay byte-identical to the base commit
// (fixture recorded on e2496817, before the ring call existed).
import { beforeEach, describe, expect, it, vi } from "vitest";

const events = vi.hoisted(() => [] as unknown[]);
const authMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const ringByDedupeKeyMock = vi.hoisted(() =>
	vi.fn(async (_admin: unknown, input: unknown) => {
		events.push(["ring", input]);
	}),
);

vi.mock("@repo/analytics/server", () => ({
	analytics: { capture: vi.fn() },
	flushAnalyticsBackground: vi.fn(),
}));
vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));
vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	softDeleteMessageInSupabase: vi.fn(),
	ringOutboxDoorbellByDedupeKey: ringByDedupeKeyMock,
}));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

import { PATCH } from "./route";

const MESSAGE_ID = "11111111-1111-4111-8111-111111111111";

type Result = { data: unknown; error: unknown };

/** Records each query as (table, chain of builder calls) and answers per table. */
const createRecordingAdmin = (options: {
	provider?: string;
	outboxInsertError?: unknown;
}) => {
	const answer = (table: string, chain: unknown[][]): Result => {
		const write = chain[0]?.[0];
		if (table === "messages" && write === "select") {
			return {
				data: {
					id: MESSAGE_ID,
					status: "draft",
					body: "Draft body",
					conversation_id: "conv-1",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					send_mode: "freeform",
					template_name: null,
					payload: {},
				},
				error: null,
			};
		}
		if (table === "conversations") {
			return { data: { id: "conv-1", channel_id: "channel-1" }, error: null };
		}
		if (table === "channels") {
			return {
				data: {
					id: "channel-1",
					provider: options.provider ?? "meta_whatsapp_cloud",
				},
				error: null,
			};
		}
		if (table === "messages" && write === "update") {
			return { data: { id: MESSAGE_ID }, error: null };
		}
		if (table === "outbox_jobs") {
			return { data: null, error: options.outboxInsertError ?? null };
		}
		throw new Error(`unexpected query on ${table}`);
	};
	return {
		from: (table: string) => {
			const chain: unknown[][] = [];
			const settle = () => {
				events.push(["request", table, chain]);
				return Promise.resolve(answer(table, chain));
			};
			const builder: Record<string, unknown> = {};
			for (const method of ["select", "insert", "update", "upsert", "eq"]) {
				builder[method] = (...args: unknown[]) => {
					chain.push([method, ...JSON.parse(JSON.stringify(args))]);
					return builder;
				};
			}
			for (const terminal of ["single", "maybeSingle"]) {
				builder[terminal] = () => {
					chain.push([terminal]);
					return settle();
				};
			}
			// biome-ignore lint/suspicious/noThenProperty: awaitable like the real PostgREST builder.
			builder.then = (
				onFulfilled: (value: Result) => unknown,
				onRejected: (error: unknown) => unknown,
			) => settle().then(onFulfilled, onRejected);
			return builder;
		},
	};
};

const approve = () =>
	PATCH(
		new Request(
			`http://localhost/api/inbox/conversations/conv-1/messages/${MESSAGE_ID}`,
			{
				method: "PATCH",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ action: "approve" }),
			},
		),
		{
			params: Promise.resolve({
				conversationId: "conv-1",
				messageId: MESSAGE_ID,
			}),
		},
	);

describe("PATCH approve draft → outbox doorbell", () => {
	beforeEach(() => {
		events.length = 0;
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-11-18T09:00:00.000Z"));
		authMock.mockReset();
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockReset();
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		});
		ringByDedupeKeyMock.mockClear();
		createAdminClientMock.mockReset();
		vi.spyOn(console, "error").mockImplementation(() => undefined);
	});

	it("rings once after the outbox insert; requests unchanged from the base commit", async () => {
		const admin = createRecordingAdmin({});
		createAdminClientMock.mockReturnValue(admin);

		const response = await approve();

		expect(response.status).toBe(200);
		const requests = events.filter(
			(event) => (event as unknown[])[0] === "request",
		);
		await expect(
			`${JSON.stringify(requests, null, "\t")}\n`,
		).toMatchFileSnapshot("./__fixtures__/approve-requests.flag-off.snap");
		expect(ringByDedupeKeyMock).toHaveBeenCalledTimes(1);
		expect(ringByDedupeKeyMock).toHaveBeenCalledWith(admin, {
			workspaceId: "ws-1",
			dedupeKey: `conv-1:${MESSAGE_ID}`,
			writeError: null,
		});
		const kinds = events.map((event) => (event as unknown[])[0]);
		expect(kinds.at(-1)).toBe("ring"); // after the insert, the last request
	});

	it("passes the insert error on, so a failed or duplicate insert rings nothing", async () => {
		const insertError = { message: "duplicate key value", code: "23505" };
		createAdminClientMock.mockReturnValue(
			createRecordingAdmin({ outboxInsertError: insertError }),
		);
		const response = await approve();
		expect(response.status).toBe(200); // unchanged: the route ignores insert errors
		expect(ringByDedupeKeyMock).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ writeError: insertError }),
		);
	});

	it("website widget drafts enqueue nothing and ring nothing", async () => {
		createAdminClientMock.mockReturnValue(
			createRecordingAdmin({ provider: "website_widget" }),
		);
		const response = await approve();
		expect(response.status).toBe(200);
		expect(ringByDedupeKeyMock).not.toHaveBeenCalled();
	});
});
