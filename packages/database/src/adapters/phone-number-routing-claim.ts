import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";
import { isSingleTenantSelfHosted } from "../deployment-mode";

// ─── phone_number_routing ownership ───
//
// `phone_number_routing.phone_number_id` is globally unique and decides which
// workspace a Meta webhook for that number is verified and stored under (see
// webhook-routing.ts). A row, active or not, is the ownership record of its
// workspace. The rules every app-side writer follows:
//
//   1. Never overwrite a row owned by another workspace. Writes are guarded
//      by `workspace_id` (UPDATE … WHERE phone_number_id AND workspace_id) or
//      are plain INSERTs that the unique key rejects, so a concurrent claim
//      can't be overwritten between the read and the write.
//   2. A number moves to another workspace only through the explicit release
//      path: its route is *released* (the owning channel was deleted,
//      deactivated, or now uses another number) AND the caller proved, with
//      the claiming workspace's own Meta token, that the number belongs to
//      the claiming channel's WABA (`verifiedOwnership`). The released row is
//      then deleted with a guard on the values just read and claimed anew. If
//      the claim fails after that, the writer puts the row back
//      (restoreReleasedPhoneRoute).
//   3. Hosted (multi-tenant) only: a claim of a number nobody routes yet
//      needs the same proof. Without it a workspace could take a number that
//      is not onboarded yet, or reclaim one it once had (reactivating a stale
//      channel after the number moved and its route was deleted).
//   4. A refused claim is typed: `phone_number_claimed` (another workspace
//      owns it), `workspace_channel_routing_conflict` (another active channel
//      of the same workspace owns it), `phone_number_ownership_unverified`
//      (rule 3: run the Meta ownership check and save again with the proof).
//
// The DB triggers from 20260529000000 / 20260711000100 enforce rule 1 when
// those migrations are applied; this module does not depend on them.

export const PHONE_NUMBER_CLAIMED_ERROR = "phone_number_claimed";
export const PHONE_ROUTING_CHANNEL_CONFLICT_ERROR =
	"workspace_channel_routing_conflict";
export const PHONE_OWNERSHIP_UNVERIFIED_ERROR =
	"phone_number_ownership_unverified";

export type PhoneRoutingConflictReason =
	| typeof PHONE_NUMBER_CLAIMED_ERROR
	| typeof PHONE_ROUTING_CHANNEL_CONFLICT_ERROR
	| typeof PHONE_OWNERSHIP_UNVERIFIED_ERROR;

/** Thrown by channel writers; the app maps conflicts to 409. */
export class PhoneRoutingConflictError extends Error {
	readonly code: PhoneRoutingConflictReason;

	constructor(reason: PhoneRoutingConflictReason) {
		super(reason);
		this.name = "PhoneRoutingConflictError";
		this.code = reason;
	}
}

export const isPhoneRoutingConflictReason = (
	value: unknown,
): value is PhoneRoutingConflictReason =>
	value === PHONE_NUMBER_CLAIMED_ERROR ||
	value === PHONE_ROUTING_CHANNEL_CONFLICT_ERROR ||
	value === PHONE_OWNERSHIP_UNVERIFIED_ERROR;

/**
 * Proof, from the app layer, that the claiming workspace's own Meta token
 * lists `phoneNumberId` under `wabaId` (GET /{waba_id}/phone_numbers). Only
 * a proof for the exact number and WABA being saved counts.
 */
export type VerifiedPhoneOwnership = {
	readonly phoneNumberId: string;
	readonly wabaId: string;
};

type RoutingRow = {
	readonly phone_number_id: string;
	readonly workspace_id: string;
	/** NOT NULL, ON DELETE CASCADE: deleting a channel deletes its routes. */
	readonly channel_id: string;
	readonly is_active: boolean;
	readonly waba_id?: string | null;
	readonly display_phone_number?: string | null;
};

/** The previous owner's row, as deleted on the release path. */
export type ReleasedPhoneRoute = RoutingRow;

