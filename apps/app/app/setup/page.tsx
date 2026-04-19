import type { Route } from "next";
import { redirect } from "next/navigation";

/**
 * BORD-260: /setup is deprecated.
 * The canonical credential entry point is /settings/integrations/channels/whatsapp (ProviderSecretsPanel).
 */
const SetupPage = () => {
	redirect("/settings/integrations/channels/whatsapp" as Route);
};

export default SetupPage;
