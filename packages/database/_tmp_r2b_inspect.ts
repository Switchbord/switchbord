import { config } from "dotenv";
config({ path: "/root/switchbord/apps/api/.env.prod.real" });

async function main() {
  const { createClient } = await import("@supabase/supabase-js");
  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SECRET_KEY!,
  );

  const WS = "bd30c663-ab2a-4d2c-962e-8ee59d79f427";
  const R2B_ID = "8bd66063-4424-4a9a-90eb-73de24837464";

  // Get a few R2b recipient contact_ids
  const { data: r2bRecips } = await admin
    .from("campaign_recipients")
    .select("contact_id")
    .eq("campaign_id", R2B_ID)
    .eq("workspace_id", WS)
    .eq("status", "queued")
    .limit(5);
  
  const sampleIds = (r2bRecips || []).map((r: any) => r.contact_id);
  console.log("Sample R2b contact_ids:", sampleIds);

  // Try to find them WITHOUT workspace filter
  const { data: c1, error: e1 } = await admin
    .from("contacts")
    .select("id, name, workspace_id, consent_state")
    .in("id", sampleIds);
  
  console.log("Contacts without WS filter:", JSON.stringify(c1, null, 2));
  if (e1) console.error("Error:", e1);

  // Try with workspace filter
  const { data: c2, error: e2 } = await admin
    .from("contacts")
    .select("id, name, workspace_id, consent_state")
    .eq("workspace_id", WS)
    .in("id", sampleIds);
  
  console.log("Contacts WITH WS filter:", JSON.stringify(c2, null, 2));
  if (e2) console.error("Error:", e2);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
