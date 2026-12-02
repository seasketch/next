/* eslint-disable i18next/no-literal-string */
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { DataTableFiltersTable } from "./RelatedDataTables";

describe("DataTableFiltersTable", () => {
  const longColumns = [
    "Activity; Closure?",
    "Boat Fishing; Dive; Commercial; Active per survey mile",
    "very_long_unbroken_snake_case_column_name_per_survey_mile",
  ];

  it("uses fixed full-width layout without horizontal scroll and wraps long column names", () => {
    const { container } = render(
      <DataTableFiltersTable
        table={{
          joinColumn: "site_id",
          subjectColumn: null,
          observationDetailColumns: [],
        }}
        filterableColumns={longColumns}
        dataColumns={[
          "Boat Fishing; Dive; Commercial; Active per survey mile",
        ]}
        selectedRequiredFilters={[]}
        selectedHiddenFilters={[]}
        filterLabels={{
          "Activity; Closure?": "Closure?",
        }}
        onToggleRequired={jest.fn()}
        onToggleHidden={jest.fn()}
        onFilterLabelChange={jest.fn()}
      />
    );

    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).not.toMatch(/overflow-x-(auto|scroll)/);
    expect(wrapper.className).not.toMatch(/\boverflow-(auto|scroll)\b/);

    const table = container.querySelector("table") as HTMLTableElement;
    expect(table).toBeTruthy();
    expect(table.classList.contains("w-full")).toBe(true);
    expect(table.classList.contains("table-fixed")).toBe(true);
    expect(table.classList.contains("min-w-full")).toBe(false);

    for (const column of longColumns) {
      const labelEl = screen.getByText(column);
      expect(labelEl.classList.contains("truncate")).toBe(false);
      expect(labelEl.classList.contains("whitespace-normal")).toBe(true);
      expect(labelEl.classList.contains("break-words")).toBe(true);
    }

    const headers = Array.from(container.querySelectorAll("thead th")).map(
      (th) => th.textContent?.trim()
    );
    expect(headers).toEqual([
      "Column",
      "What filtering does",
      "Required",
      "Hidden",
      "Label",
    ]);
  });

  it("wires required, hidden, and label callbacks for non-data columns", () => {
    const onToggleRequired = jest.fn();
    const onToggleHidden = jest.fn();
    const onFilterLabelChange = jest.fn();

    render(
      <DataTableFiltersTable
        table={{
          joinColumn: "site_id",
          subjectColumn: null,
          observationDetailColumns: [],
        }}
        filterableColumns={longColumns}
        dataColumns={[
          "Boat Fishing; Dive; Commercial; Active per survey mile",
        ]}
        selectedRequiredFilters={[]}
        selectedHiddenFilters={[]}
        filterLabels={{}}
        onToggleRequired={onToggleRequired}
        onToggleHidden={onToggleHidden}
        onFilterLabelChange={onFilterLabelChange}
      />
    );

    const firstRow = screen.getByText("Activity; Closure?").closest("tr")!;
    const firstRowCheckboxes = within(firstRow).getAllByRole("checkbox");
    fireEvent.click(firstRowCheckboxes[0]);
    expect(onToggleRequired).toHaveBeenCalledWith("Activity; Closure?");

    fireEvent.click(firstRowCheckboxes[1]);
    expect(onToggleHidden).toHaveBeenCalledWith("Activity; Closure?");

    const input = screen.getByPlaceholderText("Activity; Closure?");
    fireEvent.change(input, { target: { value: "Closure?" } });
    expect(onFilterLabelChange).toHaveBeenCalledWith(
      "Activity; Closure?",
      "Closure?"
    );

    const mapValueRow = screen
      .getByText("Boat Fishing; Dive; Commercial; Active per survey mile")
      .closest("tr")!;
    const mapValueHideCheckbox = within(mapValueRow).getByRole(
      "checkbox"
    ) as HTMLInputElement;
    expect(mapValueHideCheckbox.checked).toBe(true);
    expect(mapValueHideCheckbox.disabled).toBe(true);
  });
});
