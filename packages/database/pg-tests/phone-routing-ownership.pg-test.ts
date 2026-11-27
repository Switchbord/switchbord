// P1 (phone routing takeover): the REAL channel writers through the harness
// PostgREST, with every migration (and so the channels → routing triggers of
// 20260529000000 / 20260711000100) applied. A workspace cannot take another
// workspace's phone_number_routing row; the explicit release path (owner
// deactivates its channel + verified new owner) still moves it, with the
// triggers in place. Generated workspaces, synthetic numeric ids only.
import { randomInt, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import {
	createWorkspaceChannel,
	deactivateWorkspaceChannel,
	updateChannelSettingsInSupabase,
	updateWorkspaceChannel,
} from "../src/adapters/channels";
import { createPool, createRestClient, dropWorkspace } from "./harness";

vi.mock("../src/broadcast", () => ({ broadcastEvent: vi.fn() }));

const pool = createPool(4);
const admin = createRestClient("service_role");
const workspaces: string[] = [];

const metaId = (lead: string) =>
	`${lead}000${randomInt(10 ** 11, 10 ** 12 - 1)}`;
let e164 = 0;

type Tenant = {
	readonly workspaceId: string;
	readonly channelId: string;
	readonly phoneNumberId: string;
	readonly wabaId: string;
};

/** A workspace with one active Meta channel (the trigger creates its route). */
const tenant = async (): Promise<Tenant> => {
	const workspaceId = randomUUID();
	workspaces.push(workspaceId);
	await pool.query(
		"insert into public.workspaces (id, slug, name) values ($1, $2, 'pg harness')",
		[workspaceId, `pg-harness-${workspaceId.slice(0, 8)}`],
	);
	const phoneNumberId = metaId("1");
	const wabaId = metaId("2");
	e164 += 1;
	const channel = await pool.query<{ id: string }>(
		`insert into public.channels (workspace_id, waba_id, phone_number_id, phone_number_e164, is_active)
		 values ($1, $2, $3, $4, true) returning id`,
		[
			workspaceId,
			wabaId,
			phoneNumberId,
			`+155501${String(e164 % 100).padStart(2, "0")}`,
		],
	);
	await pool.query(
		"update public.workspaces set metadata = jsonb_build_object('activeChannelId', $2::text) where id = $1",
		[workspaceId, channel.rows[0].id],
	);
	return {
		workspaceId,
		channelId: channel.rows[0].id,
		phoneNumberId,
		wabaId,
	};
};

const route = async (phoneNumberId: string) =>
	(
		await pool.query<{
			workspace_id: string;
			channel_id: string;
			is_active: boolean;
		}>(
			"select workspace_id, channel_id, is_active from public.phone_number_routing where phone_number_id = $1",
			[phoneNumberId],
		)
	).rows[0];

const channelPhone = async (channelId: string) =>
	(
		await pool.query<{ phone_number_id: string; is_active: boolean }>(
			"select phone_number_id, is_active from public.channels where id = $1",
			[channelId],
		)
	).rows[0];

afterAll(async () => {
	for (const workspaceId of workspaces) {
		await dropWorkspace(pool, workspaceId);
	}
	await pool.end();
});

describe("phone_number_routing ownership (real Postgres + triggers)", () => {
	it("the Settings identity save refuses another workspace's number", async () => {
		const victim = await tenant();
		const attacker = await tenant();

		await expect(
			updateChannelSettingsInSupabase(admin, {
				workspaceId: attacker.workspaceId,
				displayName: "Attacker",
				isActive: true,
				phoneNumberId: victim.phoneNumberId,
				wabaId: attacker.wabaId,
			}),
		).rejects.toThrow("phone_number_claimed");

		expect(await route(victim.phoneNumberId)).toEqual({
			workspace_id: victim.workspaceId,
			channel_id: victim.channelId,
			is_active: true,
		});
		expect((await channelPhone(attacker.channelId)).phone_number_id).toBe(
			attacker.phoneNumberId,
		);
	});

	it("refuses it with a Graph proof while the owner's channel is active", async () => {
		const victim = await tenant();
		const attacker = await tenant();

		await expect(
			createWorkspaceChannel(admin, {
				workspaceId: attacker.workspaceId,
				displayName: "Second",
				phoneNumberId: victim.phoneNumberId,
				wabaId: attacker.wabaId,
				phoneNumberE164: "+15550199001",
				verifiedPhoneOwnership: {
					phoneNumberId: victim.phoneNumberId,
					wabaId: attacker.wabaId,
				},
			}),
		).rejects.toThrow("phone_number_claimed");
		expect((await route(victim.phoneNumberId)).workspace_id).toBe(
			victim.workspaceId,
		);
	});

	it("re-saving the workspace's own channel keeps its route", async () => {
		const owner = await tenant();

		await updateWorkspaceChannel(admin, {
			workspaceId: owner.workspaceId,
			channelId: owner.channelId,
			displayName: "Renamed",
			phoneNumberId: owner.phoneNumberId,
		});

		expect(await route(owner.phoneNumberId)).toEqual({
			workspace_id: owner.workspaceId,
			channel_id: owner.channelId,
			is_active: true,
		});
	});

	it("moves a released number to a verified new owner; the old owner cannot take it back", async () => {
		const previous = await tenant();
		const next = await tenant();

		await deactivateWorkspaceChannel(admin, {
			workspaceId: previous.workspaceId,
			channelId: previous.channelId,
		});
		expect((await route(previous.phoneNumberId)).is_active).toBe(false);

		const moved = await createWorkspaceChannel(admin, {
			workspaceId: next.workspaceId,
			displayName: "Moved",
			phoneNumberId: previous.phoneNumberId,
			wabaId: next.wabaId,
			phoneNumberE164: "+15550199002",
			verifiedPhoneOwnership: {
				phoneNumberId: previous.phoneNumberId,
				wabaId: next.wabaId,
			},
		});

		expect(await route(previous.phoneNumberId)).toEqual({
			workspace_id: next.workspaceId,
			channel_id: moved.id,
			is_active: true,
		});
		const audits = await pool.query<{ workspace_id: string; action: string }>(
			`select workspace_id, action from public.audit_logs
			 where workspace_id = any($1::uuid[]) and action like 'settings.channel.phone_routing_%'`,
			[[previous.workspaceId, next.workspaceId]],
		);
		expect(audits.rows).toEqual(
			expect.arrayContaining([
				{
					workspace_id: next.workspaceId,
					action: "settings.channel.phone_routing_claimed",
				},
				{
					workspace_id: previous.workspaceId,
					action: "settings.channel.phone_routing_released",
				},
			]),
		);

		await expect(
			updateWorkspaceChannel(admin, {
				workspaceId: previous.workspaceId,
				channelId: previous.channelId,
				isActive: true,
			}),
		).rejects.toThrow("phone_number_claimed");
		expect((await route(previous.phoneNumberId)).workspace_id).toBe(
			next.workspaceId,
		);
		expect((await channelPhone(previous.channelId)).is_active).toBe(false);
	});

	it("does not move a released number without a proof", async () => {
		const previous = await tenant();
		const next = await tenant();
		await deactivateWorkspaceChannel(admin, {
			workspaceId: previous.workspaceId,
			channelId: previous.channelId,
		});

		await expect(
			createWorkspaceChannel(admin, {
				workspaceId: next.workspaceId,
				displayName: "Unverified",
				phoneNumberId: previous.phoneNumberId,
				wabaId: next.wabaId,
				phoneNumberE164: "+15550199003",
			}),
		).rejects.toThrow("phone_number_claimed");
		expect((await route(previous.phoneNumberId)).workspace_id).toBe(
			previous.workspaceId,
		);
	});
});
