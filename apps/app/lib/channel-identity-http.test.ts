import {
	PHONE_NUMBER_CLAIMED_ERROR,
	PHONE_OWNERSHIP_UNVERIFIED_ERROR,
	PHONE_ROUTING_CHANNEL_CONFLICT_ERROR,
	PhoneRoutingConflictError,
} from "@repo/database";
import { describe, expect, it } from "vitest";
import {
	PHONE_OWNERSHIP_UNVERIFIED_CODE,
	PHONE_ROUTING_CONFLICT_CODES,
	phoneRoutingConflictResponse,
} from "./channel-identity-http";
import { PHONE_OWNERSHIP_UNVERIFIED } from "./meta-phone-ownership";

describe("phone routing conflict → HTTP 409", () => {
	it("mirrors the database conflict codes (parity guard)", () => {
		expect([...PHONE_ROUTING_CONFLICT_CODES].sort()).toEqual(
			[PHONE_NUMBER_CLAIMED_ERROR, PHONE_ROUTING_CHANNEL_CONFLICT_ERROR].sort(),
		);
		expect(PHONE_OWNERSHIP_UNVERIFIED_CODE).toBe(
			PHONE_OWNERSHIP_UNVERIFIED_ERROR,
		);
		expect(PHONE_OWNERSHIP_UNVERIFIED).toBe(PHONE_OWNERSHIP_UNVERIFIED_ERROR);
	});

	it("maps a claim without a proof to 428", async () => {
		const response = phoneRoutingConflictResponse(
			new PhoneRoutingConflictError(PHONE_OWNERSHIP_UNVERIFIED_ERROR),
		);
		expect(response?.status).toBe(428);
	});

	it.each([
		PHONE_NUMBER_CLAIMED_ERROR,
		PHONE_ROUTING_CHANNEL_CONFLICT_ERROR,
	] as const)("maps %s to 409", async (reason) => {
		const response = phoneRoutingConflictResponse(
			new PhoneRoutingConflictError(reason),
		);
		expect(response?.status).toBe(409);
		expect(await response?.json()).toEqual({ error: reason });
	});

	it("leaves other errors to the route", () => {
		expect(phoneRoutingConflictResponse(new Error("boom"))).toBeNull();
		expect(phoneRoutingConflictResponse("phone_number_claimed")).toBeNull();
	});
});
