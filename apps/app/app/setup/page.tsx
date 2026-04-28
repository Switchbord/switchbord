import type { Route } from "next";
import { redirect } from "next/navigation";

/**
 * BORD-260: /setup is deprecated.
 * Keep legacy links safe by redirecting to the role-aware getting-started route.
 */
const SetupPage = () => {
	redirect("/settings/getting-started" as Route);
};

export default SetupPage;