type OwningChannelRow = {
	readonly id: string;
	readonly workspace_id: string | null;
	readonly phone_number_id: string | null;
	readonly is_active: boolean | null;
};

export type PhoneRoutingClaimCheck =
	| { readonly kind: "skipped" }
	| { readonly kind: "available" }
	| { readonly kind: "owned" }
	| {
			readonly kind: "moved";
			readonly fromWorkspaceId: string;
			readonly fromChannelId: string;
			readonly released: ReleasedPhoneRoute;
	  }
	| {
			readonly kind: "conflict";
			readonly reason: PhoneRoutingConflictReason;
	  };

export type PhoneRoutingWriteResult =
	| { readonly kind: "written" }
	| { readonly kind: "skipped" }
	| {
			readonly kind: "conflict";
			readonly reason: PhoneRoutingConflictReason;
	  };

type DbError = { readonly code?: string; readonly message?: string } | null;

const ROUTE_COLUMNS =
	"phone_number_id, workspace_id, channel_id, is_active, waba_id, display_phone_number";

export const isRoutablePhoneNumberId = (value: string | null | undefined) =>
	Boolean(value && /^\d+$/.test(value));

const routingTable = (admin: SupabaseClient<Database>) =>
	// biome-ignore lint/suspicious/noExplicitAny: phone_number_routing may lag generated types
	(admin as any).from("phone_number_routing");

const isUniqueViolation = (error: DbError) =>
	error?.code === "23505" ||
	/duplicate key|unique constraint/i.test(error?.message ?? "");

/**
 * Messages raised by the routing triggers (20260529000000, 20260711000100)
 * when a write would take a number from another workspace or channel. The
 * older trigger raises "active routing conflict" for both cases, so callers
 * re-read the row to tell them apart.
 */
export const isPhoneRoutingTriggerConflict = (error: DbError) =>
	/routing workspace conflict|active routing conflict|workspace reassignment forbidden/i.test(
		error?.message ?? "",
	);

const readRoute = async (
	admin: SupabaseClient<Database>,
	phoneNumberId: string,
): Promise<RoutingRow | null> => {
	const result = await routingTable(admin)
		.select(ROUTE_COLUMNS)
		.eq("phone_number_id", phoneNumberId)
		.maybeSingle();
	if (result.error) {
		throw new Error(`read phone number routing: ${result.error.message}`);
	}
	return (result.data as RoutingRow | null) ?? null;
};

const readOwningChannel = async (
	admin: SupabaseClient<Database>,
	channelId: string,
): Promise<OwningChannelRow | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const result = await (admin as any)
		.from("channels")
		.select("id, workspace_id, phone_number_id, is_active")
		.eq("id", channelId)
		.maybeSingle();
	if (result.error) {
		throw new Error(`read routing owner channel: ${result.error.message}`);
	}
	return (result.data as OwningChannelRow | null) ?? null;
};

/**
 * A route is released when the channel it points at no longer actively uses
 * the number: the channel is gone, deactivated, re-pointed to another number,
 * or (corrupt row) belongs to another workspace.
 */
const isReleased = (route: RoutingRow, channel: OwningChannelRow | null) =>
	!channel ||
	channel.is_active === false ||
	channel.workspace_id !== route.workspace_id ||
	(channel.phone_number_id ?? "").trim() !== route.phone_number_id;

/** Which conflict a refused write is, from the row as it is now. */
export const classifyPhoneRoutingConflict = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly phoneNumberId: string },
): Promise<PhoneRoutingConflictReason> => {
	const route = await readRoute(admin, input.phoneNumberId);
	return route && route.workspace_id !== input.workspaceId
		? PHONE_NUMBER_CLAIMED_ERROR
		: PHONE_ROUTING_CHANNEL_CONFLICT_ERROR;
};

