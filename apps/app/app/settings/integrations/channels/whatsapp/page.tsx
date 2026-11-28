import { readMetaAdsCredentialState } from "@repo/database";
import { SettingsChannelSection } from "@/components/settings-channel";
import { requireChannelConfigAccess } from "@/lib/settings-auth";

export default async function SettingsChannelPage() {
	const { workspaceId } = await requireChannelConfigAccess();
	// The Meta Ads panel starts from what is saved (masked hint, ad account,
	// last validation). A failed read leaves it empty rather than failing the
	// whole page.
	const metaAds = await readMetaAdsCredentialState(workspaceId).catch(
		() => undefined,
	);

	return <SettingsChannelSection metaAds={metaAds} />;
}
