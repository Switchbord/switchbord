import {
	ForgotPassword,
	type ForgotPasswordLabels,
} from "@repo/auth/components/forgot-password";
import { getTranslations } from "next-intl/server";

const ForgotPasswordPage = async () => {
	const t = await getTranslations("auth.forgotPassword");
	const labels: ForgotPasswordLabels = {
		eyebrow: t("eyebrow"),
		title: t("title"),
		description: t("description"),
		emailSentTitle: t("emailSentTitle"),
		emailSentDescription: t("emailSentDescription"),
		emailLabel: t("emailLabel"),
		errorTitle: t("errorTitle"),
		submitting: t("submitting"),
		submit: t("submit"),
		rememberPassword: t("rememberPassword"),
		signIn: t("signIn"),
	};

	return <ForgotPassword labels={labels} />;
};

export default ForgotPasswordPage;
