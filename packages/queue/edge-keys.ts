// Subpath entry `@repo/queue/edge-keys`: the ingress edge key set (AWS SDK).
// Lives at the package root (like `@repo/storage/media-url`) so
// `@repo/* -> packages/*` path aliases (apps/api, apps/app vitest) resolve it.
export * from "./src/edge-keys";
