/**
 * Static client-side feature flag map.
 *
 * Most flags default ON because they have already been rolled out everywhere.
 * The `inbox.gbAgentHandoffPreview` and `inbox.gbAgentDraftReviewCard` flags
 * default OFF and are read from NEXT_PUBLIC env vars so they can be flipped
 * per-deployment without code changes. Setting the env var to "1" or "true"
 * enables it; any other value (including missing) keeps it OFF.
 *
 * Keys are namespaced with `.` (e.g. `inbox.gbAgentHandoffPreview`) and the
 * `useFeatureFlag` helper below resolves them against this map.
 */

type FeatureFlagMap = {
  inboxDrafting: boolean;
  templateComposer: boolean;
  contactDrawer: boolean;
  realtimePresence: boolean;
  "inbox.gbAgentHandoffPreview": boolean;
  "inbox.gbAgentDraftReviewCard": boolean;
};

const readPublicFlag = (envName: string): boolean => {
  if (typeof process === "undefined") return false;
  const raw = process.env?.[envName];
  if (typeof raw !== "string") return false;
  return raw === "1" || raw.toLowerCase() === "true";
};

const buildFlagMap = (): FeatureFlagMap => ({
  inboxDrafting: true,
  templateComposer: true,
  contactDrawer: true,
  realtimePresence: true,
  // Default OFF. Variant B in the gb-agent handoff preview slice is only
  // rendered when this is enabled.
  "inbox.gbAgentHandoffPreview": readPublicFlag(
    "NEXT_PUBLIC_FLAG_INBOX_GB_AGENT_HANDOFF_PREVIEW",
  ),
  // Default OFF. When disabled, server-side GB-Agent drafts are inserted into
  // the composer only; the green review card / popup is hidden.
  "inbox.gbAgentDraftReviewCard": readPublicFlag(
    "NEXT_PUBLIC_FLAG_INBOX_GB_AGENT_DRAFT_REVIEW_CARD",
  ),
});

export const useFeatureFlags = (): FeatureFlagMap => buildFlagMap();

export const useFeatureFlag = <K extends keyof FeatureFlagMap>(key: K): FeatureFlagMap[K] =>
  buildFlagMap()[key];

export type { FeatureFlagMap };

