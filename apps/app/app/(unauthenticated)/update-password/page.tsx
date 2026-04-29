import {
	UpdatePassword,
	type UpdatePasswordLabels,
} from "@repo/auth/components/update-password";
import { getTranslations } from "next-intl/server";

const UpdatePasswordPage = async () => {
	const t = await getTranslations("auth.updatePassword");
	const labels: UpdatePasswordLabels = {
		passwordsDoNotMatch: t("passwordsDoNotMatch"),
		passwordTooShort: t("passwordTooShort"),
		updatedTitle: t("updatedTitle"),
		updatedDescription: t("updatedDescription"),
		resetTitle: t("resetTitle"),
		verifyingDescription: t("verifyingDescription"),
		waitingTitle: t("waitingTitle"),
		expiredLink: t("expiredLink"),
		requestNewLink: t("requestNewLink"),
		eyebrow: t("eyebrow"),
		setNewTitle: t("setNewTitle"),
		description: t("description"),
		newPasswordLabel: t("newPasswordLabel"),
		confirmPasswordLabel: t("confirmPasswordLabel"),
		errorTitle: t("errorTitle"),
		submitting: t("submitting"),
		submit: t("submit"),
	};

	return <UpdatePassword labels={labels} />;
};

export default UpdatePasswordPage;
