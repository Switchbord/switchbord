import { afterEach, describe, expect, it } from "vitest";
import {
	INBOX_FLOW_RESPONSE_BUBBLE_FLAG,
	isInboxFlowResponseBubbleEnabled,
} from "./inbox-flow-response-flags";

describe("isInboxFlowResponseBubbleEnabled", () => {
	const original = process.env[INBOX_FLOW_RESPONSE_BUBBLE_FLAG];

	afterEach(() => {
		if (original === undefined) {
			delete process.env[INBOX_FLOW_RESPONSE_BUBBLE_FLAG];
		} else {
			process.env[INBOX_FLOW_RESPONSE_BUBBLE_FLAG] = original;
		}
	});

	it("defaults on so operators can see temporary Flow response bubbles", () => {
		delete process.env[INBOX_FLOW_RESPONSE_BUBBLE_FLAG];
		expect(isInboxFlowResponseBubbleEnabled()).toBe(true);
	});

	it("treats false case-insensitively as the rollback kill switch", () => {
		process.env[INBOX_FLOW_RESPONSE_BUBBLE_FLAG] = " FALSE ";
		expect(isInboxFlowResponseBubbleEnabled()).toBe(false);
	});
});
