import { fireEvent, render, screen, within } from "@testing-library/react";
import {
  AuthoringCoverageSummary,
  AuthoringSubjectCoverageEntry,
} from "@seasketch/data-tables";
import SpeciesChecklistPanel from "./SpeciesChecklistPanel";
import { subjectCoverage } from "./subjectCoverage";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, args: Record<string, string>) =>
      key.replace(/\{\{(\w+)\}\}/g, (_, name) => args[name]),
  }),
}));

const entry: AuthoringSubjectCoverageEntry = {
  subject: "Selenium",
  surveyedEvents: 80,
  surveyedEventShare: 0.8,
  observedEvents: 4,
  surveyedSites: 37,
  observedSites: 1,
  surveyedSpan: { min: 33, max: 40 },
  observedSpan: { min: 33, max: 33 },
};

function preview(subjectSummaries = [entry]) {
  return {
    coverage: {
      zeroPopulationMode: "any_missing_subjects",
      withinReplicateOp: "sum",
      explicitZeroRowCount: 0,
      negativeRowCount: 4,
      distinctSubjects: subjectSummaries.length,
      subjectSummaries,
    },
    funnel: { events: 100, replicates: 90, foldedZeroRows: 0 },
    siteMatrix: {
      orientation: "north-south",
      sites: [33, 40].map((lat) => ({
        lat,
        matchedInOverlay: true,
        totalEvents: 1,
      })),
    },
  } as AuthoringCoverageSummary;
}

const props = {
  unit: "visit",
  units: "visits",
  subjectColumn: "ANALYTE",
  subjectNoun: "subject",
  subjectsNoun: "subjects",
};

test("dynamic zeros never supply spatial evidence or count blank-only events", () => {
  const summary = preview();
  expect(subjectCoverage(summary).rows[0]).toMatchObject({
    fileSites: null,
    fileSpan: null,
    span: entry.observedSpan,
    sites: 1,
    eligible: 80,
    excluded: 20,
    recorded: 4,
    remainder: 76,
    share: 0.05,
  });
  render(<SpeciesChecklistPanel {...props} summary={summary} />);
  expect(screen.getByText("100 events across 90 visits")).toBeTruthy();
  expect(screen.getByText("Assumed 0")).toBeTruthy();
  expect(screen.getByText("Nonzero")).toBeTruthy();
  expect(screen.getByText("5%")).toBeTruthy();
  expect(screen.queryByText("37")).toBeNull();
  expect(screen.getByRole("img").children).toHaveLength(1);
});

test("combines folded and missing zeros without attributing them to the file", () => {
  const summary = preview();
  summary.coverage.explicitZeroRowCount = summary.funnel.foldedZeroRows = 76;
  const { rerender } = render(
    <SpeciesChecklistPanel {...props} summary={summary} />
  );
  expect(screen.getByText("As zero")).toBeTruthy();
  expect(screen.getByText(/written and assumed zeros/)).toBeTruthy();
  const explicit = {
    ...summary,
    coverage: {
      ...summary.coverage,
      zeroPopulationMode: "filtered_subjects_only" as const,
    },
  };
  rerender(<SpeciesChecklistPanel {...props} summary={explicit} />);
  expect(screen.getByText("Zero only")).toBeTruthy();
  expect(screen.getByRole("img").children).toHaveLength(2);
  expect(screen.getByText(/\/ 37/)).toBeTruthy();
});

test("retained zeros are not labeled nonzero for means or mixed zero/null rows", () => {
  const summary = preview();
  summary.coverage.explicitZeroRowCount = 1;
  const { rerender } = render(
    <SpeciesChecklistPanel {...props} summary={summary} />
  );
  expect(screen.getByText("Retained")).toBeTruthy();
  expect(screen.queryByText("Nonzero")).toBeNull();
  const mean = {
    ...summary,
    coverage: { ...summary.coverage, withinReplicateOp: "mean" as const },
  };
  rerender(<SpeciesChecklistPanel {...props} summary={mean} />);
  expect(screen.getByText("Measured")).toBeTruthy();
  expect(screen.getByText("Missing")).toBeTruthy();
  expect(screen.queryByText("Assumed 0")).toBeNull();
});

test("file-only means show the share of all events with data, not a detection rate", () => {
  const summary = preview([
    {
      ...entry,
      surveyedEvents: 4,
      surveyedSites: 1,
      surveyedSpan: entry.observedSpan,
    },
  ]);
  summary.coverage.zeroPopulationMode = "filtered_subjects_only";
  summary.coverage.withinReplicateOp = "mean";
  summary.coverage.explicitZeroRowCount = 1;
  render(<SpeciesChecklistPanel {...props} summary={summary} />);
  expect(screen.getByText("Included %")).toBeTruthy();
  expect(screen.getByText("4%")).toBeTruthy();
  expect(screen.getByText("96")).toBeTruthy();
  expect(screen.queryByText("Nonzero")).toBeNull();
});

