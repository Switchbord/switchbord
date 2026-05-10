import { SignUp, type SignUpLabels } from "@repo/auth/components/sign-up";
import { getTranslations } from "next-intl/server";

const SignUpPage = async () => {
	const t = await getTranslations("auth.signUp");
	const labels: SignUpLabels = {
		eyebrow: t("eyebrow"),
		title: t("title"),
		description: t("description"),
		emailLabel: t("emailLabel"),
		firstNameLabel: t("firstNameLabel"),
		firstNamePlaceholder: t("firstNamePlaceholder"),
		lastNameLabel: t("lastNameLabel"),
		lastNamePlaceholder: t("lastNamePlaceholder"),
		nameDescription: t("nameDescription"),
		nameRequiredError: t("nameRequiredError"),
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
