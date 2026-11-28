import { describe, expect, it } from "vitest";
import {
  collectCompleteGhlUsers,
  GHL_USERS_COMPANY_ID,
  GHL_USERS_LOCATION_ID,
  GHL_USERS_PAGE_LIMIT,
  readGhlUsersDirectory,
  type GhlUsersSearchRequest,
} from "./ghlUsers";

function directoryUser(id: string, name: string, deleted = false) {
  return {
    id,
    name,
    deleted,
    // Representative non-directory fields must be discarded at the boundary.
    email: `${id}@staff.example.invalid`,
    roles: ["admin"],
  };
}

describe("GHL user directory reads", () => {
  it("uses documented company/location scope, reads every offset page, and minimizes owner records", async () => {
    const requests: GhlUsersSearchRequest[] = [];
    const users = Array.from({ length: 101 }, (_, index) =>
      directoryUser(`user-${index}`, `Coach ${index}`, index === 100)
    );

    const directory = await readGhlUsersDirectory(async request => {
      requests.push(request);
      return {
        count: users.length,
        users: users.slice(request.skip, request.skip + request.limit),
      };
    });

    expect(requests).toEqual([
      {
        companyId: GHL_USERS_COMPANY_ID,
        locationId: GHL_USERS_LOCATION_ID,
        limit: GHL_USERS_PAGE_LIMIT,
        skip: 0,
      },
      {
        companyId: GHL_USERS_COMPANY_ID,
        locationId: GHL_USERS_LOCATION_ID,
        limit: GHL_USERS_PAGE_LIMIT,
        skip: 100,
      },
    ]);
    expect(directory).toHaveLength(101);
    expect(directory.get("user-0")).toEqual({
      id: "user-0",
      name: "Coach 0",
      deleted: false,
    });
    expect(directory.get("user-100")).toEqual({
      id: "user-100",
      name: "Coach 100",
      deleted: true,
    });
  });

  it("fails closed if a declared directory page does not establish complete coverage", async () => {
    await expect(
      collectCompleteGhlUsers(async request =>
        request.skip === 0
          ? {
              count: 101,
              users: Array.from({ length: 100 }, (_, index) =>
                directoryUser(`user-${index}`, `Coach ${index}`)
              ),
            }
          : { count: 101, users: [] }
      )
    ).rejects.toThrow(/complete declared page coverage/);
  });

  it("fails closed if the directory count changes during the bounded read", async () => {
    await expect(
      collectCompleteGhlUsers(async request =>
        request.skip === 0
          ? {
              count: 101,
              users: Array.from({ length: 100 }, (_, index) =>
                directoryUser(`user-${index}`, `Coach ${index}`)
              ),
            }
          : {
              count: 102,
              users: [directoryUser("user-100", "Coach 100")],
            }
      )
    ).rejects.toThrow(/count changed during the bounded read/);
  });
});
