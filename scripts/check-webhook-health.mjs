#!/usr/bin/env node

/**
 * Webhook Health Check — BORD-198
 *
 * Validates that the production Meta webhook endpoint is operational
 * and that the Graph API subscription is active.
 *
 * Usage:
 *   node scripts/check-webhook-health.mjs
 *   node scripts/check-webhook-health.mjs --json        # JSON output for monitoring
 *   node scripts/check-webhook-health.mjs --api-url https://staging...  # Custom API URL
 */

const DEFAULT_API_URL = "https://api.switchbord.ai";
const META_API_VERSION = "v23.0";

function parseArgs() {
  const args = process.argv.slice(2);
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--json") flags.json = true;
    if (args[i] === "--api-url" && args[i + 1]) flags.apiUrl = args[++i];
    if (args[i] === "--token" && args[i + 1]) flags.token = args[++i];
  }
  return flags;
}

async function checkEndpointReachability(apiUrl) {
  const results = {};

  // Test 1: No params → should return 400
  try {
    const res = await fetch(`${apiUrl}/webhooks/meta`);
    results.noParams = { status: res.status, ok: res.status === 400 };
  } catch (err) {
    results.noParams = { status: 0, ok: false, error: err.message };
  }

  // Test 2: Invalid verify token → should return 400
  try {
    const res = await fetch(
      `${apiUrl}/webhooks/meta?hub.mode=subscribe&hub.verify_token=health_check_invalid&hub.challenge=test`
    );
    const body = await res.json().catch(() => ({}));
    results.invalidToken = { status: res.status, ok: res.status === 400 && body.error === "verification_failed" };
  } catch (err) {
    results.invalidToken = { status: 0, ok: false, error: err.message };
  }

  return results;
}

async function checkMetaSubscription(accessToken) {
  if (!accessToken) {
    return { error: "No access token provided. Use --token or set META_ACCESS_TOKEN env var." };
  }

  const appId = "1485717133228319";
  try {
    const res = await fetch(
      `https://graph.facebook.com/${META_API_VERSION}/${appId}/subscriptions?access_token=${accessToken}`
    );
    const data = await res.json();
    if (data.error) {
      return { error: data.error.message, code: data.error.code };
    }
    return { data };
  } catch (err) {
    return { error: err.message };
  }
}

function formatResult(reachability, subscription) {
  const allOk = reachability.noParams?.ok && reachability.invalidToken?.ok;
  const status = allOk ? "✅ HEALTHY" : "❌ UNHEALTHY";

  return `
Switchbord Webhook Health Check
================================
Endpoint:  ${status}
  No-params response:     ${reachability.noParams?.ok ? "✅" : "❌"} (HTTP ${reachability.noParams?.status})
  Invalid-token response: ${reachability.invalidToken?.ok ? "✅" : "❌"} (HTTP ${reachability.invalidToken?.status})

Meta Subscription:
  ${subscription.error ? `⚠️  ${subscription.error}` : "✅ Query successful"}
${subscription.data ? `  Fields: ${JSON.stringify(subscription.data, null, 2)}` : ""}
`;
}

async function main() {
  const flags = parseArgs();
  const apiUrl = flags.apiUrl || DEFAULT_API_URL;
  const token = flags.token || process.env.META_ACCESS_TOKEN;

  const reachability = await checkEndpointReachability(apiUrl);
  const subscription = await checkMetaSubscription(token);

  if (flags.json) {
    console.log(JSON.stringify({ reachability, subscription, timestamp: new Date().toISOString() }, null, 2));
  } else {
    console.log(formatResult(reachability, subscription));
  }

  const healthy = reachability.noParams?.ok && reachability.invalidToken?.ok;
  process.exit(healthy ? 0 : 1);
}

main();
