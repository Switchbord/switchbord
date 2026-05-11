import type { SettingsOverview, WorkspaceMemberRole } from "@repo/domain";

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

	if (hasEstablishedWorkspaceChannels(input.checklist)) {
		return false;
	}

	return true;
};
