/* eslint-disable i18next/no-literal-string */
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import DataTableSubjectSettings, {
  excludedValueTypeError,
} from "./DataTableSubjectSettings";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts
        ? key.replace(/\{\{(\w+)\}\}/g, (_, name) => String(opts[name] ?? ""))
        : key,
  }),
}));

function renderSubjectSettings(
  overrides: Partial<Parameters<typeof DataTableSubjectSettings>[0]> = {}
) {
  const props: Parameters<typeof DataTableSubjectSettings>[0] = {
    columns: ["campus", "classcode", "count", "size", "_when_start"],
    columnTypes: {
      campus: "string",
      classcode: "string",
      count: "number",
      size: "number",
    },
    subjectColumn: "classcode",
    onSubjectColumn: jest.fn(),
    subjectLockedReason: null,
    hasOrganism: false,
    onOpenOrganisms: jest.fn(),
    detailColumns: ["size"],
    onDetailColumns: jest.fn(),
    coverageMode: "rows_only",
    onCoverageMode: jest.fn(),
    effortMarkers: ["NO_ORG"],
    onEffortMarkers: jest.fn(),
    excluded: {},
    onExcluded: jest.fn(),
    replicateWord: "transect",
    within: "sum",
    joinColumn: "site",
    ...overrides,
  };
  return { ...render(<DataTableSubjectSettings {...props} />), props };
}

describe("excludedValueTypeError", () => {
  it("flags non-numeric values for number columns and accepts numbers", () => {
    expect(excludedValueTypeError("NA", "number")).toBe("number");
    expect(excludedValueTypeError("Infinity", "number")).toBe("number");
    expect(excludedValueTypeError("0", "number")).toBeNull();
    expect(excludedValueTypeError("-999", "number")).toBeNull();
    expect(excludedValueTypeError("3.5", "number")).toBeNull();
  });

  it("flags non-boolean values for boolean columns and accepts true/false/0/1", () => {
    expect(excludedValueTypeError("NA", "boolean")).toBe("boolean");
    expect(excludedValueTypeError("true", "boolean")).toBeNull();
    expect(excludedValueTypeError("false", "boolean")).toBeNull();
    expect(excludedValueTypeError("0", "boolean")).toBeNull();
    expect(excludedValueTypeError("1", "boolean")).toBeNull();
  });

  it("allows any string for string or unknown column types", () => {
    expect(excludedValueTypeError("NA", "string")).toBeNull();
    expect(excludedValueTypeError("PeopleAll", undefined)).toBeNull();
  });
});

