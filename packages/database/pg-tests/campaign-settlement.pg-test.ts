// Real PostgREST, both campaign guard triggers and fenced lease RPCs. No provider.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { markCampaignFailed } from "../src/adapters/campaign-scheduler";
import { settleDrainingCampaignsInSupabase } from "../src/adapters/campaign-settlement";
import {
	CAMPAIGN_DISPATCH_BATCH_SIZE,
	dispatchCampaignInSupabase,
	launchCampaignInSupabase,
	materializeCampaignRecipientsInSupabase,
	previewCampaignMaterializationInSupabase,
	updateCampaignSettingsInSupabase,
} from "../src/adapters/campaigns";
import { executeOutboxJobInSupabase } from "../src/adapters/outbox";
import {
	claimNextOutboxJobLeaseFromSupabase,
	completeOutboxJobLeaseInSupabase,
	failOutboxJobLeaseInSupabase,
	releaseExpiredOutboxLeasesInSupabase,
} from "../src/adapters/outbox-lease";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	seedWorkspace,
	waitForLockWaiter,
} from "./harness";

vi.mock("../src/broadcast", () => ({ broadcastEvent: vi.fn() }));
vi.mock("../src/adapters/outbox-doorbell", () => ({
	isOutboxDoorbellEnabled: () => false,
}));

const access = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settings-auth", () => ({
	requireOperationsAccess: access,
	requireSettingsAccess: access,
}));
vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));
vi.mock("@repo/database", () => ({
	createAdminClient: () => rest,
	updateCampaignSettings: (
		input: Parameters<typeof updateCampaignSettingsInSupabase>[1],
	) => updateCampaignSettingsInSupabase(rest, input),
}));

const pool = createPool();
const rest = createRestClient();
const workspaces: string[] = [];
const actors: string[] = [];
const tick = () => settleDrainingCampaignsInSupabase(rest);
afterEach(async () => {
	vi.restoreAllMocks();
	for (const id of workspaces.splice(0)) await dropWorkspace(pool, id);
	for (const id of actors.splice(0))
		await pool.query("delete from auth.users where id=$1", [id]);
});
afterAll(() => pool.end());

const fixture = async () => {
	const { workspaceId, channelId, contactId } = await seedWorkspace(pool);
	workspaces.push(workspaceId);
	await pool.query(
		`update public.contacts set consent_state='opted_in', subscriber_status='subscribed' where id=$1`,
		[contactId],
	);
	const campaign = await pool.query<{ id: string }>(
		`with template as (
		   insert into public.templates (workspace_id, channel_id, name, status, locale, category, preview, components)
		   values ($1,$2,'synthetic','approved','en_US','marketing','Sample','[{"type":"BODY","text":"Sample"}]') returning id
		 ) insert into public.campaigns (workspace_id, channel_id, template_id, name, status, metadata)
		 select $1,$2,id,'synthetic','running','{"keep":true}' from template returning id`,
		[workspaceId, channelId],
	);
	const campaignId = campaign.rows[0].id;
	await pool.query(
		`insert into public.campaign_recipients (workspace_id, campaign_id, contact_id)
		 values ($1,$2,$3)`,
		[workspaceId, campaignId, contactId],
	);
	const state = async () =>
		(
			await pool.query(
				`select c.status, c.metadata, j.status as child, j.last_error
				 from public.campaigns c left join public.outbox_jobs j
				 on j.workspace_id=c.workspace_id and (j.payload->>'campaignId')::uuid=c.id
				 and j.job_type='message.dispatch' where c.id=$1`,
				[campaignId],
			)
		).rows;
	const dispatch = () =>
		dispatchCampaignInSupabase(rest, campaignId, workspaceId);
	const claim = async (type = "message.dispatch") => {
		const lease = await claimNextOutboxJobLeaseFromSupabase(rest, {
			workspaceId,
			includeJobTypes: [type],
			leaseSeconds: 60,
		});
		if (!lease || lease.job.jobType !== type)
			throw new Error(`no claimable ${type}`);
		return { jobId: lease.job.id, leaseToken: lease.leaseToken };
	};
	return { workspaceId, campaignId, contactId, dispatch, state, claim };
};

