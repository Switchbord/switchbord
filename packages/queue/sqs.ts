// Subpath entry `@repo/queue/sqs`: the SQS transport (AWS SDK). Lives at the
// package root (like `@repo/storage/media-url`) so `@repo/* -> packages/*`
// path aliases (apps/api, apps/app vitest) resolve it too.
export * from "./src/sqs";
