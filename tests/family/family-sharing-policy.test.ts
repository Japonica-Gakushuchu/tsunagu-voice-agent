import { describe, expect, it } from "vitest";

import {
  mayShareObservation,
  mayShareWithFamily,
  PRIVACY_CATEGORIES,
  resolvePrivacySettings,
} from "../../apps/voice-gateway/src/family/family-sharing-policy.js";
import { SAFE_FAMILY_CARE_SETTINGS } from "../../apps/voice-gateway/src/family/family-care-settings-client.js";

describe("family sharing policy", () => {
  it("enforces every privacy category and requires explicit confirmation", () => {
    for (const category of PRIVACY_CATEGORIES) {
      const familyShare = {
        ...SAFE_FAMILY_CARE_SETTINGS.privacy,
        [category]: "family_share" as const,
      };
      const aiOnly = {
        ...SAFE_FAMILY_CARE_SETTINGS.privacy,
        [category]: "ai_only" as const,
      };
      const confirm = {
        ...SAFE_FAMILY_CARE_SETTINGS.privacy,
        [category]: "confirm_before_share" as const,
      };
      expect(mayShareWithFamily(familyShare, category)).toBe(true);
      expect(mayShareWithFamily(aiOnly, category, new Set([category]))).toBe(false);
      expect(mayShareWithFamily(confirm, category)).toBe(false);
      expect(mayShareWithFamily(confirm, category, new Set([category]))).toBe(true);
    }
  });

  it("maps observations to the conservative privacy category", () => {
    const privacy = {
      ...SAFE_FAMILY_CARE_SETTINGS.privacy,
      general_health: "family_share" as const,
      daily_life: "ai_only" as const,
      personal_worries: "confirm_before_share" as const,
    };
    expect(mayShareObservation(privacy, "meal")).toBe(true);
    expect(mayShareObservation(privacy, "sleep")).toBe(true);
    expect(mayShareObservation(privacy, "physical_condition")).toBe(true);
    expect(mayShareObservation(privacy, "activity")).toBe(false);
    expect(mayShareObservation(privacy, "outing")).toBe(false);
    expect(mayShareObservation(privacy, "mood")).toBe(false);
    expect(mayShareObservation(
      privacy,
      "mood",
      new Set(["personal_worries"]),
    )).toBe(true);
  });

  it("uses sharing-suppressed settings when no verified snapshot exists", () => {
    expect(resolvePrivacySettings(undefined)).toEqual(
      SAFE_FAMILY_CARE_SETTINGS.privacy,
    );
    expect(Object.values(resolvePrivacySettings(undefined))).not.toContain(
      "family_share",
    );
  });
});
