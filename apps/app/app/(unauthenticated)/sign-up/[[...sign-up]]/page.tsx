import { SignUp, type SignUpLabels } from "@repo/auth/components/sign-up";
import { getTranslations } from "next-intl/server";

const SignUpPage = async () => {
	const t = await getTranslations("auth.signUp");
	const labels: SignUpLabels = {
		eyebrow: t("eyebrow"),
		title: t("title"),
		description: t("description"),
		emailLabel: t("emailLabel"),
		passwordLabel: t("passwordLabel"),
		passwordDescription: t("passwordDescription"),
		signUpFailedTitle: t("signUpFailedTitle"),
		accountCreatedTitle: t("accountCreatedTitle"),
		accountCreatedDescription: t("accountCreatedDescription"),
		submitting: t("submitting"),
		submit: t("submit"),
		alreadyHaveAccount: t("alreadyHaveAccount"),
		signIn: t("signIn"),
	};

	return <SignUp labels={labels} />;
};

export default SignUpPage;