const operatorFixture = async () => {
	const f = await fixture();
	await pool.query("insert into auth.users(id) values($1)", [f.contactId]);
	actors.push(f.contactId);
	access.mockResolvedValue({ workspaceId: f.workspaceId, userId: f.contactId });
	return f;
};

const audienceFixture = async (status: "running" | "draft") => {
	const f = await fixture();
	await pool.query(
		"delete from public.campaign_recipients where campaign_id=$1",
		[f.campaignId],
	);
	await pool.query(
		`update public.campaigns set status=$1, metadata=jsonb_build_object(
		  'audienceDefinition', '{"kind":"all"}'::jsonb,
		  'templateBinding', jsonb_build_object('templateId',template_id,'templateName','synthetic','locale','en_US','variables','[]'::jsonb))
		 where id=$2`,
		[status, f.campaignId],
	);
	await pool.query(
		`insert into public.consent_events (workspace_id,channel_id,contact_id,event_type,source)
		 select workspace_id, channel_id, $1, 'opted_in','ui' from public.campaigns where id=$2`,
		[f.contactId, f.campaignId],
	);
	return f;
};

// Interleave two real transactions after the HTTP read and immediately before
// the conditional write. All requests still go to the local PostgREST server.
const beforeCampaignPatch = (action: () => Promise<void>, skip = 0) => {
	const original = globalThis.fetch;
	let intercepted = false;
	vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
		if (
			!intercepted &&
			init?.method === "PATCH" &&
			new URL(String(url)).pathname === "/campaigns" &&
			skip-- === 0
		) {
			intercepted = true;
			await action();
		}
		return original(url, init);
	});
	return () => expect(intercepted).toBe(true);
};

