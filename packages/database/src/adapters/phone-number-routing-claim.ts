import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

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
//      then deleted with a guard on the values just read and claimed anew.
//   3. A refused claim is a typed conflict: `phone_number_claimed` (another
//      workspace owns it) or `workspace_channel_routing_conflict` (another
//      active channel of the same workspace owns it).
//
// The DB triggers from 20260529000000 / 20260711000100 enforce the same rule
// 1 when those migrations are applied; this module does not depend on them.

export const PHONE_NUMBER_CLAIMED_ERROR = "phone_number_claimed";
export const PHONE_ROUTING_CHANNEL_CONFLICT_ERROR =
	"workspace_channel_routing_conflict";

export type PhoneRoutingConflictReason =
	| typeof PHONE_NUMBER_CLAIMED_ERROR
	| typeof PHONE_ROUTING_CHANNEL_CONFLICT_ERROR;

/** Thrown by channel writers; the app maps it to HTTP 409. */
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
	value === PHONE_ROUTING_CHANNEL_CONFLICT_ERROR;

/**
 * Proof, from the app layer, that the claiming workspace's own Meta token
 * lists `phoneNumberId` under `wabaId` (GET /{waba_id}/phone_numbers). Only
 * a proof for the exact number and WABA being saved allows a cross-workspace
 * move of a released route.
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
};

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
		.select("phone_number_id, workspace_id, channel_id, is_active")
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
	},
): Promise<PhoneRoutingClaimCheck> => {
	if (!isRoutablePhoneNumberId(input.phoneNumberId)) return { kind: "skipped" };

	const route = await readRoute(admin, input.phoneNumberId);
	if (!route) return { kind: "available" };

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

	const proof = input.verifiedOwnership;
	const proven =
		proof !== undefined &&
		proof.phoneNumberId === input.phoneNumberId &&
		Boolean(input.wabaId) &&
		proof.wabaId === input.wabaId;
	if (!released || !proven) {
		return { kind: "conflict", reason: PHONE_NUMBER_CLAIMED_ERROR };
	}

	const deleted = await routingTable(admin)
		.delete()
		.eq("phone_number_id", route.phone_number_id)
		.eq("workspace_id", route.workspace_id)
		.eq("channel_id", route.channel_id)
		.eq("is_active", route.is_active)
		.select("phone_number_id");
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
	};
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
