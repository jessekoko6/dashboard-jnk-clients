import { describe, expect, it } from "vitest";
import { chooseSubmissionForCycle } from "./monitor";
import type { ExpectedCheckinCycle } from "./checkinPlanner";
import type { GhlSurveySubmission } from "../integrations/ghlSurveys";
const cycle: ExpectedCheckinCycle = { cycleId: "c:2026-10-28", contactId: "c", cadence: "weekly", timeZone: "US/Central", localWednesday: "2026-10-28", openedAt: "2026-10-28T10:00:00.000Z", dueAt: "2026-10-29T05:00:00.000Z", expectedSurveyIds: ["6ZP86gKH2fzZ1K1ijBHM", "LCAGRctakc2OvaUUhXm1"] };
const submission = (createdAt: string, surveyId = "6ZP86gKH2fzZ1K1ijBHM", contactId = "c"): GhlSurveySubmission => ({ id: createdAt, createdAt, surveyId: surveyId as GhlSurveySubmission["surveyId"], contactId });
describe("cycle-specific submission association", () => {
 it("does not use pre-opening, other-client, other-cadence, or next-cycle submissions", () => {
  const items = [submission("2026-10-27T15:00:00Z"), submission("2026-10-28T15:00:00Z", "sbZ92lskISzzgIpTNBAs"), submission("2026-10-28T15:00:00Z", undefined, "other"), submission("2026-11-04T11:00:00Z")];
  expect(chooseSubmissionForCycle(cycle, "2026-11-04T11:00:00Z", items)).toBeNull();
 });
 it("accepts the alternate weekly form and a late completion before the next opening", () => {
  const item = submission("2026-10-30T11:00:00Z", "LCAGRctakc2OvaUUhXm1");
  expect(chooseSubmissionForCycle(cycle, "2026-11-04T11:00:00Z", [item])).toEqual(item);
 });
 it("selects one earliest real submission rather than duplicating a cycle", () => {
  const early = submission("2026-10-28T15:00:00Z");
  expect(chooseSubmissionForCycle(cycle, null, [submission("2026-10-28T16:00:00Z"), early])).toEqual(early);
 });
});