describe("DataTableSubjectSettings Rows to ignore and Nothing seen rows", () => {
  it("lets admins remove an existing excluded value and drops the empty column key", () => {
    const onExcluded = jest.fn();
    renderSubjectSettings({
      excluded: { count: ["NA"] },
      onExcluded,
    });

    const removeBtn = screen.getByRole("button", {
      name: /Remove NA from count/i,
    });
    expect(removeBtn).toBeTruthy();
    expect(
      screen.getByText(/Highlighted values do not match their column type/i)
    ).toBeTruthy();

    fireEvent.click(removeBtn);
    expect(onExcluded).toHaveBeenCalledWith({});
  });

  it("keeps remaining values when removing one of multiple excluded values", () => {
    const onExcluded = jest.fn();
    renderSubjectSettings({
      excluded: { classcode: ["PeopleAll", "DogsAll"] },
      onExcluded,
    });

    fireEvent.click(
      screen.getByRole("button", { name: /Remove PeopleAll from classcode/i })
    );
    expect(onExcluded).toHaveBeenCalledWith({ classcode: ["DogsAll"] });
  });

  it("blocks adding a non-numeric value to a numeric column and suggests No-data values", () => {
    const onExcluded = jest.fn();
    renderSubjectSettings({ onExcluded });

    const selects = screen.getAllByRole("combobox");
    const excludedSelect = selects[selects.length - 1];
    fireEvent.change(excludedSelect, { target: { value: "count" } });

    const inputs = screen.getAllByPlaceholderText("Add");
    const excludedInput = inputs[inputs.length - 1];
    fireEvent.change(excludedInput, { target: { value: "NA" } });
    fireEvent.keyDown(excludedInput, { key: "Enter" });

    expect(onExcluded).not.toHaveBeenCalled();
    expect(screen.getByText(/No-data values/i)).toBeTruthy();
  });

  it("allows adding a numeric value to a numeric column via the Add button", () => {
    const onExcluded = jest.fn();
    renderSubjectSettings({ onExcluded });

    const selects = screen.getAllByRole("combobox");
    const excludedSelect = selects[selects.length - 1];
    fireEvent.change(excludedSelect, { target: { value: "count" } });

    const inputs = screen.getAllByPlaceholderText("Add");
    const excludedInput = inputs[inputs.length - 1];
    fireEvent.change(excludedInput, { target: { value: "-999" } });

    const addButtons = screen.getAllByRole("button", { name: "Add" });
    fireEvent.click(addButtons[addButtons.length - 1]);

    expect(onExcluded).toHaveBeenCalledWith({ count: ["-999"] });
  });

  it("prevents adding a value that is already in Nothing seen rows", () => {
    const onExcluded = jest.fn();
    renderSubjectSettings({
      effortMarkers: ["NO_ORG"],
      onExcluded,
    });

    const inputs = screen.getAllByPlaceholderText("Add");
    const excludedInput = inputs[inputs.length - 1];
    fireEvent.change(excludedInput, { target: { value: "NO_ORG" } });
    fireEvent.keyDown(excludedInput, { key: "Enter" });

    expect(onExcluded).not.toHaveBeenCalled();
    expect(screen.getByText(/already in "Nothing seen" rows/i)).toBeTruthy();
  });

  it("handles columns arriving asynchronously after initial mount", () => {
    const onExcluded = jest.fn();
    const { rerender } = render(
      <DataTableSubjectSettings
        columns={[]}
        subjectColumn=""
        onSubjectColumn={jest.fn()}
        subjectLockedReason={null}
        hasOrganism={false}
        onOpenOrganisms={jest.fn()}
        detailColumns={[]}
        onDetailColumns={jest.fn()}
        coverageMode="all_surveyed"
        onCoverageMode={jest.fn()}
        effortMarkers={[]}
        onEffortMarkers={jest.fn()}
        excluded={{}}
        onExcluded={onExcluded}
        replicateWord="transect"
        within="sum"
        joinColumn="site"
      />
    );

    rerender(
      <DataTableSubjectSettings
        columns={["campus", "classcode"]}
        columnTypes={{ campus: "string", classcode: "string" }}
        subjectColumn="classcode"
        onSubjectColumn={jest.fn()}
        subjectLockedReason={null}
        hasOrganism={false}
        onOpenOrganisms={jest.fn()}
        detailColumns={[]}
        onDetailColumns={jest.fn()}
        coverageMode="all_surveyed"
        onCoverageMode={jest.fn()}
        effortMarkers={[]}
        onEffortMarkers={jest.fn()}
        excluded={{}}
        onExcluded={onExcluded}
        replicateWord="transect"
        within="sum"
        joinColumn="site"
      />
    );

    const inputs = screen.getAllByPlaceholderText("Add");
    const excludedInput = inputs[inputs.length - 1];
    fireEvent.change(excludedInput, { target: { value: "TOTAL" } });
    fireEvent.keyDown(excludedInput, { key: "Enter" });

    expect(onExcluded).toHaveBeenCalledWith({ campus: ["TOTAL"] });
  });

  it("exposes accessible remove buttons on Nothing seen rows", () => {
    const onEffortMarkers = jest.fn();
    renderSubjectSettings({
      effortMarkers: ["NO_ORG"],
      onEffortMarkers,
    });

    fireEvent.click(screen.getByRole("button", { name: /Remove NO_ORG/i }));
    expect(onEffortMarkers).toHaveBeenCalledWith([]);
  });
});
