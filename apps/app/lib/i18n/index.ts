/**
 * i18n — lightweight, zero-dependency translation system for apps/app.
 *
 * Design goals:
 *  - Pure TypeScript, no external packages.
 *  - Fully type-safe: `t()` only accepts keys that exist in the English locale.
 *  - Falls back to English when an Italian (or any other) translation is empty
 *    or missing so the app is never broken by an incomplete locale file.
 *  - Locale is resolved from the NEXT_PUBLIC_LOCALE env var (defaults to 'en').
 *    Components that need locale-awareness can pass it explicitly via the
 *    optional second argument.
 *
 * Usage:
 *   import { t } from '@/lib/i18n';
 *
 *   // Resolves using the env-configured locale (NEXT_PUBLIC_LOCALE):
 *   const label = t('settings.billing.save.button');
 *
 *   // Override locale per-call (e.g. when you have it from a workspace record):
 *   const label = t('settings.billing.save.button', 'it');
 */

import { en, type TranslationKey } from "./locales/en";
import { it } from "./locales/it";

// ── Supported locale IDs ──────────────────────────────────────────────────────

export type SupportedLocale = "en" | "it";

const SUPPORTED_LOCALES: ReadonlySet<string> = new Set<SupportedLocale>([
  "en",
  "it",
]);

// ── Locale catalogue ──────────────────────────────────────────────────────────

const catalogue: Record<SupportedLocale, Record<string, string>> = {
  en,
  it,
};

// ── Locale resolution ─────────────────────────────────────────────────────────

/**
 * Normalises an arbitrary locale string to a SupportedLocale.
 * BCP-47 tags like "en-GB" or "it-IT" are collapsed to their primary subtag.
 * Unknown locales fall back to 'en'.
 */
export function resolveLocale(raw: string | undefined | null): SupportedLocale {
  if (!raw) return "en";

  // Exact match first (e.g. "en" or "it")
  if (SUPPORTED_LOCALES.has(raw)) return raw as SupportedLocale;

  // Try primary subtag (e.g. "en" from "en-GB")
  const primary = raw.split(/[-_]/)[0]?.toLowerCase();
  if (primary && SUPPORTED_LOCALES.has(primary))
    return primary as SupportedLocale;

  return "en";
}

/**
 * Returns the configured locale from NEXT_PUBLIC_LOCALE, falling back to 'en'.
 * This is evaluated lazily so it works in both server and client contexts.
 */
function getEnvLocale(): SupportedLocale {
  // typeof check keeps this safe in non-Next.js test environments.
  const raw =
    typeof process !== "undefined"
      ? process.env.NEXT_PUBLIC_LOCALE
      : undefined;
  return resolveLocale(raw);
}

// ── Translation function ──────────────────────────────────────────────────────

/**
 * Resolves a translation key to its localised string.
 *
 * @param key    - A key from the English locale (type-checked).
 * @param locale - Optional BCP-47 locale override.  When omitted, the value of
 *                 NEXT_PUBLIC_LOCALE (or 'en') is used.
 * @returns The translated string, or the English fallback if the target locale
 *          has not yet provided a non-empty value for the key.
 */
export function t(key: TranslationKey, locale?: string): string {
  const resolved = resolveLocale(locale ?? getEnvLocale());
  const dict = catalogue[resolved];
  const value = dict?.[key];

  // Fall back to English when the translation is empty or missing.
  return value || en[key];
}

// Re-export the key type so callers don't need a second import.
export type { TranslationKey };
