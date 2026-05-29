/**
 * HOT4 R2b→R1a 8-wave reallocation staging script (FIXED)
 * Contact chunks reduced to 100 to avoid URL length issues
 */
import { config } from "dotenv";
import { randomUUID } from "crypto";

config({ path: "/root/switchbord/apps/api/.env.prod.real" });

const WS = "bd30c663-ab2a-4d2c-962e-8ee59d79f427";
const R2B_ID = "8bd66063-4424-4a9a-90eb-73de24837464";
const R1A_PARENT_ID = "d0c00c36-0a42-434f-8ba0-ce40a5bc9ced";
const CHANNEL_ID = "0738f226-c386-4fda-b39c-d13188310fc8";

async function chunkFetch(admin: any, campaignIds: string[]): Promise<Set<string>> {
  const contactIds = new Set<string>();
  for (let i = 0; i < campaignIds.length; i += 10) {
    const chunk = campaignIds.slice(i, i + 10);
    const { data } = await admin
      .from("campaign_recipients")
      .select("contact_id")
      .eq("workspace_id", WS)
      .in("campaign_id", chunk);
    for (const r of data || []) contactIds.add(r.contact_id);
  }
  return contactIds;
}

async function fetchContactsChunked(admin: any, ids: string[]): Promise<Record<string, any>> {
  const result: Record<string, any> = {};
  // Use chunks of 100 to stay well within URL limits
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const { data, error } = await admin
      .from("contacts")
      .select("id, name, metadata, consent_state, subscriber_status, deleted_at")
      .eq("workspace_id", WS)
      .in("id", chunk);
    if (error) throw new Error(`Contact fetch error: ${JSON.stringify(error)}`);
    for (const c of data || []) result[c.id] = c;
  }
  return result;
}

