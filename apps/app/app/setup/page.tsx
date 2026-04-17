import type { Route } from "next";
import { redirect } from "next/navigation";

/**
 * BORD-260: /setup is deprecated.
 * The canonical credential entry point is /settings/channel (ProviderSecretsPanel).
 */
const SetupPage = () => {
	redirect("/settings/channel" as Route);
};

export default SetupPage;
