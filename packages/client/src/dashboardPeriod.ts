import { ActivityStatsPeriod, UserActivityPeriod } from "./generated/graphql";

export type DashboardPeriod = "24h" | "7d" | "30d" | "90d" | "180d";

export function toActivityStatsPeriod(p: DashboardPeriod): ActivityStatsPeriod {
  switch (p) {
    case "24h":
      return ActivityStatsPeriod["24Hrs"];
    case "7d":
      return ActivityStatsPeriod["7Days"];
    case "30d":
      return ActivityStatsPeriod["30Days"];
    case "90d":
    case "180d":
      return ActivityStatsPeriod["6Months"];
  }
}

export function toUserActivityPeriod(p: DashboardPeriod): UserActivityPeriod {
  switch (p) {
    case "24h":
      return UserActivityPeriod.H24;
    case "7d":
      return UserActivityPeriod.D7;
    case "30d":
      return UserActivityPeriod.D30;
    case "90d":
      return UserActivityPeriod.D90;
    case "180d":
      return UserActivityPeriod.D180;
  }
}
