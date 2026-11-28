import { describe, expect, it, vi } from "vitest";
import { programSupportCommunicationReport } from "./routes";

function responseDouble() {
  const response = {
    status: vi.fn(),
    type: vi.fn(),
    send: vi.fn(),
    setHeader: vi.fn(),
  };
  response.status.mockReturnValue(response);
  response.type.mockReturnValue(response);
  return response;
}

describe("Program Support or Communication report route", () => {
  it("requires Head Coach approval before the report generator can query data", async () => {
    const res = responseDouble();
    const generateReport = vi.fn().mockResolvedValue("must not be generated");

    await programSupportCommunicationReport({} as never, res as never, {
      authenticateRequest: vi.fn().mockResolvedValue({ id: 1 } as never),
      requireHeadCoach: vi.fn().mockRejectedValue(new Error("not approved")),
      generateReport,
    });

    expect(generateReport).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.send).toHaveBeenCalledWith("Report unavailable.");
  });

  it("returns fresh report text inline with private no-store headers only after authorization", async () => {
    const res = responseDouble();
    const order: string[] = [];

    await programSupportCommunicationReport({} as never, res as never, {
      authenticateRequest: vi.fn().mockImplementation(async () => {
        order.push("authenticated");
        return { id: 1 } as never;
      }),
      requireHeadCoach: vi.fn().mockImplementation(async () => {
        order.push("head-coach-approved");
      }),
      generateReport: vi.fn().mockImplementation(async () => {
        order.push("generated");
        return "# Synthetic report";
      }),
    });

    expect(order).toEqual(["authenticated", "head-coach-approved", "generated"]);
    expect(res.setHeader).toHaveBeenCalledWith(
      "Content-Type",
      "text/markdown; charset=utf-8"
    );
    expect(res.setHeader).toHaveBeenCalledWith("Content-Disposition", "inline");
    expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store");
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.send).toHaveBeenCalledWith("# Synthetic report");
  });
});
