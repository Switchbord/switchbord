/**
 * Italian (it) — stub locale.
 *
 * All values are intentionally empty strings — this is the i18n scaffolding
 * step only.  A translator will fill in real strings in a follow-up ticket.
 *
 * The `t()` function falls back to the English value whenever a key is empty
 * or missing, so the app stays fully functional while this file is incomplete.
 */

import type { TranslationKey } from "./en";

export const it: Record<TranslationKey, string> = {
  // ── Shared / save status ──────────────────────────────────────────────────
  "save.saving": "",
  "save.error.generic": "",

  // ── Workspace profile (settings-general) ─────────────────────────────────
  "settings.general.workspace.title": "",
  "settings.general.workspace.description": "",
  "settings.general.workspace.name.label": "",
  "settings.general.workspace.slug.label": "",
  "settings.general.workspace.slug.description": "",
  "settings.general.workspace.locale.label": "",
  "settings.general.workspace.locale.description": "",
  "settings.general.workspace.locale.placeholder": "",
  "settings.general.workspace.timezone.label": "",
  "settings.general.workspace.timezone.placeholder": "",
  "settings.general.workspace.save.button": "",
  "settings.general.workspace.save.success": "",
  "settings.general.workspace.save.error.slug_taken": "",
  "settings.general.workspace.save.error.slug_invalid": "",

  // ── Workspace logo (settings-general) ────────────────────────────────────
  "settings.general.logo.title": "",
  "settings.general.logo.description": "",

  // ── Billing (settings-billing) ────────────────────────────────────────────
  "settings.billing.title": "",
  "settings.billing.description": "",
  "settings.billing.planName.label": "",
  "settings.billing.email.label": "",
  "settings.billing.interval.label": "",
  "settings.billing.interval.monthly": "",
  "settings.billing.interval.annual": "",
  "settings.billing.invoiceReference.label": "",
  "settings.billing.purchaseOrder.label": "",
  "settings.billing.taxId.label": "",
  "settings.billing.save.button": "",
  "settings.billing.save.success": "",

  // ── Channel (settings-channel) ────────────────────────────────────────────
  "settings.channel.title": "",
  "settings.channel.description": "",
  "settings.channel.identity.title": "",
  "settings.channel.displayName.label": "",
  "settings.channel.displayName.description": "",
  "settings.channel.displayName.placeholder": "",
  "settings.channel.phoneNumberId.label": "",
  "settings.channel.phoneNumberId.description": "",
  "settings.channel.phoneNumberId.placeholder": "",
  "settings.channel.wabaId.label": "",
  "settings.channel.wabaId.placeholder": "",
  "settings.channel.phoneNumberE164.label": "",
  "settings.channel.phoneNumberE164.placeholder": "",
  "settings.channel.save.button": "",
  "settings.channel.save.success": "",

  // ── Auto-reply modes (settings-channel) ───────────────────────────────────
  "settings.channel.autoReply.off.label": "",
  "settings.channel.autoReply.off.subtitle": "",
  "settings.channel.autoReply.draft.label": "",
  "settings.channel.autoReply.draft.subtitle": "",
  "settings.channel.autoReply.auto_send.label": "",
  "settings.channel.autoReply.auto_send.subtitle": "",

  // ── Secrets / credentials (settings-channel) ─────────────────────────────
  "settings.channel.secrets.metaAccessToken.label": "",
  "settings.channel.secrets.metaAccessToken.description": "",
  "settings.channel.secrets.metaAccessToken.placeholder": "",
  "settings.channel.secrets.metaVerifyToken.label": "",
  "settings.channel.secrets.metaVerifyToken.description": "",
  "settings.channel.secrets.metaVerifyToken.placeholder": "",
  "settings.channel.secrets.webhookSigningSecret.label": "",
  "settings.channel.secrets.webhookSigningSecret.description": "",
  "settings.channel.secrets.webhookSigningSecret.placeholder": "",
  "settings.channel.validation.button": "",
  "settings.channel.validation.saving": "",
  "settings.channel.validation.success": "",

  // ── Secrets error messages (settings-channel) ─────────────────────────────
  "settings.channel.secrets.error.storageUnavailable": "",
  "settings.channel.secrets.error.unauthenticated": "",
  "settings.channel.secrets.error.forbidden": "",

  // ── Developers (settings-developers) ─────────────────────────────────────
  "settings.developers.webhook.title": "",
  "settings.developers.webhook.description": "",
  "settings.developers.webhook.copy": "",
  "settings.developers.webhook.copied": "",
  "settings.developers.apiKeys.title": "",
  "settings.developers.apiKeys.description": "",

  // ── Customer data (settings-customer-data) ────────────────────────────────
  "settings.customerData.title": "",
  "settings.customerData.description": "",
  "settings.customerData.retentionDays.label": "",
  "settings.customerData.exportCadence.label": "",
  "settings.customerData.exportCadence.weekly": "",
  "settings.customerData.exportCadence.monthly": "",
  "settings.customerData.exportCadence.never": "",
  "settings.customerData.deletionEmail.label": "",
  "settings.customerData.piiAccess.label": "",
  "settings.customerData.piiAccess.standard": "",
  "settings.customerData.piiAccess.restricted": "",
  "settings.customerData.allowCsvExports.label": "",
  "settings.customerData.gdprBaseline.button": "",
  "settings.customerData.save.button": "",
  "settings.customerData.save.success": "",

  // ── Admin panel / tab labels (settings-admin) ────────────────────────────
  "settings.admin.tab.general": "",
  "settings.admin.tab.customerData": "",
  "settings.admin.tab.billing": "",
  "settings.admin.tab.provider": "",
  "settings.admin.tab.developer": "",
  "settings.admin.tab.apiKeys": "",
  "settings.admin.tab.operations": "",
  "settings.admin.tab.access": "",
  "settings.admin.tab.rollout": "",
  "settings.admin.tab.usage": "",
  "settings.admin.tab.aiProviders": "",
  "settings.admin.workspace.save.success": "",
  "settings.admin.integrations.save.success": "",
};
