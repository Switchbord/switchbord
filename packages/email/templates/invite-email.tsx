// Re-export from the canonical src/ location so the preview server in
// apps/email (which reads from ../../packages/email/templates) can still
// discover the invite template.

export * from "../src/templates/invite-email.js";
export { default } from "../src/templates/invite-email.js";
