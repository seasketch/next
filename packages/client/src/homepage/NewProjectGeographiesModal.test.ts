/* eslint-disable i18next/no-literal-string */
import {
  buildCreateProjectGeographiesForEEZs,
  defaultProjectGeographyConfig,
  geographyNameWithRegions,
} from "./NewProjectGeographiesModal";

const layerNames = {
  exclusiveEconomicZone: "Exclusive Economic Zone",
  territorialSeas: "Territorial Seas",
  offshore: "Offshore",
};

test("geography names include the selected country or region", () => {
  expect(
    geographyNameWithRegions("Exclusive Economic Zone", [{ label: "Samoa" }])
  ).toBe("Exclusive Economic Zone: Samoa");
  expect(
    geographyNameWithRegions("Exclusive Economic Zone", [
      { label: "Gilbert Islands (Kiribati)" },
      { label: "Line Group (Kiribati)" },
    ])
  ).toBe(
    "Exclusive Economic Zone: Gilbert Islands (Kiribati), Line Group (Kiribati)"
  );
  expect(geographyNameWithRegions("Exclusive Economic Zone", [])).toBe(
    "Exclusive Economic Zone"
  );
});

test("create-project EEZ geographies are named with the selected region", () => {
  const geographies = buildCreateProjectGeographiesForEEZs(
    [
      {
        value: 8445,
        label: "Samoa",
        data: { MRGID_EEZ: 8445 },
      },
    ],
    defaultProjectGeographyConfig(),
    layerNames
  );

  expect(geographies).toHaveLength(1);
  expect(geographies[0].name).toBe("Exclusive Economic Zone: Samoa");
});

test("create-project split geographies keep the country on each zone", () => {
  const geographies = buildCreateProjectGeographiesForEEZs(
    [
      {
        value: 8445,
        label: "Samoa",
        data: { MRGID_EEZ: 8445 },
      },
    ],
    {
      ...defaultProjectGeographyConfig(),
      territorialSeaHandling: "split",
    },
    layerNames
  );

  expect(geographies.map((geography) => geography.name)).toEqual([
    "Exclusive Economic Zone: Samoa",
    "Territorial Seas: Samoa",
    "Offshore: Samoa",
  ]);
});
