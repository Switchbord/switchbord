import { SignIn, type SignInLabels } from "@repo/auth/components/sign-in";
import { getTranslations } from "next-intl/server";

const SignInPage = async () => {
	const t = await getTranslations("auth.signIn");
	const labels: SignInLabels = {
		eyebrow: t("eyebrow"),
		title: t("title"),
		description: t("description"),
		emailLabel: t("emailLabel"),
		passwordLabel: t("passwordLabel"),
		forgotPassword: t("forgotPassword"),
		authenticationErrorTitle: t("authenticationErrorTitle"),
		authenticationErrorDescription: t("authenticationErrorDescription"),
		signInFailedTitle: t("signInFailedTitle"),
		submitting: t("submitting"),
		submit: t("submit"),
		needAccount: t("needAccount"),
		signUp: t("signUp"),
	};

	return <SignIn labels={labels} />;
};

export default SignInPage;
