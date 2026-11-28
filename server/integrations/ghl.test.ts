import { describe, expect, it } from "vitest";
import {
  collectCompleteSearch,
  deriveCadence,
  GHL_CURRENT_CLIENT_TAG,
  GHL_LOCATION_ID,
  readCurrentGhlRoster,
  type GhlSearchBody,
} from "./ghl";

function contact(id: string) {
  return {
    id,
    locationId: GHL_LOCATION_ID,
    contactName: `Client ${id}`,
    tags: ["current client"],
    customFields: [
      { id: "BEIbvBJIKkNIz3ybL6p3", value: "Coach Example" },
      { id: "XuCIRxWDTmkeeECjJxGQ", value: "2026-09-01" },
      { id: "UhksfiiX8fiYHZe4EoIt", value: "2026-09-03" },
    ],
  };
}

describe("GHL exact current-client roster reads", () => {
  it("uses exact current-client tag filters and reconciles cadence from active workflows", async () => {
    const requests: GhlSearchBody[] = [];
    const search = async (body: GhlSearchBody) => {
      requests.push(body);
      const workflow = body.filters.find(
        filter => filter.field === "activeWorkflows"
      )?.value;
      if (!workflow) return { total: 2, contacts: [contact("one"), contact("two")] };
      if (workflow === "db7bdbb7-6c42-47b4-9854-259c01d1c176") {
        return { total: 1, contacts: [contact("one")] };
      }
      if (workflow === "19e1b439-288f-4aa1-996b-c1d10aa61b96") {
        return { total: 1, contacts: [contact("two")] };
      }
      return { total: 0, contacts: [] };
    };

    const roster = await readCurrentGhlRoster(search);

    expect(requests).toHaveLength(5);
    expect(requests.every(request => request.locationId === GHL_LOCATION_ID)).toBe(true);
    expect(requests.every(request => request.pageLimit === 500)).toBe(true);
    expect(requests.every(request => request.page === 1)).toBe(true);
    expect(
      requests.every(request =>
        request.filters.some(
          filter =>
            filter.field === "tags" &&
            filter.operator === "eq" &&
            filter.value === GHL_CURRENT_CLIENT_TAG
        )
      )
    ).toBe(true);
    expect(roster.contacts.map(item => item.cadence)).toEqual([
      "weekly",
      "monthly",
    ]);
    expect(roster.contacts[0]).toMatchObject({
      activeWorkflowCadences: ["weekly"],
      sourceDateValues: {
        clientStart: "2026-09-01",
        firstWeeklyCheckin: "2026-09-03",
      },
    });
  });

  it("establishes all standard pages before returning coverage", async () => {
    const requestedPages: number[] = [];
    const page = await collectCompleteSearch(async body => {
      requestedPages.push(body.page);
      const start = (body.page - 1) * 500;
      const count = body.page === 1 ? 500 : 1;
      return {
        total: 501,
        contacts: Array.from({ length: count }, (_, index) => ({
          id: `contact-${start + index}`,
          locationId: GHL_LOCATION_ID,
        })),
      };
    }, [{ field: "tags", operator: "eq", value: GHL_CURRENT_CLIENT_TAG }]);

    expect(requestedPages).toEqual([1, 2]);
    expect(page).toHaveLength(501);
  });

  it("treats conflicting active workflow groups as an unknown setup condition", () => {
    expect(deriveCadence(["weekly", "biweekly"])).toEqual({
      cadence: "unknown",
      issue: "conflicting_active_cadence_workflows",
    });
    expect(deriveCadence([])).toEqual({
      cadence: "unknown",
      issue: "missing_active_cadence_workflow",
    });
  });

  it("flags an ambiguous source anchor instead of interpreting a schedule phase", async () => {
    const search = async (body: GhlSearchBody) => {
      const workflow = body.filters.find(
        filter => filter.field === "activeWorkflows"
      )?.value;
      const anchored = {
        ...contact("one"),
        customFields: [
          { id: "BEIbvBJIKkNIz3ybL6p3", value: "Coach Example" },
          { id: "YTFmZv4YPOdO7L7YP6W9", value: "2026-09-03T05:00:00-05:00" },
        ],
      };
      if (!workflow) return { total: 1, contacts: [anchored] };
      if (workflow === "e02d3217-1b92-474c-9ccc-8a98aa707ce4") {
        return { total: 1, contacts: [anchored] };
      }
      return { total: 0, contacts: [] };
    };

    const roster = await readCurrentGhlRoster(search);

    expect(roster.contacts[0]?.firstBiweeklyCheckinDate).toBeNull();
    expect(roster.contacts[0]?.issues).toContain(
      "ambiguous_first_biweekly_checkin_anchor"
    );
    expect(roster.anchorAmbiguityCount).toBe(1);
  });

  it("normalizes verified DATE-field UTC-midnight encoding without a timezone day shift", async () => {
    const anchored = { ...contact("one"), customFields: [
      { id: "BEIbvBJIKkNIz3ybL6p3", value: "Coach Example" },
      { id: "YTFmZv4YPOdO7L7YP6W9", value: "2026-10-28T00:00:00.000Z" },
    ] };
    const roster = await readCurrentGhlRoster(async body => {
      const workflow = body.filters.find(filter => filter.field === "activeWorkflows")?.value;
      return !workflow || workflow === "e02d3217-1b92-474c-9ccc-8a98aa707ce4" ? { total: 1, contacts: [anchored] } : { total: 0, contacts: [] };
    });
    expect(roster.contacts[0]?.firstBiweeklyCheckinDate?.toISOString().slice(0, 10)).toBe("2026-10-28");
    expect(roster.contacts[0]?.issues).not.toContain("ambiguous_first_biweekly_checkin_anchor");
    expect(roster.anchorAmbiguityCount).toBe(0);
  });
});

