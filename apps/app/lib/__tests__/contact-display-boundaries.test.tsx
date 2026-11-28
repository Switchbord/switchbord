import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// BORD-1128 (PR #1625 review, blocker 1): Contact.avatarUrl is canonical out
// of @repo/database (the public API contract). The app maps it to the
// authorized /api/media path only at the boundaries that hand contacts to the
// browser: the inbox SSR loader, the inbox conversation list/detail/start
// routes, the contacts SSR loader and the contacts list/create/update routes.

const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const CONTACT = "7d6c5b4a-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const BUCKET = "sb12-media-test-eu-south-1";
const AVATAR_KEY = `contacts/${WS}/${CONTACT}/avatar-0123456789ab.jpg`;
const STORED = `https://${BUCKET}.s3.eu-south-1.amazonaws.com/workspace-attachments/${AVATAR_KEY}`;
const DISPLAY = `/api/media/workspace-attachments/${AVATAR_KEY}`;
const EXTERNAL = "https://cdn.example.com/profile/avatar.jpg";
const CONVERSATION = "2c366a3f-8f13-4fd7-a7a9-44f0af4a8c8e";

const db = vi.hoisted(() => ({
	getConversationById: vi.fn(),
	getConversationByIdMarkingRead: vi.fn(),
	listConversationEnvelopesByIds: vi.fn(),
	listConversations: vi.fn(),
	listConversationsKeyset: vi.fn(),
	markConversationRead: vi.fn(),
	startConversationForContact: vi.fn(),
	listContactsFiltered: vi.fn(),
	createContact: vi.fn(),
	updateContact: vi.fn(),
	deleteContact: vi.fn(),
	listTemplateMenu: vi.fn(async () => []),
	getSettingsOverview: vi.fn(async () => ({
		onboarding: { complete: true, checklist: {} },
		channels: [],
	})),
	getRuntimeStatus: vi.fn(async () => ({ connected: true })),
	getRuntimeIdentity: vi.fn(() => ({
		buildVersion: "test",
		environment: "development",
	})),
	getUserSettingsProfile: vi.fn(async () => ({ displayName: "Operator" })),
	getUserWorkspaces: vi.fn(async () => []),
}));
const inboxWorkspaceProps = vi.hoisted(() => vi.fn());
const contactsWorkspaceProps = vi.hoisted(() => vi.fn());

vi.mock("@repo/database", () => db);
vi.mock("@repo/auth/server", () => ({
	auth: vi.fn(async () => ({
		userId: "user-1",
		user: { email: "operator@example.com", email_confirmed_at: "now" },
	})),
}));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: vi.fn(async () => ({
		status: "active",
		workspace: { id: WS },
		role: "admin",
	})),
}));
vi.mock("@/lib/settings-auth", () => ({
	requireSettingsAccess: vi.fn(async () => ({ workspaceId: WS })),
	requireContactManagementAccess: vi.fn(async () => ({ workspaceId: WS })),
	requireContactDeletionAccess: vi.fn(async () => ({ workspaceId: WS })),
}));
vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));
vi.mock("next/navigation", () => ({
	redirect: vi.fn((path: string) => {
		throw new Error(`redirect:${path}`);
	}),
}));
vi.mock("next-intl/server", () => ({
	getTranslations: vi.fn(async () => (key: string) => key),
}));
vi.mock("@/components/app-shell", () => ({
	AppShell: ({ children }: { children: React.ReactNode }) => (
		<div>{children}</div>
	),
}));
vi.mock("@/components/inbox-workspace", () => ({
	InboxWorkspace: (props: Record<string, unknown>) => {
		inboxWorkspaceProps(props);
		return null;
	},
}));
vi.mock("@/components/contacts-workspace", () => ({
	ContactsWorkspace: (props: Record<string, unknown>) => {
		contactsWorkspaceProps(props);
		return null;
	},
}));
vi.mock("@/lib/onboarding-access", () => ({
	shouldShowGettingStartedFlow: vi.fn(() => false),
}));
vi.mock("@/lib/gb-agent-inbox-access", () => ({
	resolveGbAgentInboxAccess: vi.fn(async () => ({
		anyAllowed: false,
		humanReview: false,
	})),
}));

const contact = (avatarUrl: string | null, id = CONTACT) => ({
	id,
	name: "Test Contact",
	avatarUrl,
	tags: [],
});
const conversation = (avatarUrl: string | null, id = CONVERSATION) => ({
	id,
	contact: contact(avatarUrl),
	messages: [],
});

const json = (body: unknown) =>
	new Request("https://app.example.test/api", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});

const avatarOf = (value: { contact?: { avatarUrl?: unknown } }) =>
	value.contact?.avatarUrl;