/**
 * Run BEFORE the channel row takes the number (the channels → routing trigger
 * fires on that write). Read-only, except on the explicit release path, where
 * it deletes the released row of the previous owner with a guard on what it
 * read (a concurrent reactivation makes the delete match nothing → conflict).
 * A `moved` result carries that row: the caller restores it if its claim
 * fails afterwards.
 */
export const preparePhoneNumberRoutingClaim = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		/** Undefined while the channel row does not exist yet. */
		readonly channelId?: string;
		readonly phoneNumberId: string;
		readonly wabaId?: string | null;
		readonly verifiedOwnership?: VerifiedPhoneOwnership;
		/**
		 * The channel goes from inactive to active. Hosted: always needs the
		 * proof, whatever the route state. Deactivating a channel makes the
		 * channels → routing trigger insert an INACTIVE route for it when the
		 * number had none, so without this a deactivate → reactivate would turn
		 * a legacy number shared with another workspace into this one's (rule 3).
		 */
		readonly reactivating?: boolean;
	},
): Promise<PhoneRoutingClaimCheck> => {
	if (!isRoutablePhoneNumberId(input.phoneNumberId)) return { kind: "skipped" };

	const proof = input.verifiedOwnership;
	const proven =
		proof !== undefined &&
		proof.phoneNumberId === input.phoneNumberId &&
		Boolean(input.wabaId) &&
		proof.wabaId === input.wabaId;

	if (
		input.reactivating &&
		!proven &&
		!(await isSingleTenantSelfHosted(admin, input.workspaceId))
	) {
		return { kind: "conflict", reason: PHONE_OWNERSHIP_UNVERIFIED_ERROR };
	}

	const route = await readRoute(admin, input.phoneNumberId);
	if (!route) {
		// Rule 3: in hosted mode a first claim needs the Meta proof too.
		if (
			!proven &&
			!(await isSingleTenantSelfHosted(admin, input.workspaceId))
		) {
			return { kind: "conflict", reason: PHONE_OWNERSHIP_UNVERIFIED_ERROR };
		}
		return { kind: "available" };
	}

	const sameWorkspace = route.workspace_id === input.workspaceId;
	if (
		sameWorkspace &&
		input.channelId &&
		route.channel_id === input.channelId
	) {
		return { kind: "owned" };
	}

	const owningChannel = await readOwningChannel(admin, route.channel_id);
	const released = isReleased(route, owningChannel);

	if (sameWorkspace) {
		// Same tenant: a released route may be re-pointed to this channel by the
		// guarded write; an active one held by another channel may not.
		return released
			? { kind: "owned" }
			: { kind: "conflict", reason: PHONE_ROUTING_CHANNEL_CONFLICT_ERROR };
	}

	if (!released || !proven) {
		return { kind: "conflict", reason: PHONE_NUMBER_CLAIMED_ERROR };
	}

	const deleted = await routingTable(admin)
		.delete()
		.eq("phone_number_id", route.phone_number_id)
		.eq("workspace_id", route.workspace_id)
		.eq("channel_id", route.channel_id)
		.eq("is_active", route.is_active)
		.select(ROUTE_COLUMNS);
	if (deleted.error) {
		throw new Error(`release phone number routing: ${deleted.error.message}`);
	}
	if (!Array.isArray(deleted.data) || deleted.data.length === 0) {
		// The row changed since it was read: decide again from the current row.
		const current = await readRoute(admin, input.phoneNumberId);
		if (!current) return { kind: "available" };
		return {
			kind: "conflict",
			reason:
				current.workspace_id === input.workspaceId
					? PHONE_ROUTING_CHANNEL_CONFLICT_ERROR
					: PHONE_NUMBER_CLAIMED_ERROR,
		};
	}
	return {
		kind: "moved",
		fromWorkspaceId: route.workspace_id,
		fromChannelId: route.channel_id,
		released: (deleted.data[0] as RoutingRow | undefined) ?? route,
	};
};

