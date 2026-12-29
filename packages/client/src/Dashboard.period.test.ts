import { ActivityStatsPeriod } from "./generated/graphql";
import { toActivityStatsPeriod } from "./dashboardPeriod";

describe("toActivityStatsPeriod", () => {
  it("maps dashboard windows onto activity stats periods", () => {
    expect(toActivityStatsPeriod("24h")).toBe(ActivityStatsPeriod["24Hrs"]);
    expect(toActivityStatsPeriod("7d")).toBe(ActivityStatsPeriod["7Days"]);
    expect(toActivityStatsPeriod("30d")).toBe(ActivityStatsPeriod["30Days"]);
    expect(toActivityStatsPeriod("90d")).toBe(ActivityStatsPeriod["6Months"]);
    expect(toActivityStatsPeriod("180d")).toBe(ActivityStatsPeriod["6Months"]);
  });
});
