/**
 * English (en) — primary locale.
 *
 * All settings microcopy strings live here.  Every key that appears in
 * microcopy.ts must be represented so the `t()` resolver can fall back to
 * English when a locale has not yet been translated.
 */

export const en = {
  // ── Shared / save status ──────────────────────────────────────────────────
  "save.saving": "Saving\u2026",
  "save.error.generic": "Something went wrong.",

  // ── Workspace profile (settings-general) ─────────────────────────────────
  "settings.general.workspace.title": "Workspace profile",
  "settings.general.workspace.description":
    "Operator-facing identity for this workspace.",
  "settings.general.workspace.name.label": "Name",
  "settings.general.workspace.slug.label": "Slug",
  "settings.general.workspace.slug.description":
    "Used by URLs and workspace identity.",
  "settings.general.workspace.locale.label": "Locale",
  "settings.general.workspace.locale.description":
    "BCP-47 locale (for example en, en-GB, it-IT).",
  "settings.general.workspace.locale.placeholder": "en",
  "settings.general.workspace.timezone.label": "Timezone",
  "settings.general.workspace.timezone.placeholder": "Europe/Rome",
  "settings.general.workspace.save.button": "Save workspace",
  "settings.general.workspace.save.success": "Workspace profile updated.",
  "settings.general.workspace.save.error.slug_taken":
    "This workspace slug is already in use. Choose a different slug.",
  "settings.general.workspace.save.error.slug_invalid":
    "Slug must use lowercase letters, numbers, and hyphens only.",

  // ── Workspace logo (settings-general) ────────────────────────────────────
  "settings.general.logo.title": "Workspace logo",
  "settings.general.logo.description":
    "Shown in the operator app and exported assets.",

  // ── Billing (settings-billing) ────────────────────────────────────────────
  "settings.billing.title": "Billing workspace",
  "settings.billing.description":
    "Store the operational billing identity and invoice metadata the team needs for rollout and procurement.",
  "settings.billing.planName.label": "Plan name",
  "settings.billing.email.label": "Billing email",
  "settings.billing.interval.label": "Billing interval",
  "settings.billing.interval.monthly": "Monthly",
  "settings.billing.interval.annual": "Annual",
  "settings.billing.invoiceReference.label": "Invoice reference",
  "settings.billing.purchaseOrder.label": "Purchase order",
  "settings.billing.taxId.label": "Tax ID",
  "settings.billing.save.button": "Save billing settings",
  "settings.billing.save.success": "Billing settings updated.",

  // ── Channel (settings-channel) ────────────────────────────────────────────
  "settings.channel.title": "Channel configuration",
  "settings.channel.description":
    "Connect your WhatsApp Business API channel.",
  "settings.channel.identity.title": "Channel identity",
  "settings.channel.displayName.label": "Display name",
  "settings.channel.displayName.description":
    "How this channel appears in the operator app.",
  "settings.channel.displayName.placeholder": "My Business WhatsApp",
  "settings.channel.phoneNumberId.label": "WhatsApp phone ID",
  "settings.channel.phoneNumberId.description":
    "The unique ID Meta assigns to this WhatsApp number. Find it in Meta Business Manager \u2192 WhatsApp Accounts \u2192 Phone Numbers.",
  "settings.channel.phoneNumberId.placeholder": "1035860172949802",
  "settings.channel.wabaId.label": "WhatsApp Business Account ID",
  "settings.channel.wabaId.placeholder": "123456789",
  "settings.channel.phoneNumberE164.label": "Phone number (E.164)",
  "settings.channel.phoneNumberE164.placeholder": "+39 02 1234 5678",
  "settings.channel.save.button": "Save channel",
  "settings.channel.save.success": "Channel settings updated.",

  // ── Auto-reply modes (settings-channel) ───────────────────────────────────
  "settings.channel.autoReply.off.label": "Off",
  "settings.channel.autoReply.off.subtitle":
    "Inbound messages do not trigger any AI reply.",
  "settings.channel.autoReply.draft.label": "Draft only",
  "settings.channel.autoReply.draft.subtitle":
    "Generate a reply and surface it as a draft in the inbox for an operator to review.",
  "settings.channel.autoReply.auto_send.label": "Auto-send",
  "settings.channel.autoReply.auto_send.subtitle":
    "Generate and immediately send replies without operator review (use with care).",

  // ── Secrets / credentials (settings-channel) ─────────────────────────────
  "settings.channel.secrets.metaAccessToken.label": "Meta Access Token",
  "settings.channel.secrets.metaAccessToken.description":
    "System User token from Meta App Dashboard. Used by the worker to dispatch outbound messages.",
  "settings.channel.secrets.metaAccessToken.placeholder": "EAAG\u2026",
  "settings.channel.secrets.metaVerifyToken.label": "Meta verify token",
  "settings.channel.secrets.metaVerifyToken.description":
    "Your custom verify token for webhook URL validation. Set this in Meta App Dashboard \u2192 Webhooks.",
  "settings.channel.secrets.metaVerifyToken.placeholder":
    "Create or paste verify token",
  "settings.channel.secrets.webhookSigningSecret.label":
    "Webhook Signing Secret",
  "settings.channel.secrets.webhookSigningSecret.description":
    "App Secret from Meta App Dashboard > Settings > Basic. Used to validate inbound webhook signatures.",
  "settings.channel.secrets.webhookSigningSecret.placeholder":
    "Paste Meta App Secret",
  "settings.channel.validation.button": "Validate credentials",
  "settings.channel.validation.saving": "Validating\u2026",
  "settings.channel.validation.success":
    "Validation complete \u2014 see credential badges for updated status.",

  // ── Secrets error messages (settings-channel) ─────────────────────────────
  "settings.channel.secrets.error.storageUnavailable":
    "Secret storage unavailable \u2014 configure SUPABASE_DB_URL and retry.",
  "settings.channel.secrets.error.unauthenticated":
    "Session expired. Sign in again.",
  "settings.channel.secrets.error.forbidden":
    "You don\u2019t have permission to manage secrets for this workspace.",

  // ── Developers (settings-developers) ─────────────────────────────────────
  "settings.developers.webhook.title": "Webhook endpoint",
  "settings.developers.webhook.description":
    "Paste this URL into your Meta app dashboard as the WhatsApp webhook callback URL.",
  "settings.developers.webhook.copy": "Copy",
  "settings.developers.webhook.copied": "Copied",
  "settings.developers.apiKeys.title": "API keys",
  "settings.developers.apiKeys.description":
    "Manage API keys for programmatic access to the Switchbord API on the API keys settings page.",

  // ── Customer data (settings-customer-data) ────────────────────────────────
  "settings.customerData.title": "Customer data policy",
  "settings.customerData.description":
    "Control how customer data is stored, exported, and deleted.",
  "settings.customerData.retentionDays.label": "Retention window (days)",
  "settings.customerData.exportCadence.label": "Export cadence",
  "settings.customerData.exportCadence.weekly": "Weekly",
  "settings.customerData.exportCadence.monthly": "Monthly",
  "settings.customerData.exportCadence.never": "Never",
  "settings.customerData.deletionEmail.label": "Deletion request email",
  "settings.customerData.piiAccess.label": "PII access",
  "settings.customerData.piiAccess.standard": "Standard",
  "settings.customerData.piiAccess.restricted": "Restricted",
  "settings.customerData.allowCsvExports.label": "Allow CSV exports",
  "settings.customerData.gdprBaseline.button": "Apply GDPR baseline",
  "settings.customerData.save.button": "Save customer data policy",
  "settings.customerData.save.success": "Customer-data policy updated.",

  // ── Admin panel / tab labels (settings-admin) ────────────────────────────
  "settings.admin.tab.general": "General",
  "settings.admin.tab.customerData": "Customer data",
  "settings.admin.tab.billing": "Billing",
  "settings.admin.tab.provider": "Provider",
  "settings.admin.tab.developer": "Developer",
  "settings.admin.tab.apiKeys": "API keys",
  "settings.admin.tab.operations": "Operations",
  "settings.admin.tab.access": "Access",
  "settings.admin.tab.rollout": "Rollout",
  "settings.admin.tab.usage": "Usage",
  "settings.admin.tab.aiProviders": "AI Providers",
  "settings.admin.workspace.save.success":
    "Workspace profile updated. Refreshing navigation\u2026",
  "settings.admin.integrations.save.success": "Integration inventory updated.",
} as const;

export type TranslationKey = keyof typeof en;