/**
 * Put a released row back after the claim that deleted it failed, so a failed
 * move never leaves the number unrouted. An INSERT: if someone else claimed
 * the number meanwhile, theirs stays. An active row whose channel no longer
 * matches it (the routing trigger refuses that) is restored inactive.
 */
export const restoreReleasedPhoneRoute = async (
	admin: SupabaseClient<Database>,
	released: ReleasedPhoneRoute,
): Promise<"restored" | "restored_inactive" | "taken" | "failed"> => {
	const insert = (isActive: boolean) =>
		routingTable(admin)
			.insert({
				phone_number_id: released.phone_number_id,
				workspace_id: released.workspace_id,
				channel_id: released.channel_id,
				is_active: isActive,
				waba_id: released.waba_id ?? null,
				display_phone_number: released.display_phone_number ?? null,
			})
			.select("phone_number_id");
	const first = await insert(released.is_active);
	if (!first.error) return "restored";
	if (isUniqueViolation(first.error)) return "taken";
	if (released.is_active) {
		const inactive = await insert(false);
		if (!inactive.error) return "restored_inactive";
		if (isUniqueViolation(inactive.error)) return "taken";
	}
	return "failed";
};

/**
 * Point the number's route at this workspace's channel. Never an upsert: an
 * UPDATE guarded by workspace_id, else an INSERT the unique key protects. A
 * row another workspace owns (or claimed concurrently) is a typed conflict.
 */
export const writePhoneNumberRouting = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly channelId: string;
		readonly phoneNumberId: string;
		readonly isActive: boolean;
		readonly wabaId?: string | null;
		readonly displayPhoneNumber?: string | null;
	},
): Promise<PhoneRoutingWriteResult> => {
	if (!isRoutablePhoneNumberId(input.phoneNumberId)) return { kind: "skipped" };

	const patch: Record<string, unknown> = {
		channel_id: input.channelId,
		is_active: input.isActive,
		updated_at: new Date().toISOString(),
		...(input.wabaId ? { waba_id: input.wabaId } : {}),
		...(input.displayPhoneNumber
			? { display_phone_number: input.displayPhoneNumber }
			: {}),
	};

	const guardedUpdate = async (): Promise<PhoneRoutingWriteResult | null> => {
		const updated = await routingTable(admin)
			.update(patch)
			.eq("phone_number_id", input.phoneNumberId)
			.eq("workspace_id", input.workspaceId)
			.select("phone_number_id");
		if (updated.error) {
			if (isPhoneRoutingTriggerConflict(updated.error)) {
				return {
					kind: "conflict",
					reason: await classifyPhoneRoutingConflict(admin, input),
				};
			}
			throw new Error(`sync phone number routing: ${updated.error.message}`);
		}
		return Array.isArray(updated.data) && updated.data.length > 0
			? { kind: "written" }
			: null;
	};

	const firstUpdate = await guardedUpdate();
	if (firstUpdate) return firstUpdate;

	const inserted = await routingTable(admin)
		.insert({
			phone_number_id: input.phoneNumberId,
			workspace_id: input.workspaceId,
			...patch,
		})
		.select("phone_number_id");
	if (!inserted.error) return { kind: "written" };
	if (
		!isUniqueViolation(inserted.error) &&
		!isPhoneRoutingTriggerConflict(inserted.error)
	) {
		throw new Error(`sync phone number routing: ${inserted.error.message}`);
	}

	// Someone created the row between the guarded update and the insert. Only
	// a row of this workspace may be updated; any other owner wins.
	const current = await readRoute(admin, input.phoneNumberId);
	if (current?.workspace_id === input.workspaceId) {
		const retried = await guardedUpdate();
		if (retried) return retried;
	}
	return {
		kind: "conflict",
		reason:
			current?.workspace_id === input.workspaceId
				? PHONE_ROUTING_CHANNEL_CONFLICT_ERROR
				: PHONE_NUMBER_CLAIMED_ERROR,
	};
};
