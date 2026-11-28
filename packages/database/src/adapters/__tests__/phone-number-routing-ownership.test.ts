// P1: a workspace admin could save another tenant's phone_number_id in
// Settings → Channels → WhatsApp → Identity, and the unconditional
// `upsert(..., { onConflict: "phone_number_id" })` handed that number's
// inbound webhook routing to the attacker's workspace. Every writer now refuses
// a route another workspace owns (typed `phone_number_claimed`), except on the
// explicit release path. Synthetic ids only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	createWorkspaceChannel,
	deactivateWorkspaceChannel,
	updateChannelSettingsInSupabase,
	updateWorkspaceChannel,
} from "../channels";
import {
	PHONE_NUMBER_CLAIMED_ERROR,
	PHONE_ROUTING_CHANNEL_CONFLICT_ERROR,
	PhoneRoutingConflictError,
	preparePhoneNumberRoutingClaim,
	writePhoneNumberRouting,
} from "../phone-number-routing-claim";
import { createFakeSupabase } from "./support/fake-supabase";

vi.mock("../../vault-store", () => ({
	listWorkspaceSecretBindings: vi.fn(async () => []),
	readWorkspaceSecret: vi.fn(),
	readStoredWorkspaceSecret: vi.fn(),
	readDiscoverySecretWithRevision: vi.fn(),
	storeWorkspaceSecret: vi.fn(),
	updateWorkspaceSecretValidation: vi.fn(),
}));
vi.mock("../workspaces", () => ({
	resolveWorkspaceContext: vi.fn(
		async (_admin: unknown, input: { workspaceId: string }) => ({
			workspaceId: input.workspaceId,
			channelId: "",
		}),
	),
	getSettingsOverviewFromSupabase: vi.fn(async () => ({ ok: true })),
}));
vi.mock("../provider-accounts", () => ({
	ensureWhatsappProviderAccountForChannel: vi.fn(async () => ({
		id: "provider-account-1",
	})),
	resolveWabaManagementAccessToken: vi.fn(),
}));
// Hosted (multi-tenant) unless a test switches to single-tenant self-hosted.
const deployment = vi.hoisted(() => ({ singleTenant: false }));
vi.mock("../../deployment-mode", () => ({
	isSingleTenantSelfHosted: vi.fn(async () => deployment.singleTenant),
}));

const ATTACKER = "00000000-0000-4000-8000-00000000000a";
const VICTIM = "00000000-0000-4000-8000-00000000000b";
const VICTIM_PHONE = "1000000000000101";
const ATTACKER_PHONE = "1000000000000202";
const ATTACKER_WABA = "2000000000000202";
const VICTIM_WABA = "2000000000000101";

type Row = Record<string, unknown>;

const channel = (overrides: Row): Row => ({
	provider: "meta_whatsapp_cloud",
	channel_type: "production",
	display_name: "WhatsApp",
	quality_rating: null,
	throughput_tier: null,
	created_at: "2026-11-01T00:00:00.000Z",
	updated_at: "2026-11-01T00:00:00.000Z",
	is_active: true,
	...overrides,
});

const seed = (
	options: {
		readonly victimChannelActive?: boolean;
		readonly victimRoute?: false | { readonly isActive: boolean };
		readonly victimChannelPhone?: string;
	} = {},
) => {
	const victimRoute = options.victimRoute ?? { isActive: true };
	return createFakeSupabase(
		{
			workspaces: [
				{ id: ATTACKER, metadata: { activeChannelId: "ch-attacker" } },
				{ id: VICTIM, metadata: { activeChannelId: "ch-victim" } },
			],
			channels: [
				channel({
					id: "ch-attacker",
					workspace_id: ATTACKER,
					phone_number_id: ATTACKER_PHONE,
					waba_id: ATTACKER_WABA,
					phone_number_e164: "+15550100001",
				}),
				channel({
					id: "ch-victim",
					workspace_id: VICTIM,
					phone_number_id: options.victimChannelPhone ?? VICTIM_PHONE,
					waba_id: VICTIM_WABA,
					phone_number_e164: "+15550100002",
					is_active: options.victimChannelActive ?? true,
				}),
			],
			phone_number_routing: [
				{
					phone_number_id: ATTACKER_PHONE,
					workspace_id: ATTACKER,
					channel_id: "ch-attacker",
					is_active: true,
				},
				...(victimRoute
					? [
							{
								phone_number_id: VICTIM_PHONE,
								workspace_id: VICTIM,
								channel_id: "ch-victim",
								is_active: victimRoute.isActive,
							},
						]
					: []),
			],
		},
		{
			uniqueKeys: {
				phone_number_routing: [["phone_number_id"]],
				channels: [["workspace_id", "phone_number_id"]],
			},
		},
	);
};

