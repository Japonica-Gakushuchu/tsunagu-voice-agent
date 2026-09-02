import type { ConversationGoalCoverage } from "../../../../packages/conversation/src/conversation-goals.js";
import type { FamilyPrivacySettings, PrivacyCategory } from "./family-care-settings-client.js";
import { SAFE_FAMILY_CARE_SETTINGS } from "./family-care-settings-client.js";

export const PRIVACY_CATEGORIES: readonly PrivacyCategory[] = [
  "general_health",
  "daily_life",
  "personal_worries",
  "family_complaints",
  "money",
  "important_safety",
];

export type ObservationCategory =
  | "meal"
  | "sleep"
  | "activity"
  | "outing"
  | "mood"
  | "physical_condition";

export type ExplicitFamilyShareConsent = ReadonlySet<PrivacyCategory>;

const OBSERVATION_PRIVACY_CATEGORY: Readonly<Record<ObservationCategory, PrivacyCategory>> = {
  meal: "general_health",
  sleep: "general_health",
  physical_condition: "general_health",
  activity: "daily_life",
  outing: "daily_life",
  mood: "personal_worries",
};

export function resolvePrivacySettings(
  value: FamilyPrivacySettings | undefined,
): FamilyPrivacySettings {
  return value ?? SAFE_FAMILY_CARE_SETTINGS.privacy;
}

export function mayShareWithFamily(
  privacy: FamilyPrivacySettings,
  category: PrivacyCategory,
  explicitlyConfirmed: ExplicitFamilyShareConsent | undefined = undefined,
): boolean {
  const level = privacy[category];
  if (level === "ai_only") return false;
  if (level === "confirm_before_share") {
    return explicitlyConfirmed?.has(category) === true;
  }
  return true;
}

export function mayShareObservation(
  privacy: FamilyPrivacySettings,
  category: ObservationCategory,
  explicitlyConfirmed: ExplicitFamilyShareConsent | undefined = undefined,
): boolean {
  return mayShareWithFamily(
    privacy,
    OBSERVATION_PRIVACY_CATEGORY[category],
    explicitlyConfirmed,
  );
}

export function filterGoalCoverageForFamily(
  coverage: ConversationGoalCoverage,
  privacy: FamilyPrivacySettings,
  explicitlyConfirmed: ExplicitFamilyShareConsent | undefined = undefined,
): ConversationGoalCoverage {
  return {
    ...coverage,
    meal: coverage.meal && mayShareObservation(privacy, "meal", explicitlyConfirmed),
    sleep: coverage.sleep && mayShareObservation(privacy, "sleep", explicitlyConfirmed),
    activity: coverage.activity
      && mayShareObservation(privacy, "activity", explicitlyConfirmed),
    outing: coverage.outing && mayShareObservation(privacy, "outing", explicitlyConfirmed),
    mood: coverage.mood && mayShareObservation(privacy, "mood", explicitlyConfirmed),
    health_self_report: coverage.health_self_report
      && mayShareObservation(privacy, "physical_condition", explicitlyConfirmed),
  };
}
