import { createAdminClient } from "./packages/database/src/admin-client.ts";
import { executeCampaignResponseRouteInSupabase } from "./packages/database/src/adapters/campaigns.ts";

const WORKSPACE_ID = "bd30c663-ab2a-4d2c-962e-8ee59d79f427";
const CAMPAIGNS = [
  "3dab58bf-7890-4dab-8a6a-b62fa9a6fb91",
  "289c3fda-e4df-42d9-9e19-4f0a54f8d961",
];

async function main() {
  const admin = createAdminClient() as any;
  const { data, error } = await admin
    .from("messages")
    .select("id, provider_message_id, contact_id, conversation_id, channel_id, payload, created_at")
    .eq("workspace_id", WORKSPACE_ID)
    .eq("direction", "inbound")
    .gte("created_at", "2026-06-02T10:00:00Z")
    .order("created_at", { ascending: true })
    .limit(1000);
  if (error) throw error;
  const rows = (data ?? []).filter((row: any) =>
    row.payload?.buttonTitle === "Sì, mandami l'offerta" ||
    row.payload?.buttonId === "Sì, mandami l'offerta"
  );
  const results: any[] = [];
  for (const row of rows) {
    const contextId = row.payload?.context?.id;
    if (!contextId) {
      results.push({ id: row.id, skipped: "no_context" });
      continue;
    }
    const origin = await admin
      .from("messages")
      .select("id, payload")
      .eq("workspace_id", WORKSPACE_ID)
      .eq("provider_message_id", contextId)
      .maybeSingle();
    if (origin.error) throw origin.error;
    const campaignId = origin.data?.payload?.campaignId;
    const campaignRecipientId = origin.data?.payload?.campaignRecipientId;
    if (!campaignId || !CAMPAIGNS.includes(campaignId)) {
      results.push({ id: row.id, skipped: "not_eurogarden", campaignId });
      continue;
    }
    const res = await executeCampaignResponseRouteInSupabase(admin, WORKSPACE_ID, {
      contactId: row.contact_id,
      channelId: row.channel_id,
      conversationId: row.conversation_id,
      buttonId: row.payload?.buttonId ?? "Sì, mandami l'offerta",
      buttonTitle: row.payload?.buttonTitle ?? "Sì, mandami l'offerta",
      inboundMessageId: row.id,
      providerMessageId: row.provider_message_id,
      originProviderMessageId: contextId,
      campaignId,
      campaignRecipientId,
    });
    results.push({ id: row.id, contactId: row.contact_id, campaignId, campaignRecipientId, result: res });
  }
  const summary = results.reduce((acc: Record<string, number>, r) => {
    const key = r.result?.handled ? "handled" : r.result?.reason ?? r.skipped ?? "unknown";
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
  console.log(JSON.stringify({ totalInboundPositive: rows.length, summary, results }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
