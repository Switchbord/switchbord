import { describe, expect, it } from "vitest";
import {
	redactFlowResponseForStorage,
	sanitizeFlowResponseForInbox,
} from "./flow-response-redaction";

describe("Flow response redaction", () => {
	it("removes Flow transport fields and recursively redacts sensitive fields", () => {
		const redacted = redactFlowResponseForStorage({
			party: "2 adulti e 1 bimbo",
			flow_token: "secret-flow-token",
			flowToken: "another-secret-flow-token",
			screen_id: "SCREEN_ONE",
			phone: "+390000000000",
			nested: {
				email: "customer@example.com",
				screenId: "NESTED_SCREEN",
				preferences: [{ mobile: "+390000000001" }, { note: "all inclusive" }],
			},
		});

		expect(redacted).toEqual({
			party: "2 adulti e 1 bimbo",
			phone: "[redacted]",
			nested: {
				email: "[redacted]",
				preferences: [{ mobile: "[redacted]" }, { note: "all inclusive" }],
			},
		});
		expect(JSON.stringify(redacted)).not.toContain("secret-flow-token");
		expect(JSON.stringify(redacted)).not.toContain("SCREEN_ONE");
	});

	it("returns undefined for inbox rendering when only hidden fields remain", () => {
		expect(
			sanitizeFlowResponseForInbox({
				flow_token: "secret-flow-token",
				screen: "FORM",
			}),
		).toBeUndefined();
	});
});
