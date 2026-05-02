import { beforeEach, describe, expect, it } from "vitest";
import { getResendFrom } from "./client";

describe("getResendFrom", () => {
	beforeEach(() => {
		delete process.env.RESEND_FROM_EMAIL;
	});

	it("defaults transactional email to the verified Switchbord sender", () => {
		expect(getResendFrom()).toBe("info@switchbord.ai");
	});

	it("honors RESEND_FROM_EMAIL when explicitly configured", () => {
		process.env.RESEND_FROM_EMAIL = "ops@switchbord.ai";

		expect(getResendFrom()).toBe("ops@switchbord.ai");
	});
});
