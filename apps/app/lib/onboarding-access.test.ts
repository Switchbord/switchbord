import type { SettingsOverview } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	hasEstablishedWorkspaceChannels,
	shouldShowGettingStartedFlow,
} from "./onboarding-access";

type Checklist = SettingsOverview["onboarding"]["checklist"];

const checklist = (completed: readonly string[]): Checklist => {
	const ids = [
		"workspace-profile",
		"channel-identity",
		"meta-access-token",
		"webhook-signing-secret",
		"meta-verify-token",
		"channel-configured",
	];

	return ids.map((id) => ({
		id,
		label: id,
		description: id,
		complete: completed.includes(id),
		actionLabel: "Review",
	}));
};

const establishedChecklist = checklist([
	"workspace-profile",
	"channel-identity",
	"meta-access-token",
	"webhook-signing-secret",
	"meta-verify-token",
	"channel-configured",
]);

describe("onboarding access", () => {
	it("detects when workspace channels are already established", () => {
		expect(hasEstablishedWorkspaceChannels(establishedChecklist)).toBe(true);
		expect(
			hasEstablishedWorkspaceChannels(
				checklist(["channel-identity", "channel-configured"]),
			),
		).toBe(false);
	});

	it("does not show getting started to invited workers in established workspaces", () => {
		expect(
			shouldShowGettingStartedFlow({
				role: "user",
				onboardingComplete: false,
				checklist: establishedChecklist,
			}),
		).toBe(false);
		expect(
			shouldShowGettingStartedFlow({
				role: "member",
				onboardingComplete: false,
				checklist: establishedChecklist,
			}),
		).toBe(false);
	});

	it("does not trap admins in setup when workspace channels are already established", () => {
		expect(
			shouldShowGettingStartedFlow({
				role: "admin",
				onboardingComplete: false,
				checklist: establishedChecklist,
			}),
		).toBe(false);
	});

	it("does not show getting started once onboarding is complete", () => {
		expect(
			shouldShowGettingStartedFlow({
				role: "owner",
				onboardingComplete: true,
				checklist: establishedChecklist,
			}),
		).toBe(false);
	});
});