const routeOf = (fake: ReturnType<typeof seed>, phoneNumberId: string) =>
	fake
		.rows("phone_number_routing")
		.find((row) => row.phone_number_id === phoneNumberId);
const channelOf = (fake: ReturnType<typeof seed>, id: string) =>
	fake.rows("channels").find((row) => row.id === id);
const auditActions = (fake: ReturnType<typeof seed>) =>
	fake.rows("audit_logs").map((row) => [row.workspace_id, row.action]);

const saveIdentity = (
	fake: ReturnType<typeof seed>,
	input: {
		readonly workspaceId?: string;
		readonly phoneNumberId: string;
		readonly wabaId?: string;
		readonly isActive?: boolean;
		readonly verified?: boolean;
	},
) =>
	updateChannelSettingsInSupabase(fake.admin, {
		workspaceId: input.workspaceId ?? ATTACKER,
		displayName: "Renamed",
		isActive: input.isActive ?? true,
		phoneNumberId: input.phoneNumberId,
		wabaId: input.wabaId ?? ATTACKER_WABA,
		...(input.verified
			? {
					verifiedPhoneOwnership: {
						phoneNumberId: input.phoneNumberId,
						wabaId: input.wabaId ?? ATTACKER_WABA,
					},
				}
			: {}),
	});

const expectClaimed = async (promise: Promise<unknown>) => {
	const error = await promise.then(
		() => {
			throw new Error("expected phone_number_claimed");
		},
		(rejection: unknown) => rejection,
	);
	expect(error).toBeInstanceOf(PhoneRoutingConflictError);
	expect((error as PhoneRoutingConflictError).code).toBe(
		PHONE_NUMBER_CLAIMED_ERROR,
	);
	expect((error as Error).message).toBe("phone_number_claimed");
};

