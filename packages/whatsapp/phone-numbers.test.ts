import { describe, expect, it, vi } from "vitest";
import {
	addWabaPhoneNumber,
	extractPhoneNumberCapLimits,
	getPhoneNumberStatus,
	getWabaReviewStatus,
	listWabaPhoneNumbers,
	MetaPhoneNumberApiError,
	registerPhoneNumberForCloudApi,
	requestPhoneNumberVerificationCode,
	resolvePhoneNumberCapAwareness,
	setPhoneNumberTwoStepPin,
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
						status: "PENDING",
						platform_type: "NOT_APPLICABLE",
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
			"https://graph.facebook.com/v99.0/987654321098765/phone_numbers?fields=id%2Cdisplay_phone_number%2Cverified_name%2Cquality_rating%2Ccode_verification_status%2Cname_status%2Cmessaging_limit_tier%2Cthroughput%2Cstatus%2Cplatform_type&limit=100",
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
				status: "PENDING",
				platform_type: "NOT_APPLICABLE",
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

	it("always sends the 6-digit pin on register and refuses to call Meta without one", async () => {
		const fetchFn = vi.fn(async () => jsonResponse({ success: true }));

		await registerPhoneNumberForCloudApi({
			phoneNumberId: "1000000000000001",
			accessToken: "token",
			pin: " 000123 ",
			apiVersion: "v99.0",
			fetchFn,
		});
		expect(fetchFn).toHaveBeenCalledWith(
			"https://graph.facebook.com/v99.0/1000000000000001/register",
			expect.objectContaining({
				method: "POST",
				headers: {
					Authorization: "Bearer token",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ messaging_product: "whatsapp", pin: "000123" }),
			}),
		);

		for (const pin of ["", "12345", "1234567", "12a456", undefined]) {
			await expect(
				registerPhoneNumberForCloudApi({
					phoneNumberId: "1000000000000001",
					accessToken: "token",
					pin: pin as string,
					apiVersion: "v99.0",
					fetchFn,
				}),
			).rejects.toThrowError("two_step_pin_invalid");
		}
		expect(fetchFn).toHaveBeenCalledTimes(1);
	});

	it("sets the two-step PIN with POST /<PHONE_NUMBER_ID> {pin}", async () => {
		const fetchFn = vi.fn(async () => jsonResponse({ success: true }));

		await expect(
			setPhoneNumberTwoStepPin({
				phoneNumberId: "1000000000000001",
				accessToken: "token",
				pin: "654321",
				apiVersion: "v99.0",
				fetchFn,
			}),
		).resolves.toEqual({ success: true });

		expect(fetchFn).toHaveBeenCalledTimes(1);
		expect(fetchFn).toHaveBeenCalledWith(
			"https://graph.facebook.com/v99.0/1000000000000001",
			expect.objectContaining({
				method: "POST",
				headers: {
					Authorization: "Bearer token",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ pin: "654321" }),
			}),
		);

		await expect(
			setPhoneNumberTwoStepPin({
				phoneNumberId: "1000000000000001",
				accessToken: "token",
				pin: "65432",
				fetchFn,
			}),
		).rejects.toThrowError("two_step_pin_invalid");
		expect(fetchFn).toHaveBeenCalledTimes(1);
	});
});

