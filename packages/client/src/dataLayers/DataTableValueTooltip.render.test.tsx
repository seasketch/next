/* eslint-disable i18next/no-literal-string */
import { describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react";
import DataTableValueTooltip from "./DataTableValueTooltip";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) =>
      vars
        ? Object.keys(vars).reduce(
            (acc, name) => acc.replace(`{{${name}}}`, String(vars[name])),
            key
          )
        : key,
  }),
}));

describe("DataTableValueTooltip unit labels", () => {
  it("omits 'per <unit>' in simple mode when replicateLabel is the default 'replicate'", () => {
    render(
      <DataTableValueTooltip
        content={{
          status: "value",
          columnLabel: "All Activity",
          op: "mean",
          formattedValue: "1,290",
          tableName: "Human Use",
          siteLabel: "SITE_A",
          calculationMode: "simple",
          replicateLabel: "replicate",
        }}
      />
    );
    expect(screen.getByText("Mean of All Activity")).toBeTruthy();
    expect(screen.queryByText(/per /i)).toBeNull();
  });

  it("includes 'per <custom>' in simple mode when configured", () => {
    render(
      <DataTableValueTooltip
        content={{
          status: "value",
          columnLabel: "All Activity",
          op: "mean",
          formattedValue: "1,290",
          tableName: "Human Use",
          siteLabel: "SITE_A",
          calculationMode: "simple",
          replicateLabel: "custom",
          replicateLabelCustom: "survey mile",
        }}
      />
    );
    expect(
      screen.getByText("Mean of All Activity per survey mile")
    ).toBeTruthy();
  });

  it("includes 'per <unit>' in replicates mode", () => {
    render(
      <DataTableValueTooltip
        content={{
          status: "value",
          columnLabel: "Count",
          op: "mean",
          formattedValue: "12.4",
          tableName: "Fish",
          siteLabel: "SITE_A",
          calculationMode: "replicates",
          replicateLabel: "transect",
        }}
      />
    );
    expect(screen.getByText("Mean of Count per transect")).toBeTruthy();
  });
});