describe("campaign settlement with the inactive-campaign cancellation trigger", () => {
	it("launches using canonical database UUIDs for producer, message and child", async () => {
		const f = await audienceFixture("draft");
		await materializeCampaignRecipientsInSupabase(
			rest,
			f.campaignId,
			f.workspaceId,
		);
		const review = { reviewerId: f.contactId, sampleLimit: 1 };
		const preview = await previewCampaignMaterializationInSupabase(
			rest,
			f.campaignId,
			f.workspaceId,
			review,
		);
		expect(preview.queuedRecipientCount).toBe(1);
		const options = {
			...review,
			expectedQueuedRecipientCount: 1,
			...("reviewToken" in preview ? { reviewToken: preview.reviewToken } : {}),
			reauthorize: async () => {},
		};
		await launchCampaignInSupabase(
			rest,
			f.campaignId.toUpperCase(),
			f.workspaceId,
			options,
		);
		const producer = await f.claim("campaign.dispatch");
		await executeOutboxJobInSupabase(rest, producer.jobId);
		await completeOutboxJobLeaseInSupabase(rest, producer);
		await tick();
		const jobs = await pool.query(
			`select job_type, status, dedupe_key, payload->>'campaignId' as campaign_id
			 from public.outbox_jobs where workspace_id=$1 order by job_type`,
			[f.workspaceId],
		);
		expect(await f.state()).toMatchObject([
			{ status: "running", child: "pending" },
		]);
		expect(jobs.rows).toMatchObject([
			{
				job_type: "campaign.dispatch",
				status: "completed",
				campaign_id: f.campaignId,
				dedupe_key: `campaign.dispatch:${f.campaignId}`,
			},
			{
				job_type: "message.dispatch",
				status: "pending",
				campaign_id: f.campaignId,
			},
		]);
		expect(
			(
				await pool.query(
					`select payload->>'campaignId' as campaign_id from public.messages where workspace_id=$1`,
					[f.workspaceId],
				)
			).rows,
		).toEqual([{ campaign_id: f.campaignId }]);
		await completeOutboxJobLeaseInSupabase(rest, await f.claim());
		await tick();
		expect(await f.state()).toMatchObject([
			{ status: "completed", child: "completed" },
		]);
	});

	it.each([
		"mixed-case",
		"compact",
		"braced",
		"four-digit groups",
	])("holds for historical %s UUID spellings accepted by the guard", async (style) => {
		const f = await fixture();
		await f.dispatch();
		const upper = f.campaignId.toUpperCase();
		const compact = upper.replaceAll("-", "");
		const id =
			style === "mixed-case"
				? upper.slice(0, 18) + f.campaignId.slice(18)
				: style === "compact"
					? compact
					: style === "braced"
						? `{${upper}}`
						: compact.match(/.{4}/g)?.join("-");
		await pool.query(
			`update public.outbox_jobs set payload=jsonb_set(payload,'{campaignId}',to_jsonb($1::text)) where workspace_id=$2`,
			[id, f.workspaceId],
		);
		await tick();
		expect(await f.state()).toMatchObject([
			{ status: "running", child: "pending" },
		]);
		await completeOutboxJobLeaseInSupabase(rest, await f.claim());
		await tick();
		expect(await f.state()).toMatchObject([
			{ status: "completed", child: "completed" },
		]);
	});

	it.each([
		"settings",
		"stop AI",
	])("a stale %s write cannot remove a new drain marker", async (writer) => {
		const f = await operatorFixture();
		const { POST } = await import("../../../apps/app/app/api/ai/stop/route");
		const { PATCH } = await import(
			"../../../apps/app/app/api/campaigns/[campaignId]/route"
		);
		const intercepted = beforeCampaignPatch(async () => {
			await f.dispatch();
		});
		const response =
			writer === "settings"
				? await PATCH(
						new Request("http://localhost/api/campaigns", {
							method: "PATCH",
							body: JSON.stringify({ responderAutomation: null }),
						}),
						{ params: Promise.resolve({ campaignId: f.campaignId }) },
					)
				: await POST();
		intercepted();
		expect(response.status).toBe(writer === "settings" ? 409 : 200);
		expect(await response.json()).toMatchObject(
			writer === "settings"
				? { error: "campaign_settings_conflict" }
				: { campaignsUpdated: 1, auditLogged: true },
		);
		expect(await f.state()).toMatchObject([
			{
				status: "running",
				child: "pending",
				metadata: {
					keep: true,
					dispatchSettlementV1: "completed",
					...(writer === "stop AI"
						? {
								aiResponderStopped: { userId: f.contactId },
								responderAutomation: { enabled: false },
							}
						: {}),
				},
			},
		]);
		await completeOutboxJobLeaseInSupabase(rest, await f.claim());
		await tick();
		expect(await f.state()).toMatchObject([
			{ status: "completed", child: "completed" },
		]);
	});

	it("reports repeated STOP conflicts but still cancels AI jobs, not campaign sends", async () => {
		const f = await operatorFixture();
		await f.dispatch();
		await pool.query(
			`insert into public.outbox_jobs (workspace_id,job_type,payload) values ($1,'agent.run','{}')`,
			[f.workspaceId],
		);
		const { POST } = await import("../../../apps/app/app/api/ai/stop/route");
		const original = globalThis.fetch;
		let attempts = 0;
		vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
			if (
				init?.method === "PATCH" &&
				new URL(String(url)).pathname === "/campaigns"
			) {
				attempts++;
				await pool.query("update public.campaigns set name=$2 where id=$1", [
					f.campaignId,
					`concurrent edit ${attempts}`,
				]);
			}
			return original(url, init);
		});
		const response = await POST();
		expect(attempts).toBe(3);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: "campaign_stop_conflict",
			campaignsUpdated: 0,
			activeJobsCancelled: 1,
		});
		expect(await f.state()).toMatchObject([
			{
				status: "running",
				child: "pending",
				metadata: { dispatchSettlementV1: "completed" },
			},
		]);
		expect(
			(
				await pool.query(
					"select status from public.outbox_jobs where workspace_id=$1 and job_type='agent.run'",
					[f.workspaceId],
				)
			).rows,
		).toEqual([{ status: "cancelled" }]);
	});

	it("cannot append a recipient between the final drain probe and completion", async () => {
		const f = await audienceFixture("running");
		const intercepted = beforeCampaignPatch(async () => {
			await expect(
				materializeCampaignRecipientsInSupabase(
					rest,
					f.campaignId,
					f.workspaceId,
				),
			).rejects.toThrow(/draft/i);
		});
		await f.dispatch();
		intercepted();
		expect(await f.state()).toMatchObject([{ status: "completed" }]);
		expect(
			(
				await pool.query(
					"select id from public.campaign_recipients where campaign_id=$1",
					[f.campaignId],
				)
			).rows,
		).toEqual([]);
	});

	it("a concurrent launch wins the draft CAS before the first recipient insert", async () => {
		const f = await audienceFixture("draft");
		const intercepted = beforeCampaignPatch(async () => {
			await pool.query(
				`update public.campaigns set status='running',metadata=metadata||'{"dispatchSettlementV1":"completed"}' where id=$1`,
				[f.campaignId],
			);
		});
		await expect(
			materializeCampaignRecipientsInSupabase(
				rest,
				f.campaignId,
				f.workspaceId,
			),
		).rejects.toThrow(/draft/i);
		intercepted();
		expect(
			(
				await pool.query(
					"select id from public.campaign_recipients where campaign_id=$1",
					[f.campaignId],
				)
			).rows,
		).toEqual([]);
		expect(await f.state()).toMatchObject([
			{ status: "running", metadata: { dispatchSettlementV1: "completed" } },
		]);
	});

	it("does not attest or release a stage if the final receipt races an edit", async () => {
		const f = await audienceFixture("draft");
		const intercepted = beforeCampaignPatch(async () => {
			await updateCampaignSettingsInSupabase(rest, {
				workspaceId: f.workspaceId,
				campaignId: f.campaignId,
				autoArchiveAfterHours: 24,
			});
		}, 1);
		await expect(
			materializeCampaignRecipientsInSupabase(
				rest,
				f.campaignId,
				f.workspaceId,
			),
		).rejects.toThrow(/draft/i);
		intercepted();
		await expect(
			launchCampaignInSupabase(rest, f.campaignId, f.workspaceId),
		).rejects.toThrow();
		const [row] = await f.state();
		expect(row).toMatchObject({
			status: "draft",
			metadata: { audienceStagePending: true },
		});
		expect(row.metadata.materialization).toBeUndefined();
		expect(
			(
				await pool.query(
					"select id from public.outbox_jobs where workspace_id=$1",
					[f.workspaceId],
				)
			).rows,
		).toEqual([]);
	});

	it("does not cancel the last freshly enqueued child", async () => {
		const f = await fixture();
		await expect(f.dispatch()).resolves.toMatchObject({ dispatched: 1 });
		await pool.query(
			"update public.outbox_jobs set scheduled_at=now()+interval '1 year' where workspace_id=$1",
			[f.workspaceId],
		);
		await tick();
		expect(await f.state()).toMatchObject([
			{ status: "running", child: "pending", last_error: null },
		]);
	});

	it.each([
		"completed",
		"dead_letter",
	] as const)("waits through empty batch, lease and held retry, then drains on %s", async (outcome) => {
		const f = await fixture();
		await f.dispatch();
		const lease = await f.claim();
		await expect(f.dispatch()).resolves.toMatchObject({ total: 0 });
		await tick();
		expect(await f.state()).toMatchObject([
			{ status: "running", child: "running" },
		]);
		await failOutboxJobLeaseInSupabase(rest, {
			...lease,
			outcome: "rate_limited",
			errorMessage: "synthetic held retry",
			retryAt: new Date(Date.now() + 60_000).toISOString(),
		});
		await tick();
		expect(await f.state()).toMatchObject([
			{ status: "running", child: "rate_limited" },
		]);
		await pool.query(
			"update public.outbox_jobs set retry_after=now() where id=$1",
			[lease.jobId],
		);
		const retry = await f.claim();
		if (outcome === "completed")
			await completeOutboxJobLeaseInSupabase(rest, retry);
		else
			await failOutboxJobLeaseInSupabase(rest, {
				...retry,
				outcome,
				errorMessage: "synthetic failure",
			});
		await Promise.all([tick(), tick()]);
		await tick();
		expect(await f.state()).toEqual([
			{
				status: "completed",
				child: outcome,
				metadata: { keep: true },
				last_error: outcome === "completed" ? null : "synthetic failure",
			},
		]);
	});

	it("waits for the producing lease even if the last batch queues no sends", async () => {
		const f = await fixture();
		await pool.query(
			"update public.campaign_recipients set status='failed' where campaign_id=$1",
			[f.campaignId],
		);
		await pool.query(
			`insert into public.outbox_jobs (workspace_id,job_type,payload)
			 values ($1,'campaign.dispatch',jsonb_build_object('campaignId',$2::text))`,
			[f.workspaceId, f.campaignId],
		);
		const producer = await f.claim("campaign.dispatch");
		await executeOutboxJobInSupabase(rest, producer.jobId);
		await tick();
		expect(await f.state()).toMatchObject([{ status: "running", child: null }]);
		await completeOutboxJobLeaseInSupabase(rest, producer);
		await tick();
		expect(await f.state()).toMatchObject([
			{ status: "completed", child: null },
		]);
	});

	it("does not revive a separately cancelled child when draining", async () => {
		const f = await fixture();
		await f.dispatch();
		await pool.query(
			`update public.outbox_jobs set status='cancelled', last_error='synthetic stop'
			 where workspace_id=$1 and job_type='message.dispatch'`,
			[f.workspaceId],
		);
		await tick();
		expect(await f.state()).toMatchObject([
			{ status: "completed", child: "cancelled", last_error: "synthetic stop" },
		]);
	});

	it("keeps running through a real continuation job and the last batch's child", async () => {
		const f = await fixture();
		// One eligible contact at each end, opted-out entries between them.
		await pool.query(
			`with extra as (
			insert into public.contacts (workspace_id,phone_e164,consent_state,subscriber_status)
			select $1, '+155501' || lpad((i+1000)::text,5,'0'), case when i=$3 then 'opted_in' else 'opted_out' end, 'subscribed'
			from generate_series(1,$3::int) i returning id, phone_e164
		) insert into public.campaign_recipients (workspace_id,campaign_id,contact_id,created_at)
		select $1,$2,id,now()+row_number() over (order by phone_e164) * interval '1 second' from extra`,
			[f.workspaceId, f.campaignId, CAMPAIGN_DISPATCH_BATCH_SIZE],
		);
		await expect(
			dispatchCampaignInSupabase(
				rest,
				f.campaignId.toUpperCase(),
				f.workspaceId,
			),
		).resolves.toMatchObject({
			total: CAMPAIGN_DISPATCH_BATCH_SIZE,
			dispatched: 1,
		});
		const { rows } = await pool.query(
			`select dedupe_key, payload->>'campaignId' as campaign_id from public.outbox_jobs where workspace_id=$1 and job_type='campaign.dispatch'`,
			[f.workspaceId],
		);
		expect(rows).toEqual([
			{
				dedupe_key: expect.stringMatching(
					`^campaign.dispatch:${f.campaignId}:after:`,
				),
				campaign_id: f.campaignId,
			},
		]);
		await completeOutboxJobLeaseInSupabase(rest, await f.claim());
		await tick();
		expect(await f.state()).toMatchObject([
			{ status: "running", child: "completed" },
		]);
		const continuation = await f.claim("campaign.dispatch");
		await executeOutboxJobInSupabase(rest, continuation.jobId);
		await completeOutboxJobLeaseInSupabase(rest, continuation);
		await tick();
		expect((await f.state()).map((r) => r.child).sort()).toEqual([
			"completed",
			"pending",
		]);
		await completeOutboxJobLeaseInSupabase(rest, await f.claim());
		await tick();
		expect(await f.state()).toMatchObject([
			{ status: "completed", child: "completed" },
			{ status: "completed", child: "completed" },
		]);
	});

	it("never selects unmarked historical campaigns or settles across workspace boundaries", async () => {
		const active = await fixture();
		const historical = await fixture();
		await pool.query(
			"update public.campaign_recipients set status='failed' where campaign_id=$1",
			[historical.campaignId],
		);
		await active.dispatch();
		await markCampaignFailed(
			rest,
			active.campaignId,
			"foreign",
			historical.workspaceId,
		);
		await pool.query(
			`insert into public.outbox_jobs (workspace_id,job_type,payload)
		 values ($1,'campaign.dispatch',jsonb_build_object('campaignId',$2::text))`,
			[historical.workspaceId, active.campaignId],
		);
		await completeOutboxJobLeaseInSupabase(rest, await active.claim());
		await tick();
		expect(await active.state()).toMatchObject([
			{ status: "completed", child: "completed" },
		]);
		expect(await historical.state()).toMatchObject([
			{ status: "running", child: null, metadata: { keep: true } },
		]);
	});

	it("does not complete or retry an unlinked claim or queued recipient", async () => {
		const f = await fixture();
		await pool.query(
			"update public.campaign_recipients set status='accepted' where campaign_id=$1",
			[f.campaignId],
		);
		await expect(f.dispatch()).resolves.toMatchObject({ total: 0 });
		await tick();
		expect(await f.state()).toMatchObject([{ status: "running", child: null }]);
		await pool.query(
			"update public.campaign_recipients set status='queued' where campaign_id=$1",
			[f.campaignId],
		);
		await tick();
		expect(await f.state()).toMatchObject([{ status: "running", child: null }]);
		await pool.query(
			"update public.campaign_recipients set status='failed' where campaign_id=$1",
			[f.campaignId],
		);
		await tick();
		expect(await f.state()).toMatchObject([
			{ status: "completed", child: null },
		]);
	});

	it("defers a scheduler failure until previously enqueued jobs are terminal", async () => {
		const f = await fixture();
		await f.dispatch();
		await markCampaignFailed(rest, f.campaignId, "partial", f.workspaceId);
		await tick();
		expect(await f.state()).toMatchObject([
			{ status: "running", child: "pending" },
		]);
		await completeOutboxJobLeaseInSupabase(rest, await f.claim());
		await tick();
		expect(await f.state()).toMatchObject([
			{
				status: "failed",
				child: "completed",
				metadata: { keep: true, lastError: "partial" },
			},
		]);
	});

	it("settles a child dead-lettered by lease expiry with no worker completion callback", async () => {
		const f = await fixture();
		await f.dispatch();
		const { jobId } = await f.claim();
		await pool.query(
			`update public.outbox_jobs set max_attempts=attempt_count,
			started_at=now()-interval '2 minutes', lease_expires_at=now()-interval '1 minute' where id=$1`,
			[jobId],
		);
		await releaseExpiredOutboxLeasesInSupabase(rest, {
			legacyMaxAgeMinutes: 60,
		});
		await tick();
		expect(await f.state()).toMatchObject([
			{ status: "completed", child: "dead_letter" },
		]);
	});

	it.each([
		"paused",
		"cancelled",
	])("honors %s and leaves the trigger in control of held sends", async (status) => {
		const f = await fixture();
		await f.dispatch();
		await pool.query("update public.campaigns set status=$1 where id=$2", [
			status,
			f.campaignId,
		]);
		await markCampaignFailed(rest, f.campaignId, "late", f.workspaceId);
		await tick();
		expect(await f.state()).toMatchObject([
			{ status, child: "cancelled", last_error: "campaign_became_inactive" },
		]);
	});

	it("keeps the drain request when a metadata edit races the last batch", async () => {
		const f = await fixture();
		const writer = await pool.connect();
		try {
			await writer.query("begin");
			await writer.query(
				`update public.campaigns set metadata=metadata||'{"edit":true}' where id=$1`,
				[f.campaignId],
			);
			const race = f.dispatch();
			await waitForLockWaiter(pool, "campaigns");
			await writer.query("commit");
			await race;
		} finally {
			writer.release(true);
		}
		await completeOutboxJobLeaseInSupabase(rest, await f.claim());
		await tick();
		expect(await f.state()).toMatchObject([
			{ status: "completed", child: "completed", metadata: { edit: true } },
		]);
	});

	it.each([
		"paused",
		"running",
	])("a competing %s write wins the settlement CAS", async (status) => {
		const f = await fixture();
		await f.dispatch();
		await completeOutboxJobLeaseInSupabase(rest, await f.claim());
		const writer = await pool.connect();
		try {
			await writer.query("begin");
			await writer.query(
				`update public.campaigns set status=$1,metadata=metadata||'{"edit":true}' where id=$2`,
				[status, f.campaignId],
			);
			const race = tick();
			await waitForLockWaiter(pool, "campaigns");
			await writer.query("commit");
			await race;
		} finally {
			writer.release(true);
		}
		expect(await f.state()).toMatchObject([
			{ status, child: "completed", metadata: { edit: true } },
		]);
		await tick();
		expect(await f.state()).toMatchObject([
			{
				status: status === "running" ? "completed" : status,
				child: "completed",
				metadata: { edit: true },
			},
		]);
	});
});
