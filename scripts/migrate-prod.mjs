#!/usr/bin/env node
/**
 * BORD-210: Production migration push script
 *
 * Safely applies pending Supabase migrations to the production database.
 *
 * Usage:
 *   node scripts/migrate-prod.mjs            # Dry run (default)
 *   node scripts/migrate-prod.mjs --apply   # Actually push migrations
 *
 * This script does NOT source .env.local or .env.prod.local, which can
 * cause shell parse errors due to special characters (e.g. pipe `|`) in
 * variable values. Instead, it reads the DB URL from .env.migration or
 * the SUPABASE_DB_URL environment variable for the preflight check only.
 * The actual migration push uses `supabase db push --linked` which
 * authenticates via the Supabase CLI project link.
 */

import { execSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "..");
const MIGRATIONS_DIR = resolve(ROOT, "supabase/migrations");
const ENV_MIGRATION = resolve(ROOT, ".env.migration");
const ENV_PROD_LOCAL = resolve(ROOT, "apps/api/.env.prod.local");

const APPLY_FLAG = "--apply";
const isApply = process.argv.includes(APPLY_FLAG);

// ─── Helpers ────────────────────────────────────────────────────────────────

function log(tag, msg) {
  const prefix = { PREFLIGHT: "🔍", DRYRUN: "🧪", APPLY: "🚀", OK: "✅", WARN: "⚠️", ERR: "❌" }[tag] || "•";
  console.log(`${prefix} [${tag}] ${msg}`);
}

function run(cmd, opts = {}) {
  return execSync(cmd, {
    cwd: ROOT,
    encoding: "utf-8",
    stdio: ["pipe", "pipe", "pipe"],
    ...opts,
  }).trim();
}

/**
 * Parse a .env file (simple key=value parser, handles quoted values).
 * Does NOT evaluate or source the file — avoids shell injection.
 */
function parseEnvFile(filePath) {
  const vars = {};
  try {
    const content = readFileSync(filePath, "utf-8");
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      // Strip surrounding quotes
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      vars[key] = val;
    }
  } catch {
    // File may not exist, that's fine
  }
  return vars;
}

/**
 * Get SUPABASE_DB_URL from env or .env files (for preflight check only).
 * Priority: process.env > .env.migration > .env.prod.local
 */
function getDbUrl() {
  if (process.env.SUPABASE_DB_URL) return process.env.SUPABASE_DB_URL;
  const migrationEnv = parseEnvFile(ENV_MIGRATION);
  if (migrationEnv.SUPABASE_DB_URL) return migrationEnv.SUPABASE_DB_URL;
  const prodEnv = parseEnvFile(ENV_PROD_LOCAL);
  if (prodEnv.SUPABASE_DB_URL) return prodEnv.SUPABASE_DB_URL;
  return null;
}

// ─── Preflight: compare local vs applied migrations ─────────────────────────

function getLocalMigrations() {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  return files.map((f) => {
    // Extract version (numeric timestamp before first underscore)
    const match = f.match(/^(\d+)_/);
    return { file: f, version: match ? match[1] : null };
  }).filter((m) => m.version !== null);
}

function getAppliedMigrations(dbUrl) {
  // Use sslmode=require and strip sslmode=no-verify
  let url = dbUrl.replace(/sslmode=no-verify/, "sslmode=require");
  if (!url.includes("sslmode=")) {
    url += (url.includes("?") ? "&" : "?") + "sslmode=require";
  }

  const result = run(
    `psql "${url}" -t -A -c "SELECT version FROM supabase_migrations.schema_migrations ORDER BY version;"`,
    { timeout: 15000 }
  );
  return result.split("\n").map((v) => v.trim()).filter(Boolean);
}

function preflightCheck() {
  log("PREFLIGHT", "Comparing local migration files vs production database...");

  const local = getLocalMigrations();
  const dbUrl = getDbUrl();

  if (!dbUrl) {
    log("WARN", "Cannot read SUPABASE_DB_URL — skipping remote preflight check.");
    log("WARN", "Will rely on `supabase db push --dry-run` for gap detection.");
    return { local, applied: [], pending: null, dbUrlMissing: true };
  }

  const applied = getAppliedMigrations(dbUrl);
  const appliedSet = new Set(applied);

  const pending = local.filter((m) => !appliedSet.has(m.version));
  const extra = applied.filter((v) => !local.some((m) => m.version === v));

  log("OK", `Local migrations: ${local.length}`);
  log("OK", `Applied in prod:  ${applied.length}`);
  log("OK", `Pending:          ${pending.length}`);

  if (pending.length > 0) {
    for (const m of pending) {
      log("PREFLIGHT", `  ⏳ ${m.file}`);
    }
  }

  if (extra.length > 0) {
    log("WARN", `Applied but not local: ${extra.join(", ")}`);
  }

  return { local, applied, pending, dbUrlMissing: false };
}

// ─── Main ────────────────────────────────────────────────────────────────────

function main() {
  console.log("═".repeat(60));
  console.log(`  Supabase Production Migration Push`);
  console.log(`  Mode: ${isApply ? "APPLY (live)" : "DRY RUN (safe)"}`);
  console.log("═".repeat(60));
  console.log();

  // Step 1: Preflight check
  const result = preflightCheck();
  console.log();

  // Step 2: Build the supabase db push command
  const cmd = [
    "supabase",
    "db",
    "push",
    "--linked",
    "--include-all",  // Include migrations inserted before last applied
    ...(isApply ? [] : ["--dry-run"]),
  ].join(" ");

  log(isApply ? "APPLY" : "DRYRUN", `Running: ${cmd}`);
  console.log();

  try {
    // Run with a clean env to avoid .env.local pipe-character issues
    // We explicitly do NOT source .env.local or .env.prod.local
    const cleanEnv = {
      ...process.env,
      // Ensure the Supabase CLI can find its config
      HOME: process.env.HOME,
      PATH: process.env.PATH,
      // Remove any potentially problematic env vars
      SUPABASE_DB_URL: undefined,
    };

    const output = execSync(cmd, {
      cwd: ROOT,
      encoding: "utf-8",
      stdio: "inherit",
      env: cleanEnv,
      timeout: 60000,
    });

    console.log();
    log("OK", isApply ? "Migrations pushed successfully!" : "Dry run complete — no changes made.");
  } catch (err) {
    console.error();
    log("ERR", `Migration push failed: ${err.message}`);
    process.exit(1);
  }

  // Step 3: Verify (only on apply)
  if (isApply && !result.dbUrlMissing) {
    console.log();
    log("PREFLIGHT", "Verifying migrations were applied...");
    const applied = getAppliedMigrations(getDbUrl());
    const local = getLocalMigrations();
    const appliedSet = new Set(applied);
    const stillPending = local.filter((m) => !appliedSet.has(m.version));

    if (stillPending.length === 0) {
      log("OK", `All ${local.length} migrations are now applied to production!`);
    } else {
      log("ERR", `${stillPending.length} migrations still pending:`);
      for (const m of stillPending) {
        log("ERR", `  ❌ ${m.file}`);
      }
      process.exit(1);
    }
  }

  console.log();
  console.log("═".repeat(60));
  console.log("  Done!");
  console.log("═".repeat(60));
}

main();
