/**
 * Subpath entry for `@repo/realtime/v2` (same layout as `packages/database/keys.ts`).
 * Apps that map `@repo/*` to `packages/*` (apps/api and apps/web tsconfig paths, the apps'
 * vitest `@repo` alias) resolve `@repo/realtime/v2` to this file instead of `exports`.
 * Browser-safe: the v2 entry has no Node, AWS or Supabase imports.
 */
export * from "./src/v2/index";
