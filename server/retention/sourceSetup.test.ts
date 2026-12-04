import { describe, expect, it } from "vitest";
import { zoomSyncEnabled } from "@shared/scoreConfig";
import {
  checkinSourceWhenUnstored,
  verifiedCheckinMonitorReady,
  zoomSourceWhenUnstored,
} from "./sourceSetup";

const readyConfig = {
  active: true,
  timeZone: "US/Central",
  weekly: true,
  biweekly: true,
  verifiedAt: "2026-12-01T00:00:00.000Z",
};
const readyBaseline = { at: "2026-12-01T00:00:00.000Z" };

describe("verified check-in monitor gate", () => {
  it("stays off until the account calendar and insert-only baseline are both present", () => {
    expect(verifiedCheckinMonitorReady(null, null)).toBe(false);
    expect(verifiedCheckinMonitorReady(readyConfig, null)).toBe(false);
    expect(verifiedCheckinMonitorReady({ ...readyConfig, active: false }, readyBaseline)).toBe(false);
    expect(verifiedCheckinMonitorReady({ ...readyConfig, active: "true" }, readyBaseline)).toBe(false);
    expect(verifiedCheckinMonitorReady({ ...readyConfig, timeZone: "America/Chicago" }, readyBaseline)).toBe(false);
    expect(verifiedCheckinMonitorReady({ ...readyConfig, weekly: false }, readyBaseline)).toBe(false);
    expect(verifiedCheckinMonitorReady(readyConfig, { at: "not-a-date" })).toBe(false);
    expect(verifiedCheckinMonitorReady(readyConfig, readyBaseline)).toBe(true);
  });

  it("does not call an unstored check-in row healthy", () => {
    expect(checkinSourceWhenUnstored(false).status).toBe("awaiting_setup");
    expect(checkinSourceWhenUnstored(true).status).toBe("configured");
    expect(checkinSourceWhenUnstored(true).description).not.toMatch(/healthy/i);
  });
});

describe("zoom source row before a sync exists", () => {
  it("follows only an exact true flag and never starts as healthy", () => {
    expect(zoomSyncEnabled({})).toBe(false);
    expect(zoomSyncEnabled({ ZOOM_SYNC_ENABLED: "false" })).toBe(false);
    expect(zoomSyncEnabled({ ZOOM_SYNC_ENABLED: "true" })).toBe(true);
    expect(zoomSourceWhenUnstored(false).status).toBe("awaiting_setup");
    expect(zoomSourceWhenUnstored(true).status).toBe("configured");
    expect(zoomSourceWhenUnstored(true).description).toMatch(/Missing reports are not absences/);
    expect(zoomSourceWhenUnstored(true).description).not.toMatch(/stays off/);
  });
});