function searchFor(contacts: unknown[]) {
  return async (body: GhlSearchBody) => {
    const workflow = body.filters.find(
      filter => filter.field === "activeWorkflows"
    )?.value;
    return workflow
      ? { total: 0, contacts: [] }
      : { total: contacts.length, contacts };
  };
}

describe("GHL standard Contact Owner resolution", () => {
  it("uses the resolved standard Owner before Client|CoachAssigned", async () => {
    const roster = await readCurrentGhlRoster(
      searchFor([
        {
          ...contact("standard-owner"),
          assignedTo: "user-standard",
          customFields: [
            { id: "BEIbvBJIKkNIz3ybL6p3", value: "Custom Field Coach" },
          ],
        },
      ]),
      {
        owners: new Map([
          [
            "user-standard",
            { id: "user-standard", name: "Directory Coach", deleted: false },
          ],
        ]),
      }
    );

    expect(roster.contacts[0]).toMatchObject({
      sourceOwnerId: "user-standard",
      sourceOwnerLabel: "Directory Coach",
      sourceOwnerKind: "contact_owner",
    });
  });

  it("keeps duplicate directory display names distinct by stable Owner ID", async () => {
    const roster = await readCurrentGhlRoster(
      searchFor([
        { ...contact("one"), assignedTo: "user-one" },
        { ...contact("two"), assignedTo: "user-two" },
      ]),
      {
        owners: new Map([
          ["user-one", { id: "user-one", name: "Alex Coach", deleted: false }],
          ["user-two", { id: "user-two", name: "Alex Coach", deleted: false }],
        ]),
      }
    );

    expect(roster.contacts.map(item => item.sourceOwnerId)).toEqual([
      "user-one",
      "user-two",
    ]);
    expect(roster.contacts.map(item => item.sourceOwnerLabel)).toEqual([
      "Alex Coach",
      "Alex Coach",
    ]);
  });

  it("retains a stable Owner ID when the directory display name is renamed", async () => {
    const search = searchFor([{ ...contact("renamed"), assignedTo: "stable-user" }]);
    const before = await readCurrentGhlRoster(search, {
      owners: new Map([
        [
          "stable-user",
          { id: "stable-user", name: "Original Coach", deleted: false },
        ],
      ]),
    });
    const after = await readCurrentGhlRoster(search, {
      owners: new Map([
        [
          "stable-user",
          { id: "stable-user", name: "Renamed Coach", deleted: false },
        ],
      ]),
    });

    expect(before.contacts[0]).toMatchObject({
      sourceOwnerId: "stable-user",
      sourceOwnerLabel: "Original Coach",
    });
    expect(after.contacts[0]).toMatchObject({
      sourceOwnerId: "stable-user",
      sourceOwnerLabel: "Renamed Coach",
    });
  });

  it("preserves an unresolved standard Owner without falling back to another coach", async () => {
    const roster = await readCurrentGhlRoster(
      searchFor([
        {
          ...contact("unresolved"),
          assignedTo: "missing-user",
          customFields: [
            { id: "BEIbvBJIKkNIz3ybL6p3", value: "Incorrect Fallback Coach" },
          ],
        },
      ])
    );

    expect(roster.contacts[0]).toMatchObject({
      sourceOwnerId: "missing-user",
      sourceOwnerLabel: null,
      sourceOwnerKind: "contact_owner",
    });
    expect(roster.contacts[0]?.issues).toContain("unresolved_source_owner");
  });

  it("uses Client|CoachAssigned only for a blank standard Owner", async () => {
    const roster = await readCurrentGhlRoster(
      searchFor([
        {
          ...contact("custom-owner"),
          assignedTo: "   ",
          customFields: [
            { id: "BEIbvBJIKkNIz3ybL6p3", value: "Legacy Coach Label" },
          ],
        },
      ])
    );

    expect(roster.contacts[0]).toMatchObject({
      sourceOwnerId: null,
      sourceOwnerLabel: "Legacy Coach Label",
      sourceOwnerKind: "custom_field",
    });
  });

  it("flags a deleted directory Owner for setup review without substituting a login", async () => {
    const roster = await readCurrentGhlRoster(
      searchFor([{ ...contact("deleted-owner"), assignedTo: "deleted-user" }]),
      {
        owners: new Map([
          [
            "deleted-user",
            { id: "deleted-user", name: "Former Coach", deleted: true },
          ],
        ]),
      }
    );

    expect(roster.contacts[0]).toMatchObject({
      sourceOwnerId: "deleted-user",
      sourceOwnerLabel: null,
      sourceOwnerKind: "contact_owner",
    });
    expect(roster.contacts[0]?.issues).toContain(
      "inactive_source_owner"
    );
  });
});