test("separates no sample from zero-only values and preserves the exact code for actions", () => {
  const none = {
    ...entry,
    observedEvents: 0,
    observedSites: 0,
    observedSpan: null,
  };
  const summary = preview([
    entry,
    { ...none, subject: "None!" },
    { ...none, subject: "Blank", surveyedEvents: 0 },
  ]);
  const mark = jest.fn();
  const exclude = jest.fn();
  render(
    <SpeciesChecklistPanel
      {...props}
      summary={summary}
      onMarkAsNothingSeenCode={mark}
      onLeaveOutSpecies={exclude}
    />
  );
  expect(screen.getAllByRole("rowheader").map((el) => el.textContent)).toEqual([
    "Selenium",
    "Blank",
    "None!",
  ]);
  expect(
    within(screen.getAllByRole("row")[2]).getByText("—", {
      selector: "td:nth-child(5)",
    })
  ).toBeTruthy();
  fireEvent.click(screen.getByText("Selenium"));
  expect(screen.queryByText(/nothing seen/)).toBeNull();
  fireEvent.click(screen.getByText("Exclude all matching rows"));
  expect(exclude).toHaveBeenCalledWith("Selenium");
  fireEvent.click(screen.getByText("No nonzero values"));
  expect(screen.queryByText("Blank")).toBeNull();
  fireEvent.click(screen.getByText("None!"));
  expect(mark).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText(/nothing seen/));
  expect(mark).toHaveBeenCalledWith("None!");
});

test("enriches only matching values and keeps the original code for edits", () => {
  const taxon = {
    value: "PISGIG",
    scientific_name: "Pisaster giganteus",
    common_name: "Giant Spined Star",
    common_names: ["Giant Sea Star"],
    genus: "Pisaster",
    family: "Asteriidae",
    ancestor_names: ["Asteroidea"],
    description: null,
    inat_taxon_id: null,
    worms_aphia_id: 240758,
    search_text: "",
    occurrence_count: 10885,
    confidence: "high" as const,
  };
  const exclude = jest.fn();
  render(
    <SpeciesChecklistPanel
      {...props}
      catalog={
        new Map([
          ["PISGIG", taxon],
          ["UNUSED", { ...taxon, value: "UNUSED" }],
        ])
      }
      summary={preview([
        { ...entry, subject: "PISGIG" },
        { ...entry, subject: "Other" },
      ])}
      onLeaveOutSpecies={exclude}
    />
  );
  expect(screen.getByText("Other")).toBeTruthy();
  expect(screen.queryByText("UNUSED")).toBeNull();
  fireEvent.click(screen.getByText("Subject"));
  expect(screen.getAllByRole("rowheader")[0].textContent).toContain(
    "Giant Spined Star"
  );
  for (const value of [
    "PISGIG",
    "giant sea star",
    "Pisaster giganteus",
    "Asteroidea",
  ]) {
    fireEvent.change(screen.getByRole("searchbox"), { target: { value } });
    expect(screen.getAllByRole("rowheader")).toHaveLength(1);
    expect(screen.getByText("PISGIG")).toBeTruthy();
    expect(screen.getByText("Pisaster giganteus")).toBeTruthy();
  }
  fireEvent.click(screen.getByText("Giant Spined Star"));
  expect(screen.getByRole("link", { name: "WoRMS 240758" })).toBeTruthy();
  expect(screen.queryByText("10,885 rows")).toBeNull();
  fireEvent.click(screen.getByText("Exclude all matching rows"));
  expect(exclude).toHaveBeenCalledWith("PISGIG");
});

test("shows one continuous list and returns to the top on sort or search", () => {
  const summary = preview(
    Array.from({ length: 325 }, (_, i) => ({
      ...entry,
      subject: "Code " + (i + 1),
    }))
  );
  render(<SpeciesChecklistPanel {...props} summary={summary} />);
  const list = screen.getByRole("region");
  list.scrollTop = 300;
  fireEvent.click(screen.getByText("Subject"));
  expect(list.scrollTop).toBe(0);
  const rows = list.querySelectorAll("tbody th");
  expect(rows).toHaveLength(325);
  expect(rows[1].textContent).toBe("Code 2");
  expect(rows[324].textContent).toBe("Code 325");
  expect(screen.queryByRole("combobox")).toBeNull();
  list.scrollTop = 600;
  fireEvent.change(screen.getByRole("searchbox"), {
    target: { value: " code 20 " },
  });
  expect(screen.getByText("Code 20")).toBeTruthy();
  expect(list.scrollTop).toBe(0);
  expect(screen.getAllByRole("rowheader")).toHaveLength(11);
  expect(screen.getByRole("status").textContent).toBe(
    "11 of 325 subjects in ANALYTE"
  );
});
