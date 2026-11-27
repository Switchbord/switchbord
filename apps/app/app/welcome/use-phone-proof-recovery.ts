import { useTranslations } from "next-intl";

export function usePhoneProofRecovery() {
	const errors = useTranslations("welcome.errors");
	const settings = useTranslations("settings");
	return errors("phoneAppProof", {
		settingsPath: [
			settings("layout.title"),
			settings("nav.groups.channels"),
			settings("nav.items.whatsapp"),
			settings("channel.providerCredentials.title"),
		].join(" → "),
		signerLabel: settings("channel.secrets.webhookSigningSecret.label"),
		action: settings("channel.pairing.action"),
	});
}
