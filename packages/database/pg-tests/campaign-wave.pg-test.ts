import { afterAll, expect, it } from "vitest";
import { getCampaignWaveFromSupabase } from "../src/adapters/campaign-wave";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	seedMessage,
	seedOutboundMessage,
	seedWorkspace,
} from "./harness";

const pool = createPool();
const admin = createRestClient();
afterAll(() => pool.end());

it.each([
	"accepted",
	"queued",
])("counts %s recipients with null, foreign or inbound message links as unlinked (real PostgREST)", async (status) => {
	const ws = await seedWorkspace(pool);
	const other = await seedWorkspace(pool);
	try {
		const campaign = await pool.query<{ id: string }>(
			`insert into public.campaigns (workspace_id, channel_id, name)
				 values ($1, $2, 'Synthetic wave') returning id`,
			[ws.workspaceId, ws.channelId],
		);
		const campaignId = campaign.rows[0].id;
		const foreign = await seedOutboundMessage(pool, other);
		const inbound = await seedMessage(pool, ws, {
			direction: "inbound",
			status: "delivered",
		});
		const outbound = await seedOutboundMessage(pool, ws);
		const noProvider = await seedOutboundMessage(pool, ws);
		await pool.query(
			"update public.messages set provider_message_id = null where id = $1",
			[noProvider.id],
		);

		const links = [null, foreign.id, inbound.id, outbound.id, noProvider.id];
		for (const [i, messageId] of links.entries()) {
			await pool.query(
				`with contact as (
					   insert into public.contacts (workspace_id, phone_e164)
					   values ($1, $2) returning id
					 )
					 insert into public.campaign_recipients
					   (workspace_id, campaign_id, contact_id, status, message_id)
					 select $1, $3, id, $4, $5 from contact`,
				[ws.workspaceId, `+1555010010${i}`, campaignId, status, messageId],
			);
		}

		const wave = await getCampaignWaveFromSupabase(
			admin,
			ws.workspaceId,
			campaignId,
		);
		expect(wave?.runs).toMatchObject([
			{
				id: campaignId,
				recipients: 5,
				acceptedUnlinked: status === "accepted" ? 3 : 0,
				queuedUnsent: status === "queued" ? 3 : 0,
				linked: 2,
				withProviderId: 1,
			},
		]);
	} finally {
		await dropWorkspace(pool, ws.workspaceId);
		await dropWorkspace(pool, other.workspaceId);
	}
});
