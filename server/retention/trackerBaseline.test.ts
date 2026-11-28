import { describe, expect, it } from "vitest";
import {
  deriveSourceCoachId,
  HEAD_ONLY_UNASSIGNED_COACH_ID,
} from "../integrations/ghl";
import {
  parseClientTrackerValues,
  planTrackerCoachBaseline,
  type CurrentGhlClient,
} from "./trackerBaseline";

function blankGhlClient(
  overrides: Partial<CurrentGhlClient> = {}
): CurrentGhlClient {
  return {
    clientId: "client-1",
    contactId: "contact-1",
    email: "client@example.test",
    eligibility: "active",
    coachId: HEAD_ONLY_UNASSIGNED_COACH_ID,
    sourceSnapshot: { source: "ghl", sourceOwnerId: null },
    ...overrides,
  };
}

describe("one-time client tracker coach baseline", () => {
  it("uses only exact trimmed/lowercased email equality and never client names", () => {
    const parsed = parseClientTrackerValues([
      ["Email", "Client_Name", "Coaches", "Status"],
      [
        " Client@Example.Test ",
        "Different person",
        "Coach From Tracker",
        " Active ",
      ],
    ]);
    const plan = planTrackerCoachBaseline(parsed.records, [
      blankGhlClient({ email: "client@example.test" }),
    ]);

    expect(parsed.records).toEqual([
      { email: "client@example.test", coachLabel: "Coach From Tracker" },
    ]);
    expect(plan.items).toEqual([
      {
        clientId: "client-1",
        contactId: "contact-1",
        coachLabel: "Coach From Tracker",
      },
    ]);
    expect(plan.counts.matched).toBe(1);
  });

  it("fails closed for duplicate sheet or GHL email identities", () => {
    const duplicateSheet = parseClientTrackerValues([
      ["Email", "Coaches", "Status"],
      ["client@example.test", "Coach A", "Active"],
      [" CLIENT@example.test ", "Coach A", "Active"],
    ]);
    expect(duplicateSheet.records).toEqual([]);
    expect(duplicateSheet.counts.duplicateEmailRows).toBe(2);

    const parsed = parseClientTrackerValues([
      ["Email", "Coaches", "Status"],
      ["client@example.test", "Coach A", "Active"],
    ]);
    const duplicateGhl = planTrackerCoachBaseline(parsed.records, [
      blankGhlClient(),
      blankGhlClient({ clientId: "client-2", contactId: "contact-2" }),
    ]);
    expect(duplicateGhl.items).toEqual([]);
    expect(duplicateGhl.counts.skipped.duplicateGhlEmail).toBe(1);
  });

  it("does not override explicit GHL ownership and reports a differing tracker label as a conflict", () => {
    const parsed = parseClientTrackerValues([
      ["Email", "Coaches", "Status"],
      ["client@example.test", "Tracker Coach", "Active"],
    ]);
    const plan = planTrackerCoachBaseline(parsed.records, [
      blankGhlClient({
        coachId: deriveSourceCoachId("GHL Coach"),
        sourceSnapshot: {
          source: "ghl",
          sourceOwnerId: deriveSourceCoachId("GHL Coach"),
          coachOrigin: {
            origin: "ghl",
            labelSource: "ghl",
            asOf: "2026-10-29T00:00:00.000Z",
          },
        },
      }),
    ]);

    expect(plan.items).toEqual([]);
    expect(plan.counts.skipped.explicitGhlCoach).toBe(1);
    expect(plan.counts.conflicts).toBe(1);
  });

  it("skips non-active tracker rows and blank tracker coaches before joining", () => {
    const parsed = parseClientTrackerValues([
      ["Email", "Coaches", "Status"],
      ["inactive@example.test", "Coach A", "Inactive"],
      ["blank@example.test", "", "Active"],
    ]);
    expect(parsed.records).toEqual([]);
    expect(parsed.counts.nonActiveRows).toBe(1);
    expect(parsed.counts.blankCoachRows).toBe(1);
  });
});
