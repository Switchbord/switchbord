#!/usr/bin/env node
/**
 * BORD-201: Verify Meta App public surface configuration
 *
 * Run: node planning/operations/verify-meta-app.mjs
 *
 * Checks that the Meta App settings match the required alpha configuration.
 */

const APP_ID = "1485717133228319";
const REQUIRED = {
  link: { notContain: "/games/" },
  category: { equals: "Business" },
  app_domains: { contains: "switchbord.ai" },
  privacy_policy_url: { equals: "https://switchbord.ai/legal/privacy" },
  terms_of_service_url: { equals: "https://switchbord.ai/legal/terms" },
  contact_email: { equals: "info@switchbord.ai" },
};

const TOKEN = process.env.WHATSAPP_META_ACCESS_TOKEN;
if (!TOKEN) {
  console.error("❌ WHATSAPP_META_ACCESS_TOKEN not set");
  process.exit(1);
}

async function main() {
  const fields = Object.keys(REQUIRED).join(",");
  const url = `https://graph.facebook.com/v21.0/${APP_ID}?fields=id,name,${fields}&access_token=${TOKEN}`;

  const res = await fetch(url);
  const data = await res.json();

  if (data.error) {
    console.error("❌ API Error:", data.error.message);
    process.exit(1);
  }

  console.log(`App: ${data.name} (${data.id})\n`);

  let passed = 0;
  let failed = 0;

  for (const [field, rule] of Object.entries(REQUIRED)) {
    const value = data[field];
    let ok = false;
    let expected = "";

    if (rule.notContain) {
      ok = !value || !value.includes(rule.notContain);
      expected = `should NOT contain "${rule.notContain}"`;
    } else if (rule.equals) {
      ok = value === rule.equals;
      expected = `should be "${rule.equals}"`;
    } else if (rule.contains) {
      ok = Array.isArray(value) && value.includes(rule.contains);
      expected = `should contain "${rule.contains}"`;
    }

    if (ok) {
      console.log(`✅ ${field}: ${JSON.stringify(value)}`);
      passed++;
    } else {
      console.log(`❌ ${field}: ${JSON.stringify(value)} — ${expected}`);
      failed++;
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);

  if (failed > 0) {
    console.log("\n⚠️  See planning/operations/meta-app-config-snapshot.md for required changes");
    process.exit(1);
  }

  console.log("\n🎉 All checks passed! Meta App public surface is correctly configured.");
}

main();
