import { NextRequest } from "next/server";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

// BORD-1128 (PR #1625 review, blocker 1): apps/api serializes the shared
// mapContactRow output. contacts.avatar_url holds the canonical storage URL,
// and API-key clients must get it byte-identical even with the production
// storage env and STORAGE_PRIVATE_MEDIA=true: apps/api has no /api/media
// route, and a relative path breaks `format: uri` validators. The real
// contacts/conversations adapters and mapContactRow run; only the Supabase
// client is faked.

const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const S3_CONTACT = "7d6c5b4a-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const LEGACY_CONTACT = "5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d";
const BUCKET = "sb12-media-test-eu-south-1";
const S3_BASE = `https://${BUCKET}.s3.eu-south-1.amazonaws.com`;
const LEGACY_BASE = "https://bucket-legacy-test.up.railway.app";
const S3_AVATAR = `${S3_BASE}/workspace-attachments/contacts/${WS}/${S3_CONTACT}/avatar-0123456789ab.jpg`;
const LEGACY_AVATAR = `${LEGACY_BASE}/workspace-attachments/contacts/${WS}/${LEGACY_CONTACT}/avatar-ba9876543210.jpg`;

const { tables, validateApiKeyMock, fakeSupabase } = vi.hoisted(() => {
	const tables: Record<string, readonly unknown[]> = {};
	// Permissive PostgREST stand-in: every filter/modifier chains and awaiting
	// resolves the seeded rows (one workspace, so the filters are moot).
	const query = (rows: readonly unknown[]): unknown => {
		const result = { data: rows, error: null, count: rows.length };
		const proxy: unknown = new Proxy(
			{},
			{
				get: (_target, prop) => {
					if (prop === "then") {
						return (
							resolve: (value: unknown) => unknown,
							reject?: (reason: unknown) => unknown,
						) => Promise.resolve(result).then(resolve, reject);
					}
					if (prop === "single" || prop === "maybeSingle") {
						return () =>
							Promise.resolve({ data: rows[0] ?? null, error: null });
					}
					return () => proxy;
				},
			},
		);
		return proxy;
	};
	return {
		tables,
		validateApiKeyMock: vi.fn(),
		fakeSupabase: () => ({
			from: (table: string) => query(tables[table] ?? []),
			rpc: () => query([]),
		}),
	};
});

type ListFromSupabase = (
	admin: unknown,
	limit: number,
	offset: number,
	workspaceId: string,
) => Promise<unknown[]>;

vi.mock("@repo/database", async () => {
	const contacts = await vi.importActual<{
		listContactsFromSupabase: ListFromSupabase;
	}>("@repo/database/src/adapters/contacts");
	const conversations = await vi.importActual<{
		listConversationsFromSupabase: ListFromSupabase;
	}>("@repo/database/src/adapters/conversations");
	return {
		validateApiKey: validateApiKeyMock,
		listContacts: (limit: number, offset: number, workspaceId: string) =>
			contacts.listContactsFromSupabase(
				fakeSupabase(),
				limit,
				offset,
				workspaceId,
			),
		listConversations: (limit: number, offset: number, workspaceId: string) =>
			conversations.listConversationsFromSupabase(
				fakeSupabase(),
				limit,
				offset,
				workspaceId,
			),
	};
});

vi.mock("@/lib/workspace-resolver", () => ({
	resolveDefaultWorkspaceId: vi.fn(async () => WS),
}));

const contactRow = (id: string, avatarUrl: string, phone: string) => ({
	id,
	workspace_id: WS,
	external_reference_id: null,
	phone_e164: phone,
	name: "Test Contact",
	email: null,
	locale: "en-US",
	subscriber_status: "subscribed",
	wa_id: null,
	total_orders: 0,
	lifetime_value_cents: 0,
	last_inbound_at: null,
	last_outbound_at: null,
	avatar_url: avatarUrl,
	created_at: "2026-11-01T10:00:00.000Z",
	updated_at: "2026-11-01T10:00:00.000Z",
});

const conversationRow = (id: string, contactId: string) => ({
	id,
	workspace_id: WS,
	contact_id: contactId,
	channel_id: null,
	status: "open",
	subject: null,
	unread_count: 0,
	last_message_at: "2026-11-16T10:00:00.000Z",
	created_at: "2026-11-01T10:00:00.000Z",
	updated_at: "2026-11-16T10:00:00.000Z",
	archived_at: null,
	closed_at: null,
	pinned_at: null,
	muted_until: null,
	metadata: {},
});

const apiRequest = (path: string) =>
	new Request(`https://api.example.test${path}`, {
		headers: { authorization: "Bearer test-api-key" },
	});

