import type { SettingsOverview, WorkspaceMemberRole } from "@repo/domain";
import { isContactCenterRole } from "@/lib/workspace-role-access";

type OnboardingChecklist = SettingsOverview["onboarding"]["checklist"];

export const hasEstablishedWorkspaceChannels = (
	checklist: OnboardingChecklist,
): boolean => {
	const completedIds = new Set(
		checklist.filter((item) => item.complete).map((item) => item.id),
	);

	return (
		completedIds.has("channel-identity") &&
		completedIds.has("channel-configured") &&
		completedIds.has("meta-access-token") &&
		completedIds.has("webhook-signing-secret") &&
		completedIds.has("meta-verify-token")
	);
};

export const shouldShowGettingStartedFlow = (input: {
	readonly role: WorkspaceMemberRole | null | undefined;
	readonly onboardingComplete: boolean;
	readonly checklist: OnboardingChecklist;
}): boolean => {
	if (input.onboardingComplete) {
		return false;
	}

	if (isContactCenterRole(input.role)) {
		return !hasEstablishedWorkspaceChannels(input.checklist);
	}

	return true;
};