describe("GHL CRM deactivation-date eligibility", () => {
  it("uses Central calendar days for effective, future, and invalid DATE values", async () => {
    const roster = await readCurrentGhlRoster(
      searchFor([
        {
          ...contact("effective"),
          tags: ["current client", "old client"],
          customFields: [
            {
              id: "hGFPnbGS9m1jXycW5nyV",
              value: "2026-10-28T00:00:00.000Z",
            },
          ],
        },
        {
          ...contact("future"),
          customFields: [
            { id: "hGFPnbGS9m1jXycW5nyV", value: "2026-10-29" },
          ],
        },
        {
          ...contact("invalid"),
          customFields: [
            { id: "hGFPnbGS9m1jXycW5nyV", value: "2026-10-29T05:00:00Z" },
          ],
        },
      ]),
      // This is 23:59:59 on October 28 in US/Central (CDT).
      { now: new Date("2026-10-29T04:59:59.000Z") }
    );

    const [effective, future, invalid] = roster.contacts;
    expect(effective).toMatchObject({
      eligibility: "cancelled",
      sourceDateValues: { deactivation: "2026-10-28T00:00:00.000Z" },
    });
    expect(effective?.deactivationDate?.toISOString().slice(0, 10)).toBe(
      "2026-10-28"
    );
    expect(future).toMatchObject({ eligibility: "active" });
    expect(invalid).toMatchObject({
      eligibility: "unknown",
      deactivationDate: null,
    });
    expect(invalid?.issues).toContain("invalid_deactivation_date");
  });

  it("makes that same calendar date effective immediately after the Central midnight boundary", async () => {
    const search = searchFor([
      {
        ...contact("midnight"),
        customFields: [
          { id: "hGFPnbGS9m1jXycW5nyV", value: "2026-10-29T00:00:00Z" },
        ],
      },
    ]);

    const beforeMidnight = await readCurrentGhlRoster(search, {
      now: new Date("2026-10-29T04:59:59.000Z"),
    });
    const afterMidnight = await readCurrentGhlRoster(search, {
      now: new Date("2026-10-29T05:00:00.000Z"),
    });

    expect(beforeMidnight.contacts[0]?.eligibility).toBe("active");
    expect(afterMidnight.contacts[0]?.eligibility).toBe("cancelled");
  });
});
