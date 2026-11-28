import { describe, expect, it } from "vitest";
import {
  eligibilityAfterRosterAbsence,
  ghlEventSemanticKey,
  isEligibleForActiveRetentionWork,
  isSameGhlEventMeaning,
  isVisibleCurrentWorklistClient,
  rosterOwnerPrecedence,
  stableGhlUserOwnerKey,
  type GhlEventInput,
} from "./service";

const profileUpdate: GhlEventInput = {
  source: "ghl",
  eventType: "client_updated",
  eventId: null,
  locationId: "sTATGdVMRKSG0iclq2nb",
  contactId: "contact-1",
  clientName: "Example Client",
  clientEmail: "client@example.test",
  coachId: "ghl_owner_example",
  coachName: "Example Coach",
  cadence: "weekly",
  eligibility: "active",
  occurredAt: "2026-10-29T12:00:00.000Z",
};

describe("GHL immutable event identity", () => {
  it("deduplicates an exact profile retry but permits a later changed client update", () => {
    const retryKey = ghlEventSemanticKey(profileUpdate, null);
    const laterUpdate: GhlEventInput = {
      ...profileUpdate,
      cadence: "biweekly",
      occurredAt: "2026-10-30T12:00:00.000Z",
    };

    expect(ghlEventSemanticKey({ ...profileUpdate }, null)).toBe(retryKey);
    expect(ghlEventSemanticKey(laterUpdate, null)).not.toBe(retryKey);
  });

  it("recognizes only the same canonical meaning as an event-ID retry", () => {
    const semanticKey = ghlEventSemanticKey(profileUpdate, null);
    const stored = {
      source: "ghl",
      eventKind: "client_updated",
      semanticKey,
      payload: { ...profileUpdate, eventId: "source-event-1" },
    };

    expect(isSameGhlEventMeaning(profileUpdate, semanticKey, stored)).toBe(true);
    expect(
      isSameGhlEventMeaning(
        { ...profileUpdate, contactId: "contact-2" },
        semanticKey,
        stored
      )
    ).toBe(false);
    expect(
      isSameGhlEventMeaning(
        { ...profileUpdate, eligibility: "paused" },
        semanticKey,
        stored
      )
    ).toBe(false);
  });
});

describe("GHL roster owner and presence safeguards", () => {
  it("uses a case-sensitive standard-owner ID key that survives label renames", () => {
    const oldDirectoryLabel = rosterOwnerPrecedence(
      {
        sourceOwnerId: "GHL-User-A",
        sourceOwnerKind: "contact_owner" as const,
        sourceOwnerLabel: "Original Directory Name",
        issues: [],
      },
      null
    );
    const renamedDirectoryLabel = rosterOwnerPrecedence(
      {
        sourceOwnerId: "GHL-User-A",
        sourceOwnerKind: "contact_owner" as const,
        sourceOwnerLabel: "Renamed Directory Name",
        issues: [],
      },
      null
    );

    expect(oldDirectoryLabel).toMatchObject({
      kind: "mapping",
      key: stableGhlUserOwnerKey("GHL-User-A"),
      label: "Original Directory Name",
    });
    expect(renamedDirectoryLabel).toMatchObject({
      kind: "mapping",
      key: stableGhlUserOwnerKey("GHL-User-A"),
      label: "Renamed Directory Name",
    });
    expect(stableGhlUserOwnerKey("GHL-User-A")).not.toBe(
      stableGhlUserOwnerKey("ghl-user-a")
    );
  });

  it("keeps an unresolved standard owner Head-only instead of falling back", () => {
    const result = rosterOwnerPrecedence(
      {
        sourceOwnerId: "directory-missing-owner",
        sourceOwnerKind: "contact_owner" as const,
        sourceOwnerLabel: null,
        issues: ["unresolved_source_owner"],
      },
      { label: "Legacy Tracker Coach", source: "client_tracker_baseline" }
    );

    expect(result).toEqual({
      kind: "head_only",
      setupIssueCodes: [
        "unresolved_source_owner",
        "missing_source_owner_label",
      ],
    });
  });

  it("holds an inactive standard owner for review even with a directory label", () => {
    expect(rosterOwnerPrecedence({
      sourceOwnerId: "inactive-owner-id",
      sourceOwnerKind: "contact_owner",
      sourceOwnerLabel: "Former Coach",
      issues: ["inactive_source_owner"],
    }, null)).toEqual({ kind: "head_only", setupIssueCodes: ["inactive_source_owner"] });
  });

  it("preserves confirmed non-active state on absence and hides absent work", () => {
    const absentActive = {
      eligibility: "active" as const,
      sourceSnapshot: { source: "ghl", rosterPresent: false },
    };
    const presentUnknown = {
      eligibility: "unknown" as const,
      sourceSnapshot: { source: "ghl", rosterPresent: true },
    };

    expect(eligibilityAfterRosterAbsence("active")).toBe("unknown");
    expect(eligibilityAfterRosterAbsence("cancelled")).toBe("cancelled");
    expect(eligibilityAfterRosterAbsence("completed")).toBe("completed");
    expect(isEligibleForActiveRetentionWork(absentActive)).toBe(false);
    expect(isVisibleCurrentWorklistClient(absentActive)).toBe(false);
    expect(isVisibleCurrentWorklistClient(presentUnknown)).toBe(true);
    expect(isEligibleForActiveRetentionWork(presentUnknown)).toBe(false);
  });
});
