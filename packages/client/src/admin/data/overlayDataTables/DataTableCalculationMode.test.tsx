/* eslint-disable i18next/no-literal-string */
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import DataTableCalculationMode from "./DataTableCalculationMode";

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

function renderMode(
  overrides: Partial<Parameters<typeof DataTableCalculationMode>[0]> = {}
) {
  const onLabelChange = jest.fn();
  const onCustomLabelChange = jest.fn();
  const props: Parameters<typeof DataTableCalculationMode>[0] = {
    mode: "simple",
    onModeChange: jest.fn(),
    joinColumn: "site_id",
    identifierChoices: ["transect"],
    identifiers: [],
    onIdentifiersChange: jest.fn(),
    label: "replicate",
    customLabel: "",
    onLabelChange,
    onCustomLabelChange,
    dataColumns: ["all_activity"],
    withinByColumn: {},
    acrossByColumn: {},
    onWithinChange: jest.fn(),
    onAcrossChange: jest.fn(),
    simplePreviewOp: "mean",
    columnLabels: { all_activity: "All Activity" },
    ...overrides,
  };
  return {
    ...render(<DataTableCalculationMode {...props} />),
    onLabelChange,
    onCustomLabelChange,
  };
}

describe("DataTableCalculationMode", () => {
  it("shows optional 'Call a replicate a…' selector and preview in simple mode", () => {
    const { onLabelChange } = renderMode({ label: "replicate" });
    const select = screen.getByLabelText("Call a replicate a…") as HTMLSelectElement;
    expect(select.value).toBe("replicate");
    expect(screen.getByText("None (omit from legend)")).toBeTruthy();
    expect(screen.getByText("Showing mean of All Activity")).toBeTruthy();

    fireEvent.change(select, { target: { value: "custom" } });
    expect(onLabelChange).toHaveBeenCalledWith("custom");
  });

  it("shows custom input and 'per <custom>' preview in simple mode", () => {
    const { onCustomLabelChange } = renderMode({
      label: "custom",
      customLabel: "survey mile",
    });
    const input = screen.getByPlaceholderText("e.g. survey mile") as HTMLInputElement;
    expect(input.value).toBe("survey mile");
    expect(
      screen.getByText("Showing mean of All Activity per survey mile")
    ).toBeTruthy();

    fireEvent.change(input, { target: { value: "hour" } });
    expect(onCustomLabelChange).toHaveBeenCalledWith("hour");
  });

  it("omits the 'None' option and uses 'replicate' in replicates mode", () => {
    renderMode({ mode: "replicates", label: "replicate" });
    const select = screen.getByLabelText("Call a replicate a…") as HTMLSelectElement;
    expect(select.value).toBe("replicate");
    expect(screen.queryByText("None (omit from legend)")).toBeNull();
  });
});
