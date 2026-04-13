import { describe, expect, it } from "vitest";
import { buildNoTrafficDiagnosticsChecklist } from "./no-traffic-diagnostics";

describe("buildNoTrafficDiagnosticsChecklist", () => {
	it("marks no recent ingress as warning and invalid signatures as critical", () => {
		const checklist = buildNoTrafficDiagnosticsChecklist({
			lookbackWindowHours: 24,
			latestWebhookReceivedAt: undefined,
			webhooksReceivedInLookbackWindow: 0,
			validSignaturesInLookbackWindow: 0,
			invalidSignaturesInLookbackWindow: 2,
			workspaceName: "Acme",
			workspaceSlug: "acme",
			channelResolved: true,
			channelId: "channel-1",
			channelDisplayName: "Primary",
			channelPhoneNumberId: "phone-1",
			channelWabaId: "waba-1",
			channelIsActive: true,
		});

		expect(checklist.find((item) => item.id === "recent-ingress")?.status).toBe(
			"warning",
		);
		expect(
			checklist.find((item) => item.id === "signature-health")?.status,
		).toBe("critical");
	});

	it("marks active channel and valid signatures as good", () => {
		const checklist = buildNoTrafficDiagnosticsChecklist({
			lookbackWindowHours: 24,
			latestWebhookReceivedAt: new Date().toISOString(),
			webhooksReceivedInLookbackWindow: 3,
			validSignaturesInLookbackWindow: 3,
			invalidSignaturesInLookbackWindow: 0,
			workspaceName: "Acme",
			workspaceSlug: "acme",
			channelResolved: true,
			channelId: "channel-1",
			channelDisplayName: "Primary",
			channelPhoneNumberId: "phone-1",
			channelWabaId: "waba-1",
			channelIsActive: true,
		});

		expect(checklist.find((item) => item.id === "recent-ingress")?.status).toBe(
			"good",
		);
		expect(
			checklist.find((item) => item.id === "signature-health")?.status,
		).toBe("good");
		expect(
			checklist.find((item) => item.id === "channel-resolution")?.status,
		).toBe("good");
	});
});
