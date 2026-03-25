import { getSettingsOverview } from "@repo/database";
import type { Route } from "next";
import { redirect } from "next/navigation";

const Page = async () => {
	const settingsOverview = await getSettingsOverview();

	redirect(
		(settingsOverview.onboarding.complete ? "/inbox" : "/setup") as Route,
	);
};

export default Page;