beforeEach(() => {
	vi.stubEnv("STORAGE_DRIVER", "aws_s3");
	vi.stubEnv("STORAGE_REGION", "eu-south-1");
	vi.stubEnv("STORAGE_BUCKET", BUCKET);
	vi.stubEnv("STORAGE_PUBLIC_URL", "");
	vi.stubEnv("STORAGE_ENDPOINT", "");
	vi.stubEnv("STORAGE_LEGACY_PUBLIC_URLS", "");
	inboxWorkspaceProps.mockReset();
	contactsWorkspaceProps.mockReset();
	db.listConversations.mockResolvedValue([
		conversation(STORED),
		conversation(EXTERNAL, "conv-external"),
	]);
	db.getConversationById.mockResolvedValue(conversation(STORED));
	db.getConversationByIdMarkingRead.mockResolvedValue(conversation(STORED));
	db.listConversationEnvelopesByIds.mockResolvedValue([conversation(STORED)]);
	db.markConversationRead.mockResolvedValue(conversation(STORED));
	db.listConversationsKeyset.mockResolvedValue({
		conversations: [conversation(STORED), conversation(null, "conv-no-avatar")],
		nextCursor: null,
	});
	db.startConversationForContact.mockResolvedValue({
		mode: "created",
		conversation: conversation(STORED),
	});
	db.listContactsFiltered.mockResolvedValue({
		contacts: [contact(STORED), contact(EXTERNAL, "contact-external")],
		totalCount: 2,
	});
	db.createContact.mockResolvedValue(contact(STORED));
	db.updateContact.mockResolvedValue(contact(STORED));
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe.each([
	{ flag: "true", expected: DISPLAY },
	{ flag: "false", expected: STORED },
])("app contact avatar boundaries, STORAGE_PRIVATE_MEDIA=$flag (BORD-1128)", ({
	flag,
	expected,
}) => {
	beforeEach(() => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", flag);
	});

	it("inbox SSR loader hands InboxWorkspace display avatars (deep link + page)", async () => {
		const { default: InboxPage } = await import("@/app/inbox/page");
		render(
			await InboxPage({
				searchParams: Promise.resolve({ conversation: CONVERSATION }),
			}),
		);
		const props = inboxWorkspaceProps.mock.calls.at(-1)?.[0] as {
			initialConversations: Array<{ contact: { avatarUrl: string | null } }>;
		};
		expect(props.initialConversations.map(avatarOf)).toStrictEqual([
			expected,
			EXTERNAL,
		]);
	});

	it("GET /api/inbox/conversations (keyset list) maps contact avatars", async () => {
		const { GET } = await import("@/app/api/inbox/conversations/route");
		const body = await (
			await GET(new Request("https://app.example.test/api/inbox/conversations"))
		).json();
		expect(body.conversations.map(avatarOf)).toStrictEqual([expected, null]);
	});

	it("GET /api/inbox/conversations?ids= (incl. envelope + markRead) maps contact avatars", async () => {
		const { GET } = await import("@/app/api/inbox/conversations/route");
		for (const query of [
			`ids=${CONVERSATION}`,
			`ids=${CONVERSATION}&markReadId=${CONVERSATION}&envelopeOnly=1`,
		]) {
			const body = await (
				await GET(
					new Request(
						`https://app.example.test/api/inbox/conversations?${query}`,
					),
				)
			).json();
			expect(body.conversations.map(avatarOf)).toStrictEqual([expected]);
		}
	});

	it("POST /api/inbox/conversations (start) maps the contact avatar", async () => {
		const { POST } = await import("@/app/api/inbox/conversations/route");
		const response = await POST(json({ contactId: CONTACT }));
		expect(response.status).toBe(201);
		expect(avatarOf((await response.json()).conversation)).toBe(expected);
	});

	it("GET /api/inbox/conversations/{id} (selected-conversation refresh) maps the contact avatar", async () => {
		const { GET } = await import(
			"@/app/api/inbox/conversations/[conversationId]/route"
		);
		const response = await GET(new Request("https://app.example.test/x"), {
			params: Promise.resolve({ conversationId: CONVERSATION }),
		});
		expect(avatarOf((await response.json()).conversation)).toBe(expected);
	});

	it("contacts SSR loader hands ContactsWorkspace display avatars", async () => {
		const { default: ContactsPage } = await import("@/app/contacts/page");
		render(await ContactsPage());
		const props = contactsWorkspaceProps.mock.calls.at(-1)?.[0] as {
			initialContacts: Array<{ avatarUrl: string | null }>;
		};
		expect(props.initialContacts.map((c) => c.avatarUrl)).toStrictEqual([
			expected,
			EXTERNAL,
		]);
	});

	it("GET/POST /api/contacts and PATCH /api/contacts/{id} map avatars", async () => {
		const contactsRoute = await import("@/app/api/contacts/route");
		const contactRoute = await import("@/app/api/contacts/[contactId]/route");
		const list = await (
			await contactsRoute.GET(
				new Request("https://app.example.test/api/contacts"),
			)
		).json();
		expect(
			list.contacts.map((c: { avatarUrl: string | null }) => c.avatarUrl),
		).toStrictEqual([expected, EXTERNAL]);
		const created = await (
			await contactsRoute.POST(
				json({ displayName: "Test Contact", phoneE164: "+15550100001" }),
			)
		).json();
		expect(created.contact.avatarUrl).toBe(expected);
		const updated = await (
			await contactRoute.PATCH(json({ displayName: "Renamed" }), {
				params: Promise.resolve({ contactId: CONTACT }),
			})
		).json();
		expect(updated.contact.avatarUrl).toBe(expected);
	});
});