describe("getPhoneNumberStatus", () => {
	it("reads the registration fields with the token only in the Authorization header", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse({
				id: "1000000000000001",
				status: "PENDING",
				code_verification_status: "VERIFIED",
				name_status: "APPROVED",
				verified_name: "Example Support",
				display_phone_number: "+1 555-010-0000",
				platform_type: "NOT_APPLICABLE",
				is_on_biz_app: false,
				account_mode: "LIVE",
				quality_rating: "NA",
				health_status: {
					can_send_message: "AVAILABLE",
					entities: [{ entity_type: "PHONE_NUMBER" }],
				},
			}),
		);

		const status = await getPhoneNumberStatus({
			phoneNumberId: "1000000000000001",
			accessToken: "token-value",
			apiVersion: "v99.0",
			fetchFn,
		});

		expect(fetchFn).toHaveBeenCalledTimes(1);
		const [url, init] = fetchFn.mock.calls[0] as unknown as [
			string,
			RequestInit,
		];
		expect(url).toBe(
			"https://graph.facebook.com/v99.0/1000000000000001?fields=status%2Ccode_verification_status%2Cname_status%2Cnew_name_status%2Cverified_name%2Cdisplay_phone_number%2Cplatform_type%2Cis_on_biz_app%2Caccount_mode%2Cquality_rating%2Chealth_status",
		);
		expect(url).not.toContain("token-value");
		expect(init).toEqual({
			method: "GET",
			headers: { Authorization: "Bearer token-value" },
		});
		expect(status).toEqual({
			id: "1000000000000001",
			status: "PENDING",
			codeVerificationStatus: "VERIFIED",
			nameStatus: "APPROVED",
			newNameStatus: null,
			verifiedName: "Example Support",
			displayPhoneNumber: "+1 555-010-0000",
			platformType: "NOT_APPLICABLE",
			isOnBizApp: false,
			accountMode: "LIVE",
			qualityRating: "NA",
			healthCanSend: "AVAILABLE",
		});
	});

	it("normalises missing fields to null and coexistence flags to booleans", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse({
				id: "1000000000000002",
				status: "CONNECTED",
				platform_type: "CLOUD_API",
				is_on_biz_app: "true",
				health_status: "weird",
			}),
		);

		await expect(
			getPhoneNumberStatus({
				phoneNumberId: "1000000000000002",
				accessToken: "token",
				apiVersion: "v99.0",
				fetchFn,
			}),
		).resolves.toEqual({
			id: "1000000000000002",
			status: "CONNECTED",
			codeVerificationStatus: null,
			nameStatus: null,
			newNameStatus: null,
			verifiedName: null,
			displayPhoneNumber: null,
			platformType: "CLOUD_API",
			isOnBizApp: true,
			accountMode: null,
			qualityRating: null,
			healthCanSend: null,
		});
	});

	it("throws MetaPhoneNumberApiError with error_data.details exposed", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse(
				{
					error: {
						message: "Unsupported get request.",
						code: 100,
						error_subcode: 33,
						error_data: { details: "Object does not exist" },
						fbtrace_id: "trace-100",
					},
				},
				{ status: 400 },
			),
		);

		const error = await getPhoneNumberStatus({
			phoneNumberId: "1000000000000003",
			accessToken: "token",
			apiVersion: "v99.0",
			fetchFn,
		}).catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(MetaPhoneNumberApiError);
		expect(error).toMatchObject({
			httpStatus: 400,
			code: 100,
			subcode: 33,
			fbtraceId: "trace-100",
			message: "Unsupported get request.",
			details: "Object does not exist",
		});
	});
});

describe("getWabaReviewStatus", () => {
	it("reads account_review_status from GET /<WABA_ID>", async () => {
		const fetchFn = vi.fn(async () =>
			jsonResponse({
				id: "2000000000000001",
				account_review_status: "PENDING",
			}),
		);

		await expect(
			getWabaReviewStatus({
				wabaId: "2000000000000001",
				accessToken: "token",
				apiVersion: "v99.0",
				fetchFn,
			}),
		).resolves.toEqual({ accountReviewStatus: "PENDING" });
		expect(fetchFn).toHaveBeenCalledWith(
			"https://graph.facebook.com/v99.0/2000000000000001?fields=account_review_status",
			{ method: "GET", headers: { Authorization: "Bearer token" } },
		);
	});

	it("returns null when Meta omits the field", async () => {
		const fetchFn = vi.fn(async () => jsonResponse({ id: "2000000000000001" }));
		await expect(
			getWabaReviewStatus({
				wabaId: "2000000000000001",
				accessToken: "token",
				apiVersion: "v99.0",
				fetchFn,
			}),
		).resolves.toEqual({ accountReviewStatus: null });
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
