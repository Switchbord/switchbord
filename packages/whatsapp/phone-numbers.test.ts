import { describe, expect, it, vi } from "vitest";
import {
	addWabaPhoneNumber,
	extractPhoneNumberCapLimits,
	listWabaPhoneNumbers,
	registerPhoneNumberForCloudApi,
	requestPhoneNumberVerificationCode,
	resolvePhoneNumberCapAwareness,
	verifyPhoneNumberCode,
} from "./phone-numbers";

const jsonResponse = (body: unknown, init?: ResponseInit) =>
	new Response(JSON.stringify(body), {
		status: init?.status ?? 200,
		headers: { "Content-Type": "application/json" },
	});

describe("listWabaPhoneNumbers", () => {
	it("calls GET /<WABA_ID>/phone_numbers and normalizes narrow fields", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse({
				data: [
					{
						id: "123456789012345",
						display_phone_number: "+1 555 0100",
						verified_name: "Support",
						quality_rating: "GREEN",
						code_verification_status: "VERIFIED",
						name_status: "APPROVED",
						messaging_limit_tier: "TIER_1K",
						throughput: { level: "STANDARD" },
						ignored: "not surfaced",
					},
				],
			}),
		);

		const phoneNumbers = await listWabaPhoneNumbers({
			wabaId: "987654321098765",
			accessToken: "token",
			apiVersion: "v99.0",
			fetchFn,
		});

		expect(fetchFn).toHaveBeenCalledWith(
			"https://graph.facebook.com/v99.0/987654321098765/phone_numbers?fields=id%2Cdisplay_phone_number%2Cverified_name%2Cquality_rating%2Ccode_verification_status%2Cname_status%2Cmessaging_limit_tier%2Cthroughput&limit=100",
			expect.objectContaining({
				method: "GET",
				headers: { Authorization: "Bearer token" },
			}),
		);
		expect(phoneNumbers).toEqual([
			{
				id: "123456789012345",
				display_phone_number: "+1 555 0100",
				verified_name: "Support",
				quality_rating: "GREEN",
				code_verification_status: "VERIFIED",
				name_status: "APPROVED",
				messaging_limit_tier: "TIER_1K",
				throughput: { level: "STANDARD" },
			},
		]);
	});

	it("follows Meta paging.next links", async () => {
		const fetchFn = vi
			.fn()
			.mockResolvedValueOnce(
				jsonResponse({
					data: [{ id: "111111111111111" }],
					paging: { next: "https://graph.facebook.com/v99.0/next" },
				}),
			)
			.mockResolvedValueOnce(
				jsonResponse({ data: [{ id: "222222222222222" }] }),
			);

		const phoneNumbers = await listWabaPhoneNumbers({
			wabaId: "987654321098765",
			accessToken: "token",
			apiVersion: "v99.0",
			fetchFn,
		});

		expect(fetchFn).toHaveBeenCalledTimes(2);
		expect(fetchFn.mock.calls[1]?.[0]).toBe(
			"https://graph.facebook.com/v99.0/next",
		);
		expect(phoneNumbers.map((item) => item.id)).toEqual([
			"111111111111111",
			"222222222222222",
		]);
	});
});

describe("phone-number onboarding helpers", () => {
	it("posts add/migrate payloads to /<WABA_ID>/phone_numbers", async () => {
		const fetchFn = vi.fn(async () => jsonResponse({ id: "pnid-1" }));

		await addWabaPhoneNumber({
			wabaId: "waba-1",
			accessToken: "token",
			cc: "1",
			phoneNumber: "5550100",
			verifiedName: "Support",
			migratePhoneNumber: true,
			apiVersion: "v99.0",
			fetchFn,
		});

		expect(fetchFn).toHaveBeenCalledWith(
			"https://graph.facebook.com/v99.0/waba-1/phone_numbers",
			expect.objectContaining({
				method: "POST",
				headers: {
					Authorization: "Bearer token",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					cc: "1",
					phone_number: "5550100",
					verified_name: "Support",
					migrate_phone_number: true,
				}),
			}),
		);
	});

	it("supports request-code, verify-code, and Cloud API register calls", async () => {
		const fetchFn = vi.fn(async () => jsonResponse({ success: true }));

		await requestPhoneNumberVerificationCode({
			phoneNumberId: "pnid-1",
			accessToken: "token",
			codeMethod: "SMS",
			language: "en_US",
			apiVersion: "v99.0",
			fetchFn,
		});
		await verifyPhoneNumberCode({
			phoneNumberId: "pnid-1",
			accessToken: "token",
			code: "123456",
			apiVersion: "v99.0",
			fetchFn,
		});
		await registerPhoneNumberForCloudApi({
			phoneNumberId: "pnid-1",
			accessToken: "token",
			pin: "123456",
			apiVersion: "v99.0",
			fetchFn,
		});

		expect(fetchFn.mock.calls.map((call) => call[0])).toEqual([
			"https://graph.facebook.com/v99.0/pnid-1/request_code",
			"https://graph.facebook.com/v99.0/pnid-1/verify_code",
			"https://graph.facebook.com/v99.0/pnid-1/register",
		]);
		expect(fetchFn.mock.calls[0]?.[1]?.body).toBe(
			JSON.stringify({ code_method: "SMS", language: "en_US" }),
		);
		expect(fetchFn.mock.calls[1]?.[1]?.body).toBe(
			JSON.stringify({ code: "123456" }),
		);
		expect(fetchFn.mock.calls[2]?.[1]?.body).toBe(
			JSON.stringify({ messaging_product: "whatsapp", pin: "123456" }),
		);
	});
});

describe("phone-number cap awareness", () => {
	it("extracts cap fields from nested business_capability_update payloads", () => {
		expect(
			extractPhoneNumberCapLimits({
				field: "business_capability_update",
				value: {
					capabilities: {
						max_phone_numbers_per_business: "3",
						max_phone_numbers_per_waba: 4,
					},
				},
			}),
		).toEqual({ perBusiness: 3, perWaba: 4 });
	});

	it("uses known limits as warning-only cap awareness", () => {
		expect(
			resolvePhoneNumberCapAwareness({
				currentCount: 4,
				capabilityUpdate: { max_phone_numbers_per_waba: 4 },
			}),
		).toMatchObject({
			currentCount: 4,
			knownLimit: 4,
			nearLimit: true,
			atOrAboveLimit: true,
			source: "business_capability_update",
			appliesTo: "waba",
		});
	});

	it("assumes Meta's default new-portfolio cap only when no live cap is known", () => {
		expect(resolvePhoneNumberCapAwareness({ currentCount: 2 })).toEqual({
			currentCount: 2,
			assumedDefaultLimit: 2,
			nearLimit: true,
			atOrAboveLimit: true,
			source: "assumed_default",
			appliesTo: "assumed_default",
			warning:
				"Meta often caps new business portfolios at 2 registered business phone numbers. This is an assumed warning, not a hard block for verified or upgraded accounts.",
		});
	});
});
