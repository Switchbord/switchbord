import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mapContactRow } from "../shared";
import {
	getUserWorkspacesFromSupabase,
	listUserWorkspaces,
	resolveOperatorAccessInSupabase,
} from "../workspaces";

// BORD-1128: the workspace context (app shell sidebar, workspace switcher,
// settings; app-only callers) carries stored logo URLs. Under
// STORAGE_PRIVATE_MEDIA=true they must be the authorized /api/media path;
// external URLs and flag off are unchanged. Contact.avatarUrl stays the
// stored canonical URL here (public API contract, see below).
const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const CONTACT = "7d6c5b4a-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const S3_BASE =
	"https://sb12-media-test-eu-south-1.s3.eu-south-1.amazonaws.com";
const LOGO_URL = `${S3_BASE}/workspace-logos/${WS}/logo.webp`;
const THUMB_URL = `${S3_BASE}/workspace-logos/${WS}/logo-thumb.webp`;
const AVATAR_KEY = `contacts/${WS}/${CONTACT}/avatar-0123456789ab.jpg`;
const AVATAR_URL = `${S3_BASE}/workspace-attachments/${AVATAR_KEY}`;
const EXTERNAL = "https://cdn.example.com/profile/avatar.jpg";

const membershipRow = (workspace: Record<string, unknown> = {}) => ({
	role: "admin",
	created_at: "2026-01-01T00:00:00.000Z",
	workspaces: {
		id: WS,
		slug: "acme",
		name: "Acme",
		locale: "en",
		timezone: "UTC",
		logo_url: LOGO_URL,
		logo_thumb_url: THUMB_URL,
		metadata_logo_url: null,
		...workspace,
	},
});

const fakeAdmin = (rows: readonly unknown[]) => {
	const query: Record<string, unknown> = {};
	for (const op of ["select", "eq", "order"]) query[op] = () => query;
	// biome-ignore lint/suspicious/noThenProperty: supabase query builder is thenable
	query.then = (
		resolve: (value: unknown) => unknown,
		reject?: (reason: unknown) => unknown,
	) => Promise.resolve({ data: rows, error: null }).then(resolve, reject);
	return { from: () => query } as never;
};

const contactRow = (avatarUrl: string | null) =>
	({
		id: CONTACT,
		external_reference_id: null,
		phone_e164: "+155****0001",
		name: "Alex",
		email: null,
		locale: "en-US",
		subscriber_status: "subscribed",
		wa_id: null,
		total_orders: 0,
		lifetime_value_cents: 0,
		last_inbound_at: null,
		last_outbound_at: null,
		avatar_url: avatarUrl,
	}) as never;

beforeEach(() => {
	vi.stubEnv("STORAGE_DRIVER", "aws_s3");
	vi.stubEnv("STORAGE_REGION", "eu-south-1");
	vi.stubEnv("STORAGE_BUCKET", "sb12-media-test-eu-south-1");
	vi.stubEnv("STORAGE_PUBLIC_URL", "");
	vi.stubEnv("STORAGE_ENDPOINT", "");
	vi.stubEnv("STORAGE_LEGACY_PUBLIC_URLS", "");
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("workspace context logo URLs (BORD-1128)", () => {
	it("flag on: memberships and the active workspace carry /api/media logo paths", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		const admin = fakeAdmin([membershipRow()]);
		const [membership] = await getUserWorkspacesFromSupabase(admin, "user-1");
		expect(membership?.workspace).toMatchObject({
			id: WS,
			logo_url: `/api/media/workspace-logos/${WS}/logo.webp`,
			logo_thumb_url: `/api/media/workspace-logos/${WS}/logo-thumb.webp`,
		});
		const access = await resolveOperatorAccessInSupabase(admin, {
			userId: "user-1",
			emailConfirmed: true,
		});
		expect(access.workspace).toMatchObject({
			logo_url: `/api/media/workspace-logos/${WS}/logo.webp`,
		});
	});

	it("flag on: external logo URLs and missing logos pass through", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		const [external, empty] = await getUserWorkspacesFromSupabase(
			fakeAdmin([
				membershipRow({ logo_url: EXTERNAL, logo_thumb_url: null }),
				membershipRow({ id: "ws-2", logo_url: null, logo_thumb_url: null }),
			]),
			"user-1",
		);
		expect(external?.workspace).toMatchObject({
			logo_url: EXTERNAL,
			logo_thumb_url: null,
		});
		expect(empty?.workspace).toMatchObject({
			logo_url: null,
			logo_thumb_url: null,
		});
	});

	it("flag on: the switcher list maps the metadata logoUrl", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		const [entry] = await listUserWorkspaces(
			fakeAdmin([membershipRow({ metadata_logo_url: LOGO_URL })]),
			"user-1",
		);
		expect(entry?.logoUrl).toBe(`/api/media/workspace-logos/${WS}/logo.webp`);
	});

	it("flag off: the workspace context is unchanged", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "false");
		const row = membershipRow();
		const [membership] = await getUserWorkspacesFromSupabase(
			fakeAdmin([row]),
			"user-1",
		);
		expect(membership?.workspace).toStrictEqual(row.workspaces);
	});
});

// PR #1625 review, blocker 1: mapContactRow feeds the public API (apps/api
// /v1/contacts, /v1/conversations, /internal/contacts), so it stays pure and
// returns the stored canonical URL. The app maps avatars for display at its
// own boundaries (apps/app/lib/contact-display.ts).
describe("mapContactRow avatarUrl (BORD-1128)", () => {
	it("flag on: stored S3 and legacy avatar URLs pass through unchanged", () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		const legacyBase = "https://bucket-legacy-test.up.railway.app";
		vi.stubEnv("STORAGE_LEGACY_PUBLIC_URLS", legacyBase);
		const legacyUrl = `${legacyBase}/workspace-attachments/${AVATAR_KEY}`;
		expect(mapContactRow(contactRow(AVATAR_URL), []).avatarUrl).toBe(
			AVATAR_URL,
		);
		expect(mapContactRow(contactRow(legacyUrl), []).avatarUrl).toBe(legacyUrl);
	});

	it("flag on: external avatars and null pass through", () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		expect(mapContactRow(contactRow(EXTERNAL), []).avatarUrl).toBe(EXTERNAL);
		expect(mapContactRow(contactRow(null), []).avatarUrl).toBeNull();
	});

	it("flag off: the stored avatar URL is unchanged", () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "false");
		expect(mapContactRow(contactRow(AVATAR_URL), []).avatarUrl).toBe(
			AVATAR_URL,
		);
	});
});