const avatarsById = (contacts: ReadonlyArray<Record<string, unknown>>) =>
	Object.fromEntries(contacts.map((c) => [c.id, c.avatarUrl]));

beforeEach(() => {
	// Production-shaped storage env (api project == app project).
	vi.stubEnv("STORAGE_DRIVER", "aws_s3");
	vi.stubEnv("STORAGE_REGION", "eu-south-1");
	vi.stubEnv("STORAGE_BUCKET", BUCKET);
	vi.stubEnv("STORAGE_PUBLIC_URL", "");
	vi.stubEnv("STORAGE_ENDPOINT", "");
	vi.stubEnv("STORAGE_LEGACY_PUBLIC_URLS", LEGACY_BASE);
	vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
	tables.contacts = [
		contactRow(S3_CONTACT, S3_AVATAR, "+15550100001"),
		contactRow(LEGACY_CONTACT, LEGACY_AVATAR, "+15550100002"),
	];
	tables.conversations = [
		conversationRow("9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b", S3_CONTACT),
		conversationRow("8d7c6b5a-4f3e-4d2c-9b1a-0f9e8d7c6b5a", LEGACY_CONTACT),
	];
	validateApiKeyMock.mockReset();
	validateApiKeyMock.mockResolvedValue({
		id: "key-1",
		workspaceId: WS,
		scope: "data_read",
	});
});

afterEach(() => {
	vi.unstubAllEnvs();
});

// The first import pulls in the real adapters; under a loaded full-suite
// run that cold load alone can exceed the 5 s per-test timeout.
let routes: {
	contacts: typeof import("../app/api/v1/contacts/route");
	contact: typeof import("../app/api/v1/contacts/[contactId]/route");
	internalContacts: typeof import("../app/internal/contacts/route");
	conversations: typeof import("../app/api/v1/conversations/route");
};
beforeAll(async () => {
	routes = {
		contacts: await import("../app/api/v1/contacts/route"),
		contact: await import("../app/api/v1/contacts/[contactId]/route"),
		internalContacts: await import("../app/internal/contacts/route"),
		conversations: await import("../app/api/v1/conversations/route"),
	};
}, 60_000);

describe("public API contact avatarUrl stays canonical under STORAGE_PRIVATE_MEDIA (BORD-1128)", () => {
	it("precondition: this env does map both URLs for app display", async () => {
		const { resolveMediaDisplayUrl } = await import("@repo/storage/media-url");
		expect(resolveMediaDisplayUrl(S3_AVATAR)).toBe(
			`/api/media/workspace-attachments/contacts/${WS}/${S3_CONTACT}/avatar-0123456789ab.jpg`,
		);
		expect(resolveMediaDisplayUrl(LEGACY_AVATAR)).toMatch(/^\/api\/media\//);
	});

	it("GET /v1/contacts returns the stored S3 and legacy URLs byte-identical", async () => {
		const { GET } = routes.contacts;
		const response = await GET(apiRequest("/api/v1/contacts"));
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(avatarsById(body.data)).toStrictEqual({
			[S3_CONTACT]: S3_AVATAR,
			[LEGACY_CONTACT]: LEGACY_AVATAR,
		});
	});

	it("GET /v1/contacts/{id} returns the stored URL byte-identical", async () => {
		const { GET } = routes.contact;
		const response = await GET(apiRequest(`/api/v1/contacts/${S3_CONTACT}`), {
			params: Promise.resolve({ contactId: S3_CONTACT }),
		});
		expect(response.status).toBe(200);
		expect((await response.json()).data.avatarUrl).toBe(S3_AVATAR);
	});

	it("GET /internal/contacts returns the stored URLs byte-identical", async () => {
		const { GET } = routes.internalContacts;
		const response = await GET(
			new NextRequest("https://api.example.test/internal/contacts"),
		);
		expect(response.status).toBe(200);
		expect(avatarsById((await response.json()).contacts)).toStrictEqual({
			[S3_CONTACT]: S3_AVATAR,
			[LEGACY_CONTACT]: LEGACY_AVATAR,
		});
	});

	it("GET /v1/conversations embeds contacts with the stored URLs byte-identical", async () => {
		const { GET } = routes.conversations;
		const response = await GET(apiRequest("/api/v1/conversations"));
		const body = await response.json();
		expect(response.status, JSON.stringify(body)).toBe(200);
		expect(body.data).toHaveLength(2);
		expect(
			avatarsById(
				body.data.map((c: { contact: Record<string, unknown> }) => c.contact),
			),
		).toStrictEqual({
			[S3_CONTACT]: S3_AVATAR,
			[LEGACY_CONTACT]: LEGACY_AVATAR,
		});
	});
});