beforeEach(() => {
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("Settings identity save (updateChannelSettings)", () => {
	it("refuses another workspace's phone_number_id and changes nothing", async () => {
		const fake = seed();

		await expectClaimed(saveIdentity(fake, { phoneNumberId: VICTIM_PHONE }));

		expect(routeOf(fake, VICTIM_PHONE)).toMatchObject({
			workspace_id: VICTIM,
			channel_id: "ch-victim",
			is_active: true,
		});
		// The attacker's channel never takes the number either.
		expect(channelOf(fake, "ch-attacker")).toMatchObject({
			phone_number_id: ATTACKER_PHONE,
			display_name: "WhatsApp",
		});
		expect(fake.calls).not.toContainEqual({
			table: "phone_number_routing",
			op: "upsert",
		});
	});

	it("refuses it even with a Graph ownership proof while the owner's channel is active", async () => {
		const fake = seed();

		await expectClaimed(
			saveIdentity(fake, { phoneNumberId: VICTIM_PHONE, verified: true }),
		);
		expect(routeOf(fake, VICTIM_PHONE)?.workspace_id).toBe(VICTIM);
	});

	it("refuses an inactive route of another workspace without a proof", async () => {
		const fake = seed({
			victimChannelActive: false,
			victimRoute: { isActive: false },
		});

		await expectClaimed(saveIdentity(fake, { phoneNumberId: VICTIM_PHONE }));
		expect(routeOf(fake, VICTIM_PHONE)).toMatchObject({
			workspace_id: VICTIM,
			is_active: false,
		});
	});

	it("re-saves the workspace's own number (same workspace, same channel)", async () => {
		const fake = seed();

		await expect(
			saveIdentity(fake, { phoneNumberId: ATTACKER_PHONE }),
		).resolves.toEqual({ ok: true });

		// Same ids: not a claim, the route is left as it is.
		expect(routeOf(fake, ATTACKER_PHONE)).toMatchObject({
			workspace_id: ATTACKER,
			channel_id: "ch-attacker",
			is_active: true,
		});
		expect(channelOf(fake, "ch-attacker")?.display_name).toBe("Renamed");
		expect(fake.rows("phone_number_routing")).toHaveLength(2);
	});

	it("creates the route for a number nobody owns yet", async () => {
		const fake = seed({ victimRoute: false, victimChannelPhone: "9" });
		const unclaimed = "1000000000000303";

		await saveIdentity(fake, { phoneNumberId: unclaimed, verified: true });

		expect(routeOf(fake, unclaimed)).toMatchObject({
			workspace_id: ATTACKER,
			channel_id: "ch-attacker",
			is_active: true,
		});
		// The number the channel used before is released, not left active.
		expect(routeOf(fake, ATTACKER_PHONE)).toMatchObject({
			workspace_id: ATTACKER,
			is_active: false,
		});
	});

	it("moves a released number (owner deactivated its channel) to a verified new owner", async () => {
		const fake = seed({
			victimChannelActive: false,
			victimRoute: { isActive: false },
		});

		await saveIdentity(fake, { phoneNumberId: VICTIM_PHONE, verified: true });

		expect(routeOf(fake, VICTIM_PHONE)).toMatchObject({
			workspace_id: ATTACKER,
			channel_id: "ch-attacker",
			is_active: true,
		});
		expect(channelOf(fake, "ch-attacker")?.phone_number_id).toBe(VICTIM_PHONE);
		expect(auditActions(fake)).toEqual(
			expect.arrayContaining([
				[ATTACKER, "settings.channel.phone_routing_claimed"],
				[VICTIM, "settings.channel.phone_routing_released"],
			]),
		);
	});

	it("moves a number whose owning channel now uses another number", async () => {
		const fake = seed({ victimChannelPhone: "1000000000000909" });

		await saveIdentity(fake, { phoneNumberId: VICTIM_PHONE, verified: true });

		expect(routeOf(fake, VICTIM_PHONE)?.workspace_id).toBe(ATTACKER);
	});

	it("does not move a released number on a proof for another WABA", async () => {
		const fake = seed({
			victimChannelActive: false,
			victimRoute: { isActive: false },
		});

		await expectClaimed(
			updateChannelSettingsInSupabase(fake.admin, {
				workspaceId: ATTACKER,
				displayName: "Renamed",
				isActive: true,
				phoneNumberId: VICTIM_PHONE,
				wabaId: ATTACKER_WABA,
				verifiedPhoneOwnership: {
					phoneNumberId: VICTIM_PHONE,
					wabaId: VICTIM_WABA,
				},
			}),
		);
		expect(routeOf(fake, VICTIM_PHONE)?.workspace_id).toBe(VICTIM);
	});

	it("after a move, the previous owner cannot take the number back by reactivating", async () => {
		const fake = seed({
			victimChannelActive: false,
			victimRoute: { isActive: false },
		});
		await saveIdentity(fake, { phoneNumberId: VICTIM_PHONE, verified: true });

		// Even with a proof for its own WABA, the number is now actively routed
		// to the new owner (without one, the reactivation needs the proof first).
		await expectClaimed(
			updateWorkspaceChannel(fake.admin, {
				workspaceId: VICTIM,
				channelId: "ch-victim",
				isActive: true,
				verifiedPhoneOwnership: {
					phoneNumberId: VICTIM_PHONE,
					wabaId: VICTIM_WABA,
				},
			}),
		);
		expect(routeOf(fake, VICTIM_PHONE)).toMatchObject({
			workspace_id: ATTACKER,
			is_active: true,
		});
		expect(channelOf(fake, "ch-victim")?.is_active).toBe(false);
	});

	it("deactivating a channel releases its own route without claiming anything", async () => {
		const fake = seed();

		await saveIdentity(fake, {
			phoneNumberId: ATTACKER_PHONE,
			isActive: false,
		});

		expect(routeOf(fake, ATTACKER_PHONE)).toMatchObject({
			workspace_id: ATTACKER,
			is_active: false,
		});
	});

	it("maps a refusal by the DB routing trigger to phone_number_claimed", async () => {
		const fake = seed({ victimRoute: false, victimChannelPhone: "9" });
		// The route appears after the pre-check (a concurrent claim) and the
		// channels → routing trigger refuses the channel update.
		fake.failOnce(
			"channels",
			"update",
			`routing workspace conflict for phone_number_id=${VICTIM_PHONE}`,
			() => {
				fake.rows("phone_number_routing").push({
					phone_number_id: VICTIM_PHONE,
					workspace_id: VICTIM,
					channel_id: "ch-victim",
					is_active: true,
				});
				return true;
			},
		);

		await expectClaimed(
			saveIdentity(fake, { phoneNumberId: VICTIM_PHONE, verified: true }),
		);
		expect(channelOf(fake, "ch-attacker")?.phone_number_id).toBe(
			ATTACKER_PHONE,
		);
	});

	it("undoes the channel update when another workspace wins the route after the pre-check", async () => {
		const fake = seed({ victimRoute: false, victimChannelPhone: "9" });
		let raced = false;
		const admin = {
			...fake.admin,
			from: (table: string) => {
				const query = fake.admin.from(table);
				if (table === "phone_number_routing") {
					const insert = query.insert.bind(query);
					query.insert = (values: Row) => {
						if (!raced) {
							raced = true;
							fake.rows("phone_number_routing").push({
								phone_number_id: VICTIM_PHONE,
								workspace_id: VICTIM,
								channel_id: "ch-victim",
								is_active: true,
							});
						}
						return insert(values);
					};
				}
				return query;
			},
		};

		await expectClaimed(
			updateChannelSettingsInSupabase(admin, {
				workspaceId: ATTACKER,
				displayName: "Renamed",
				isActive: true,
				phoneNumberId: VICTIM_PHONE,
				wabaId: ATTACKER_WABA,
				verifiedPhoneOwnership: {
					phoneNumberId: VICTIM_PHONE,
					wabaId: ATTACKER_WABA,
				},
			}),
		);
		expect(routeOf(fake, VICTIM_PHONE)?.workspace_id).toBe(VICTIM);
		expect(channelOf(fake, "ch-attacker")?.phone_number_id).toBe(
			ATTACKER_PHONE,
		);
	});
});

describe("Channel inventory writers", () => {
	it("createWorkspaceChannel refuses another workspace's number", async () => {
		const fake = seed();

		await expectClaimed(
			createWorkspaceChannel(fake.admin, {
				workspaceId: ATTACKER,
				displayName: "Second",
				phoneNumberId: VICTIM_PHONE,
				wabaId: ATTACKER_WABA,
				phoneNumberE164: "+15550100003",
			}),
		);
		expect(fake.rows("channels")).toHaveLength(2);
		expect(routeOf(fake, VICTIM_PHONE)?.workspace_id).toBe(VICTIM);
	});

	it("updateWorkspaceChannel refuses another workspace's number", async () => {
		const fake = seed();

		await expectClaimed(
			updateWorkspaceChannel(fake.admin, {
				workspaceId: ATTACKER,
				channelId: "ch-attacker",
				phoneNumberId: VICTIM_PHONE,
			}),
		);
		expect(channelOf(fake, "ch-attacker")?.phone_number_id).toBe(
			ATTACKER_PHONE,
		);
		expect(routeOf(fake, VICTIM_PHONE)?.workspace_id).toBe(VICTIM);
	});

	it("a deleted owner channel leaves the number free to claim", async () => {
		// ON DELETE CASCADE removed the owner's route together with its channel.
		const fake = seed({ victimRoute: false, victimChannelPhone: "9" });

		await createWorkspaceChannel(fake.admin, {
			workspaceId: ATTACKER,
			displayName: "Second",
			phoneNumberId: VICTIM_PHONE,
			wabaId: ATTACKER_WABA,
			phoneNumberE164: "+15550100003",
			verifiedPhoneOwnership: {
				phoneNumberId: VICTIM_PHONE,
				wabaId: ATTACKER_WABA,
			},
		});
		expect(routeOf(fake, VICTIM_PHONE)).toMatchObject({
			workspace_id: ATTACKER,
			is_active: true,
		});
	});

	it("deactivateWorkspaceChannel then a verified import elsewhere is the legit move", async () => {
		const fake = seed();
		await deactivateWorkspaceChannel(fake.admin, {
			workspaceId: VICTIM,
			channelId: "ch-victim",
		});
		expect(routeOf(fake, VICTIM_PHONE)).toMatchObject({
			workspace_id: VICTIM,
			is_active: false,
		});

		await createWorkspaceChannel(fake.admin, {
			workspaceId: ATTACKER,
			displayName: "Moved",
			phoneNumberId: VICTIM_PHONE,
			wabaId: ATTACKER_WABA,
			phoneNumberE164: "+15550100003",
			verifiedPhoneOwnership: {
				phoneNumberId: VICTIM_PHONE,
				wabaId: ATTACKER_WABA,
			},
		});
		const moved = fake
			.rows("channels")
			.find((row) => row.display_name === "Moved");
		expect(routeOf(fake, VICTIM_PHONE)).toMatchObject({
			workspace_id: ATTACKER,
			channel_id: moved?.id,
			is_active: true,
		});
	});
});

describe("routing claim primitives", () => {
	it("writePhoneNumberRouting never updates a row of another workspace", async () => {
		const fake = seed();

		await expect(
			writePhoneNumberRouting(fake.admin, {
				workspaceId: ATTACKER,
				channelId: "ch-attacker",
				phoneNumberId: VICTIM_PHONE,
				isActive: true,
			}),
		).resolves.toEqual({
			kind: "conflict",
			reason: PHONE_NUMBER_CLAIMED_ERROR,
		});
		expect(routeOf(fake, VICTIM_PHONE)).toMatchObject({
			workspace_id: VICTIM,
			channel_id: "ch-victim",
		});
	});

	it("reports another active channel of the same workspace as a channel conflict", async () => {
		const fake = seed();

		await expect(
			preparePhoneNumberRoutingClaim(fake.admin, {
				workspaceId: VICTIM,
				channelId: "ch-other",
				phoneNumberId: VICTIM_PHONE,
			}),
		).resolves.toEqual({
			kind: "conflict",
			reason: PHONE_ROUTING_CHANNEL_CONFLICT_ERROR,
		});
	});

	it("re-decides when the released row changed before the guarded delete", async () => {
		const fake = seed({
			victimChannelActive: false,
			victimRoute: { isActive: false },
		});
		// The owner reactivates between the read and the guarded delete.
		const admin = {
			...fake.admin,
			from: (table: string) => {
				const query = fake.admin.from(table);
				if (table === "phone_number_routing") {
					const remove = query.delete.bind(query);
					query.delete = () => {
						const route = routeOf(fake, VICTIM_PHONE);
						if (route) route.is_active = true;
						return remove();
					};
				}
				return query;
			},
		};

		await expect(
			preparePhoneNumberRoutingClaim(admin, {
				workspaceId: ATTACKER,
				channelId: "ch-attacker",
				phoneNumberId: VICTIM_PHONE,
				wabaId: ATTACKER_WABA,
				verifiedOwnership: {
					phoneNumberId: VICTIM_PHONE,
					wabaId: ATTACKER_WABA,
				},
			}),
		).resolves.toEqual({
			kind: "conflict",
			reason: PHONE_NUMBER_CLAIMED_ERROR,
		});
		expect(routeOf(fake, VICTIM_PHONE)).toMatchObject({
			workspace_id: VICTIM,
			is_active: true,
		});
	});

	it("skips non-routable placeholder ids", async () => {
		const fake = seed();
		await expect(
			preparePhoneNumberRoutingClaim(fake.admin, {
				workspaceId: ATTACKER,
				phoneNumberId: "default-phone",
			}),
		).resolves.toEqual({ kind: "skipped" });
	});
});

// F4: in hosted mode a claim of a number nobody routes needs the Meta proof
// too, so a stale channel cannot reclaim a number that left (its route gone)
// and a workspace cannot take a number that is not onboarded yet.
describe("first claims need a Meta ownership proof (hosted)", () => {
	const expectUnverified = async (promise: Promise<unknown>) => {
		const error = await promise.then(
			() => {
				throw new Error("expected phone_number_ownership_unverified");
			},
			(rejection: unknown) => rejection,
		);
		expect(error).toBeInstanceOf(PhoneRoutingConflictError);
		expect((error as Error).message).toBe("phone_number_ownership_unverified");
	};

	beforeEach(() => {
		deployment.singleTenant = false;
	});

	it("refuses an unrouted number without a proof and writes nothing", async () => {
		const fake = seed({ victimRoute: false, victimChannelPhone: "9" });

		await expectUnverified(saveIdentity(fake, { phoneNumberId: VICTIM_PHONE }));
		expect(routeOf(fake, VICTIM_PHONE)).toBeUndefined();
		expect(channelOf(fake, "ch-attacker")?.phone_number_id).toBe(
			ATTACKER_PHONE,
		);
	});

	it("refuses reactivating a stale channel whose number's route is gone", async () => {
		// The number moved on and its route was deleted with the new owner's
		// channel; the old, inactive channel still carries it.
		const fake = seed({ victimChannelActive: false, victimRoute: false });

		await expectUnverified(
			updateWorkspaceChannel(fake.admin, {
				workspaceId: VICTIM,
				channelId: "ch-victim",
				isActive: true,
			}),
		);
		expect(channelOf(fake, "ch-victim")?.is_active).toBe(false);
		expect(routeOf(fake, VICTIM_PHONE)).toBeUndefined();
	});

	it("accepts the same reactivation with a proof", async () => {
		const fake = seed({ victimChannelActive: false, victimRoute: false });

		await updateWorkspaceChannel(fake.admin, {
			workspaceId: VICTIM,
			channelId: "ch-victim",
			isActive: true,
			verifiedPhoneOwnership: {
				phoneNumberId: VICTIM_PHONE,
				wabaId: VICTIM_WABA,
			},
		});
		expect(routeOf(fake, VICTIM_PHONE)).toMatchObject({
			workspace_id: VICTIM,
			channel_id: "ch-victim",
			is_active: true,
		});
	});

	it("single-tenant self-hosted: a first claim needs no proof", async () => {
		deployment.singleTenant = true;
		const fake = seed({ victimRoute: false, victimChannelPhone: "9" });

		await saveIdentity(fake, { phoneNumberId: VICTIM_PHONE });
		expect(routeOf(fake, VICTIM_PHONE)?.workspace_id).toBe(ATTACKER);
	});
});

// F3: the release delete and the claim are separate writes. The previous
// owner's audit entry is written as soon as the delete succeeds, and a claim
// that fails afterwards puts the released row back.
describe("release path atomicity", () => {
	const releasedSeed = () =>
		seed({ victimChannelActive: false, victimRoute: { isActive: false } });

	beforeEach(() => {
		deployment.singleTenant = false;
	});

	it("restores the released route when the claimant's channel write fails", async () => {
		const fake = releasedSeed();
		fake.failOnce("channels", "update", "connection reset by peer");

		await expect(
			saveIdentity(fake, { phoneNumberId: VICTIM_PHONE, verified: true }),
		).rejects.toThrow("connection reset by peer");

		expect(routeOf(fake, VICTIM_PHONE)).toMatchObject({
			workspace_id: VICTIM,
			channel_id: "ch-victim",
			is_active: false,
		});
		expect(channelOf(fake, "ch-attacker")?.phone_number_id).toBe(
			ATTACKER_PHONE,
		);
		expect(auditActions(fake)).toEqual([
			[VICTIM, "settings.channel.phone_routing_released"],
			[VICTIM, "settings.channel.phone_routing_release_reverted"],
		]);
	});

	it("restores it when the claimant's create fails", async () => {
		const fake = releasedSeed();
		fake.failOnce("channels", "insert", "connection reset by peer");

		await expect(
			createWorkspaceChannel(fake.admin, {
				workspaceId: ATTACKER,
				displayName: "Moved",
				phoneNumberId: VICTIM_PHONE,
				wabaId: ATTACKER_WABA,
				phoneNumberE164: "+15550100003",
				verifiedPhoneOwnership: {
					phoneNumberId: VICTIM_PHONE,
					wabaId: ATTACKER_WABA,
				},
			}),
		).rejects.toThrow();

		expect(routeOf(fake, VICTIM_PHONE)?.workspace_id).toBe(VICTIM);
		expect(fake.rows("channels")).toHaveLength(2);
	});

	it("writes the previous owner's entry before the claim and the claimant's after it", async () => {
		const fake = releasedSeed();

		await saveIdentity(fake, { phoneNumberId: VICTIM_PHONE, verified: true });

		const actions = auditActions(fake).filter(([, action]) =>
			String(action).startsWith("settings.channel.phone_routing_"),
		);
		expect(actions).toEqual([
			[VICTIM, "settings.channel.phone_routing_released"],
			[ATTACKER, "settings.channel.phone_routing_claimed"],
		]);
	});
});

// Re-review item 4: a save that changes none of the identity columns is not a
// claim. On a channel whose number nobody routes (legacy rows), a rename, an
// auto-reply or MM API change must never need Meta, and must not write the
// trigger columns (the channels → routing trigger would claim the number).
describe("identity-unchanged saves are not claims (hosted)", () => {
	const IDENTITY_COLUMNS = [
		"phone_number_id",
		"waba_id",
		"phone_number_e164",
		"is_active",
	];
	const unroutedSeed = () =>
		seed({ victimRoute: false, victimChannelPhone: VICTIM_PHONE });

	/** The patches written to `channels` while `run` executes. */
	const channelPatches = async (
		fake: ReturnType<typeof seed>,
		run: (admin: unknown) => Promise<unknown>,
	) => {
		const patches: Row[] = [];
		const admin = {
			...fake.admin,
			from: (table: string) => {
				const query = fake.admin.from(table);
				if (table === "channels") {
					const update = query.update.bind(query);
					query.update = (values: Row) => {
						patches.push(values);
						return update(values);
					};
				}
				return query;
			},
		};
		await run(admin);
		return patches;
	};

	beforeEach(() => {
		deployment.singleTenant = false;
	});

	it("a rename / auto-reply / MM API save of an unrouted channel needs no proof and writes no trigger column", async () => {
		const fake = unroutedSeed();

		const patches = await channelPatches(fake, (admin) =>
			updateChannelSettingsInSupabase(admin as typeof fake.admin, {
				workspaceId: VICTIM,
				displayName: "Renamed",
				isActive: true,
				phoneNumberId: VICTIM_PHONE,
				wabaId: VICTIM_WABA,
				autoReplyMode: "off",
				marketingSendMode: "mm_api",
			}),
		);

		expect(patches).toHaveLength(1);
		for (const column of IDENTITY_COLUMNS) {
			expect(patches[0]).not.toHaveProperty(column);
		}
		expect(patches[0]).toMatchObject({
			display_name: "Renamed",
			auto_reply_mode: "off",
			marketing_send_mode: "mm_api",
		});
		expect(routeOf(fake, VICTIM_PHONE)).toBeUndefined();
	});

	it("an inventory rename of an unrouted channel needs no proof either", async () => {
		const fake = unroutedSeed();

		const patches = await channelPatches(fake, (admin) =>
			updateWorkspaceChannel(admin as typeof fake.admin, {
				workspaceId: VICTIM,
				channelId: "ch-victim",
				displayName: "Front desk",
				isActive: true,
			}),
		);

		for (const column of IDENTITY_COLUMNS) {
			expect(patches[0]).not.toHaveProperty(column);
		}
		expect(channelOf(fake, "ch-victim")?.display_name).toBe("Front desk");
		expect(routeOf(fake, VICTIM_PHONE)).toBeUndefined();
	});

	it("reactivating an unrouted channel is a claim and still needs the proof", async () => {
		const fake = seed({ victimChannelActive: false, victimRoute: false });

		await expect(
			updateChannelSettingsInSupabase(fake.admin, {
				workspaceId: VICTIM,
				displayName: "WhatsApp",
				isActive: true,
				phoneNumberId: VICTIM_PHONE,
				wabaId: VICTIM_WABA,
			}),
		).rejects.toThrow("phone_number_ownership_unverified");
		expect(channelOf(fake, "ch-victim")?.is_active).toBe(false);
	});

	it("a rename of a channel whose number another workspace routes is allowed and touches nothing else", async () => {
		// Legacy duplicate: this workspace's channel carries a number routed to
		// the other workspace. Renaming it must not need (or take) the number.
		const fake = seed();
		const legacy = channelOf(fake, "ch-attacker");
		if (legacy) legacy.phone_number_id = VICTIM_PHONE;

		await updateChannelSettingsInSupabase(fake.admin, {
			workspaceId: ATTACKER,
			displayName: "Renamed",
			isActive: true,
			phoneNumberId: VICTIM_PHONE,
			wabaId: ATTACKER_WABA,
		});
		expect(channelOf(fake, "ch-attacker")?.display_name).toBe("Renamed");
		expect(routeOf(fake, VICTIM_PHONE)).toMatchObject({
			workspace_id: VICTIM,
			channel_id: "ch-victim",
		});
	});
});

// Re-review: any inactive → active transition needs the proof in hosted mode,
// whatever the route state. Deactivating makes the channels → routing trigger
// leave an INACTIVE route owned by this channel when the number had none; a
// plain `owned` check would then let deactivate → reactivate take a legacy
// number that another workspace's active channel also carries.
describe("reactivation always needs the proof (hosted)", () => {
	const sharedLegacy = () => {
		const fake = seed({
			victimRoute: false,
			victimChannelPhone: ATTACKER_PHONE,
		});
		// No route for the shared number, then the trigger's leftover of a
		// deactivation: an inactive route owned by the attacker's channel.
		const routes = fake.rows("phone_number_routing");
		routes.splice(0, routes.length, {
			phone_number_id: ATTACKER_PHONE,
			workspace_id: ATTACKER,
			channel_id: "ch-attacker",
			is_active: false,
		});
		const own = channelOf(fake, "ch-attacker");
		if (own) own.is_active = false;
		return fake;
	};

	beforeEach(() => {
		deployment.singleTenant = false;
	});

	it("refuses deactivate → reactivate without a proof, even with its own inactive route", async () => {
		const fake = sharedLegacy();

		await expect(
			updateChannelSettingsInSupabase(fake.admin, {
				workspaceId: ATTACKER,
				displayName: "WhatsApp",
				isActive: true,
				phoneNumberId: ATTACKER_PHONE,
				wabaId: ATTACKER_WABA,
			}),
		).rejects.toThrow("phone_number_ownership_unverified");
		await expect(
			updateWorkspaceChannel(fake.admin, {
				workspaceId: ATTACKER,
				channelId: "ch-attacker",
				isActive: true,
			}),
		).rejects.toThrow("phone_number_ownership_unverified");
		expect(routeOf(fake, ATTACKER_PHONE)?.is_active).toBe(false);
		expect(channelOf(fake, "ch-attacker")?.is_active).toBe(false);
	});

	it("allows it with a proof", async () => {
		const fake = sharedLegacy();

		await updateWorkspaceChannel(fake.admin, {
			workspaceId: ATTACKER,
			channelId: "ch-attacker",
			isActive: true,
			verifiedPhoneOwnership: {
				phoneNumberId: ATTACKER_PHONE,
				wabaId: ATTACKER_WABA,
			},
		});
		expect(routeOf(fake, ATTACKER_PHONE)).toMatchObject({
			workspace_id: ATTACKER,
			is_active: true,
		});
	});

	it("deactivating and turning auto-reply off never need Meta", async () => {
		const fake = seed({
			victimRoute: false,
			victimChannelPhone: ATTACKER_PHONE,
		});
		fake.rows("phone_number_routing").splice(0);

		await updateChannelSettingsInSupabase(fake.admin, {
			workspaceId: ATTACKER,
			displayName: "WhatsApp",
			isActive: true,
			phoneNumberId: ATTACKER_PHONE,
			wabaId: ATTACKER_WABA,
			autoReplyMode: "off",
		});
		await deactivateWorkspaceChannel(fake.admin, {
			workspaceId: ATTACKER,
			channelId: "ch-attacker",
		});
		expect(channelOf(fake, "ch-attacker")?.is_active).toBe(false);
	});
});
