/**
 * Subpath entry for `@repo/realtime/server` (same layout as `packages/database/keys.ts`).
 * Apps that map `@repo/*` to `packages/*` (apps/api and apps/web tsconfig paths, the apps'
 * vitest `@repo` alias) resolve `@repo/realtime/server` to this file instead of `exports`.
 * Server-only: never import from browser code.
 */
export * from "./src/server/index";
