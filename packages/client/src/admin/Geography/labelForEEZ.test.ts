/* eslint-disable i18next/no-literal-string */
import { labelForEEZ } from "./CreateGeographyWizard";

test("uses the union name when it matches the sovereign country", () => {
  expect(labelForEEZ({ UNION: "Samoa", SOVEREIGN1: "Samoa" })).toBe("Samoa");
  expect(labelForEEZ({ UNION: "Maldives", SOVEREIGN1: "Maldives" })).toBe(
    "Maldives"
  );
});

test("includes the sovereign country when the union name is a region", () => {
  expect(
    labelForEEZ({ UNION: "Gilbert Islands", SOVEREIGN1: "Kiribati" })
  ).toBe("Gilbert Islands (Kiribati)");
  expect(labelForEEZ({ UNION: "Line Group", SOVEREIGN1: "Kiribati" })).toBe(
    "Line Group (Kiribati)"
  );
  expect(labelForEEZ({ UNION: "Phoenix Group", SOVEREIGN1: "Kiribati" })).toBe(
    "Phoenix Group (Kiribati)"
  );
  expect(labelForEEZ({ UNION: "Hawaii", SOVEREIGN1: "United States" })).toBe(
    "Hawaii (United States)"
  );
});

test("falls back to whichever name is present", () => {
  expect(labelForEEZ({ UNION: "Fiji", SOVEREIGN1: "" })).toBe("Fiji");
  expect(labelForEEZ({ UNION: "", SOVEREIGN1: "Kiribati" })).toBe("Kiribati");
  expect(labelForEEZ({})).toBe("");
});

test("Kiribati region labels match a country search", () => {
  const labels = [
    labelForEEZ({ UNION: "Gilbert Islands", SOVEREIGN1: "Kiribati" }),
    labelForEEZ({ UNION: "Line Group", SOVEREIGN1: "Kiribati" }),
    labelForEEZ({ UNION: "Phoenix Group", SOVEREIGN1: "Kiribati" }),
  ];
  expect(labels.every((label) => label.toLowerCase().includes("kiribati"))).toBe(
    true
  );
});
