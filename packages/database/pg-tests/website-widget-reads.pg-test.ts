// Website-widget poll reads through the REAL harness PostgREST (every
// migration applied). Two things only a real PostgREST can prove:
//  - the widget lookup by slug embeds its channel through the composite
//    foreign key website_widget_channels_channel_provider_fkey and returns
//    the same summary as before, in one request;
//  - a session resolved once (token read, conversation + visitor in
//    parallel) can be handed to the transcript and append calls.
// Generated workspaces and synthetic data only.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
	createWebsiteWidgetChannel,
	getWebsiteWidgetChannelBySlug,
} from "../src/adapters/channels";
import {
	appendWebsiteWidgetVisitorMessageInSupabase,
	createWebsiteWidgetSessionInSupabase,
	listWebsiteWidgetMessagesInSupabase,
	readWebsiteWidgetSessionByTokenInSupabase,
} from "../src/adapters/website-widget-public";
import { createPool, createRestClient, dropWorkspace } from "./harness";

vi.mock("../src/broadcast", () => ({ broadcastEvent: vi.fn() }));

const pool = createPool(2);
const admin = createRestClient("service_role");
const workspaces: string[] = [];

const widgetWorkspace = async () => {
	const workspaceId = randomUUID();
	workspaces.push(workspaceId);
	await pool.query(
		"insert into public.workspaces (id, slug, name) values ($1, $2, 'pg harness')",
		[workspaceId, `pg-harness-${workspaceId.slice(0, 8)}`],
	);
	const slug = `pg-widget-${workspaceId.slice(0, 8)}`;
	const created = await createWebsiteWidgetChannel(admin, {
		workspaceId,
		displayName: "Synthetic widget",
		slug,
		allowedOrigins: ["https://widget.example.test"],
		identityMode: "signed_hmac",
		identityRequired: true,
	});
	return { workspaceId, slug, created };
};

afterAll(async () => {
	for (const workspaceId of workspaces) {
		await dropWorkspace(pool, workspaceId);
	}
	await pool.end();
});

describe("website widget poll reads (real PostgREST)", () => {
	it("embeds the channel through the composite foreign key", async () => {
		const { workspaceId, slug, created } = await widgetWorkspace();
		const other = await widgetWorkspace();

		const expected = {
			...created,
			websiteWidget: { ...created.websiteWidget, workspaceId },
		};
		await expect(getWebsiteWidgetChannelBySlug(admin, slug)).resolves.toEqual(
			expected,
		);
		await expect(
			getWebsiteWidgetChannelBySlug(admin, slug, workspaceId),
		).resolves.toEqual(expected);
		// Scoped to another workspace, or an unknown slug: not found.
		await expect(
			getWebsiteWidgetChannelBySlug(admin, slug, other.workspaceId),
		).resolves.toBeNull();
		await expect(
			getWebsiteWidgetChannelBySlug(admin, `pg-missing-${randomUUID()}`),
		).resolves.toBeNull();
	});

	it("reuses a resolved session for the transcript and append calls", async () => {
		const { workspaceId, created } = await widgetWorkspace();
		const scope = { workspaceId, channelId: created.id };
		const envelope = await createWebsiteWidgetSessionInSupabase(admin, {
			...scope,
			anonymousId: `anon-${randomUUID()}`,
		});
		const input = {
			...scope,
			sessionId: envelope.sessionId,
			sessionToken: envelope.sessionToken,
		};

		const session = await readWebsiteWidgetSessionByTokenInSupabase(
			admin,
			input,
		);
		expect(session).toMatchObject({
			id: envelope.sessionId,
			conversation_id: envelope.conversationId,
			contact_id: envelope.contactId,
			identity_state: "anonymous",
		});
		await expect(
			readWebsiteWidgetSessionByTokenInSupabase(admin, {
				...input,
				sessionToken: "wws_synthetic_wrong_token",
			}),
		).resolves.toBeNull();

		const appended = await appendWebsiteWidgetVisitorMessageInSupabase(admin, {
			...input,
			text: "Synthetic hello",
			clientMessageId: "pg-cmid-1",
			session,
		});
		expect(appended).toMatchObject({
			clientMessageId: "pg-cmid-1",
			conversationId: envelope.conversationId,
			text: "Synthetic hello",
		});

		const fresh = await listWebsiteWidgetMessagesInSupabase(admin, input);
		const reused = await listWebsiteWidgetMessagesInSupabase(admin, {
			...input,
			session,
		});
		expect(reused).toEqual(fresh);
		expect(reused).toEqual([
			expect.objectContaining({
				id: appended?.id,
				clientMessageId: "pg-cmid-1",
				text: "Synthetic hello",
			}),
		]);
	});
});
