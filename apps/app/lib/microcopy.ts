/**
 * microcopy.ts — settings UI string helpers.
 *
 * This file is the public surface that existing callers import from.
 * All strings are now stored in lib/i18n/locales/en.ts and resolved through
 * the `t()` function, which adds locale-awareness without breaking any
 * existing import.
 *
 * Existing usage patterns all continue to work unchanged:
 *
 *   import { MICROCOPY } from '@/lib/microcopy';
 *   // or
 *   import { t } from '@/lib/microcopy';
 *
 * To look up a string from a component:
 *
 *   MICROCOPY['settings.billing.save.button']   // always English (env default)
 *   t('settings.billing.save.button')           // locale-aware
 *   t('settings.billing.save.button', 'it')     // explicit locale
 */

// Re-export the translation function and types so callers can opt-in to
// locale-awareness by switching from MICROCOPY[key] to t(key).
export { t, resolveLocale } from "./i18n";
export type { TranslationKey, SupportedLocale } from "./i18n";

// Re-export the raw English object as MICROCOPY for full backward compatibility.
// Components that reference MICROCOPY['some.key'] continue to compile and work.
export { en as MICROCOPY } from "./i18n/locales/en";