async function main() {
  const { createClient } = await import("@supabase/supabase-js");
  const admin = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SECRET_KEY!,
  );

  console.log("=== Step 1: Fetch R2b queued reserves ===");
  const allR2bRecips: any[] = [];
  for (let offset = 0; offset < 1000; offset += 500) {
    const { data, error } = await admin
      .from("campaign_recipients")
      .select("contact_id")
      .eq("campaign_id", R2B_ID)
      .eq("workspace_id", WS)
      .eq("status", "queued")
      .range(offset, offset + 499);
    if (error) throw new Error(`R2b fetch error: ${JSON.stringify(error)}`);
    allR2bRecips.push(...(data || []));
    if ((data || []).length < 500) break;
  }
  
  const preGateContactIds = allR2bRecips.map((r: any) => r.contact_id);
  console.log(`Pre-gate count: ${preGateContactIds.length}`);

  console.log("\n=== Step 2: Fetch contact eligibility (chunks of 100) ===");
  const allContacts = await fetchContactsChunked(admin, preGateContactIds);
  console.log(`Fetched ${Object.keys(allContacts).length} contact records`);
  
  let optedOut = 0;
  let deleted = 0;
  let missingFirstName = 0;
  let missingName = 0;
  let notFound = 0;
  
  const eligibleContactIds: string[] = [];
  for (const contactId of preGateContactIds) {
    const c = allContacts[contactId];
    if (!c) { notFound++; continue; }
    
    if (c.consent_state === "opted_out" || c.subscriber_status === "unsubscribed") {
      optedOut++;
      continue;
    }
    if (c.deleted_at) {
      deleted++;
      continue;
    }
    
    // Track missing first_name for reporting (fallback "cliente" applies)
    const firstName = c.metadata?.first_name || (c.name ? c.name.split(" ")[0] : null);
    if (!firstName) missingFirstName++;
    if (!c.name) missingName++;
    
    eligibleContactIds.push(contactId);
  }
  
  console.log(`Eligible after opt-out/deleted gate: ${eligibleContactIds.length}`);
  console.log(`  opted_out/unsubscribed dropped: ${optedOut}`);
  console.log(`  deleted dropped: ${deleted}`);
  console.log(`  not found: ${notFound}`);
  console.log(`  missing first_name (informational, fallback applies): ${missingFirstName}`);
  console.log(`  missing name (informational): ${missingName}`);

  console.log("\n=== Step 3: HOT dedup ===");
  // Resolve partial IDs for w1 sub-campaigns
  const priorWaveFullIds: string[] = [];
  
  // Known full IDs
  priorWaveFullIds.push("7e0b7618-0176-4be7-81d4-b68f055a57eb"); // R1a-w1
  priorWaveFullIds.push("b75ff5d3-a6fb-4480-9be5-0b853bb83a6e"); // R1a-w2
  priorWaveFullIds.push("ab2ae101-70ed-4e27-9145-292015820dbb"); // R1b-w2
  priorWaveFullIds.push("033fab16-3ec0-4b8f-99ff-c7b35db15d20"); // R2a-w2
  priorWaveFullIds.push("ce9458ba-5a68-433e-8aaf-9d6f7485c069"); // R1a-w3
  priorWaveFullIds.push("92ed8302-714e-4b10-8e3b-ad5840db5629"); // R1b-w3
  priorWaveFullIds.push("a9d63725-ebe6-4893-aa71-7af66e235266"); // R2a-w3
  
  // Resolved from prior run
  priorWaveFullIds.push("5fd5dd3b-c748-49f2-b312-17f50af42cb0"); // R1b-w1
  priorWaveFullIds.push("dc65227d-c902-44d0-9b36-c1b58dd4099f"); // R2a-w1
  priorWaveFullIds.push("31654148-c321-4584-bff8-7ef8009fb916"); // R2b-w1

  console.log(`Using ${priorWaveFullIds.length} prior wave sub-campaign IDs for dedup`);
  const priorWaveDedupSet = await chunkFetch(admin, priorWaveFullIds);
  console.log(`Prior wave unique contact_ids: ${priorWaveDedupSet.size}`);

  const dedupContactIds = eligibleContactIds.filter(id => !priorWaveDedupSet.has(id));
  const alreadyInPriorWave = eligibleContactIds.length - dedupContactIds.length;
  console.log(`After HOT dedup: ${dedupContactIds.length} (dropped ${alreadyInPriorWave} already-touched)`);

  // Floor check
  const FLOOR_TOTAL = 320;
  const FLOOR_PER_WAVE = 40;
  const NUM_WAVES = 8;
  
  if (dedupContactIds.length < FLOOR_TOTAL) {
    console.log(`\nFLOOR CHECK FAILED: ${dedupContactIds.length} < ${FLOOR_TOTAL}`);
    console.log("Will block for review if proceeding. Saving state...");
    // Save anyway for review
  } else {
    console.log(`\nFloor check PASSED: ${dedupContactIds.length} total`);
  }
  
  const perWaveCount = Math.floor(dedupContactIds.length / NUM_WAVES);
  
  // Chunked slicing
  const waves: string[][] = [];
  for (let w = 0; w < NUM_WAVES; w++) {
    const start = w * perWaveCount;
    const end = w === NUM_WAVES - 1 ? dedupContactIds.length : (w + 1) * perWaveCount;
    waves.push(dedupContactIds.slice(start, end));
  }
  
  console.log(`Wave sizes: ${waves.map((w, i) => `w${i+1}=${w.length}`).join(", ")}`);

  // Save results
  const { writeFileSync } = await import("fs");
  const resultsPath = "/root/.hermes/kanban/boards/gb-viaggi/workspaces/t_03ed355b/staging_state.json";
  writeFileSync(resultsPath, JSON.stringify({
    preGateCount: preGateContactIds.length,
    postGateEligible: dedupContactIds.length,
    perWaveCount,
    waveSizes: waves.map(w => w.length),
    waves,
    droppedReasons: { optedOut, deleted, alreadyInPriorWave, notFound },
    missingFirstName,
    missingName,
    priorWaveFullIds,
    timestamp: new Date().toISOString(),
  }, null, 2));
  console.log(`\nState saved to: ${resultsPath}`);
  
  if (dedupContactIds.length < FLOOR_TOTAL) {
    console.log(`EXIT: Floor check FAILED, need review`);
    process.exit(2);
  }
  
  if (perWaveCount < FLOOR_PER_WAVE) {
    console.log(`EXIT: Per-wave floor FAILED (${perWaveCount} < ${FLOOR_PER_WAVE})`);
    process.exit(2);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
