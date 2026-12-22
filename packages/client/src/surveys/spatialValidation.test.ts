/* eslint-disable i18next/no-literal-string */
import {
  FieldRuleOperator,
  FormLogicOperator,
} from "../generated/graphql";
import {
  canAdvanceFormElement,
  findFirstIncompleteRequiredSpatialElement,
  hasSavedSpatialFeatures,
} from "./spatialValidation";

const pointFeature = (id = "pt-1", properties: Record<string, any> = {}) => ({
  type: "Feature" as const,
  id,
  properties,
  geometry: {
    type: "Point" as const,
    coordinates: [168.3, -17.7],
  },
});

const polygonFeature = (id = "poly-1", properties: Record<string, any> = {}) => ({
  type: "Feature" as const,
  id,
  properties,
  geometry: {
    type: "Polygon" as const,
    coordinates: [
      [
        [168.0, -17.5],
        [168.1, -17.5],
        [168.1, -17.6],
        [168.0, -17.6],
        [168.0, -17.5],
      ],
    ],
  },
});

describe("hasSavedSpatialFeatures", () => {
  it("returns false for null, undefined, non-objects, and empty collections", () => {
    expect(hasSavedSpatialFeatures("MultiSpatialInput", null)).toBe(false);
    expect(hasSavedSpatialFeatures("MultiSpatialInput", undefined)).toBe(false);
    expect(hasSavedSpatialFeatures("MultiSpatialInput", "shapes")).toBe(false);
    expect(hasSavedSpatialFeatures("MultiSpatialInput", 123)).toBe(false);
    expect(hasSavedSpatialFeatures("MultiSpatialInput", {})).toBe(false);
    expect(
      hasSavedSpatialFeatures("MultiSpatialInput", { collection: null })
    ).toBe(false);
    expect(
      hasSavedSpatialFeatures("MultiSpatialInput", {
        collection: { type: "FeatureCollection", features: [] },
      })
    ).toBe(false);
  });

  it("rejects features with missing or empty geometry", () => {
    expect(
      hasSavedSpatialFeatures("MultiSpatialInput", {
        collection: {
          type: "FeatureCollection",
          features: [{ type: "Feature", properties: {}, geometry: null }],
        },
      })
    ).toBe(false);
    expect(
      hasSavedSpatialFeatures("MultiSpatialInput", {
        collection: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              properties: {},
              geometry: { type: "Polygon", coordinates: [] },
            },
          ],
        },
      })
    ).toBe(false);
  });

  it("returns true for MultiSpatialInput with at least one valid saved feature", () => {
    expect(
      hasSavedSpatialFeatures("MultiSpatialInput", {
        collection: {
          type: "FeatureCollection",
          features: [pointFeature()],
        },
      })
    ).toBe(true);
    expect(
      hasSavedSpatialFeatures("MultiSpatialInput", {
        collection: {
          type: "FeatureCollection",
          features: [polygonFeature()],
        },
      })
    ).toBe(true);
  });

  it("checks every selected sector for SpatialAccessPriority", () => {
    expect(
      hasSavedSpatialFeatures("SpatialAccessPriority", {
        sectors: [],
        collection: {
          type: "FeatureCollection",
          features: [polygonFeature("p1", { sector: "fishing" })],
        },
      })
    ).toBe(false);

    expect(
      hasSavedSpatialFeatures("SpatialAccessPriority", {
        sectors: ["fishing", "diving"],
        collection: {
          type: "FeatureCollection",
          features: [polygonFeature("p1", { sector: "fishing" })],
        },
      })
    ).toBe(false);

    expect(
      hasSavedSpatialFeatures("SpatialAccessPriority", {
        sectors: ["fishing", "diving"],
        collection: {
          type: "FeatureCollection",
          features: [
            polygonFeature("p1", { sector: "fishing" }),
            polygonFeature("p2", { sector: "diving" }),
          ],
        },
      })
    ).toBe(true);
  });
});

describe("canAdvanceFormElement", () => {
  it("blocks advancing from a required MultiSpatialInput without saved shapes even if errors is false", () => {
    const el = { isRequired: true, typeId: "MultiSpatialInput" };
    expect(canAdvanceFormElement(el, undefined)).toBe(false);
    expect(
      canAdvanceFormElement(el, {
        value: { collection: { type: "FeatureCollection", features: [] } },
        errors: false,
      })
    ).toBe(false);
    expect(
      canAdvanceFormElement(el, {
        value: { collection: { type: "FeatureCollection", features: [] } },
        errors: true,
      })
    ).toBe(false);
  });

  it("allows advancing from a required MultiSpatialInput once at least one shape is saved", () => {
    const el = { isRequired: true, typeId: "MultiSpatialInput" };
    expect(
      canAdvanceFormElement(el, {
        value: {
          collection: {
            type: "FeatureCollection",
            features: [pointFeature()],
          },
        },
        errors: false,
      })
    ).toBe(true);
    expect(
      canAdvanceFormElement(el, {
        value: {
          collection: {
            type: "FeatureCollection",
            features: [pointFeature()],
          },
        },
        errors: true,
      })
    ).toBe(false);
  });

  it("allows advancing from an optional MultiSpatialInput with zero shapes", () => {
    const el = { isRequired: false, typeId: "MultiSpatialInput" };
    expect(
      canAdvanceFormElement(el, {
        value: { collection: { type: "FeatureCollection", features: [] } },
        errors: false,
      })
    ).toBe(true);
  });

  it("blocks advancing from a required SpatialAccessPriority until every sector has a saved shape", () => {
    const el = { isRequired: true, typeId: "SpatialAccessPriority" };
    expect(
      canAdvanceFormElement(el, {
        value: {
          sectors: ["fishing"],
          collection: { type: "FeatureCollection", features: [] },
        },
        errors: false,
      })
    ).toBe(false);
    expect(
      canAdvanceFormElement(el, {
        value: {
          sectors: ["fishing"],
          collection: {
            type: "FeatureCollection",
            features: [polygonFeature("p1", { sector: "fishing" })],
          },
        },
        errors: false,
      })
    ).toBe(true);
  });

  it("preserves standard required/optional validation for non-spatial inputs", () => {
    expect(
      canAdvanceFormElement({ isRequired: true, typeId: "ShortText" }, undefined)
    ).toBe(false);
    expect(
      canAdvanceFormElement(
        { isRequired: true, typeId: "ShortText" },
        { value: "hello", errors: false }
      )
    ).toBe(true);
    expect(
      canAdvanceFormElement(
        { isRequired: false, typeId: "ShortText" },
        undefined
      )
    ).toBe(true);
  });
});

describe("findFirstIncompleteRequiredSpatialElement", () => {
  const baseElements = [
    { id: 1, typeId: "WelcomeMessage", isInput: false, isRequired: false },
    { id: 2, typeId: "YesNo", isInput: true, isRequired: true },
    { id: 3, typeId: "MultiSpatialInput", isInput: true, isRequired: true },
    { id: 4, typeId: "ShortText", isInput: true, isRequired: false },
    { id: 5, typeId: "SaveScreen", isInput: false, isRequired: false },
    { id: 6, typeId: "ThankYou", isInput: false, isRequired: false },
  ].map((el) => ({ ...el, jumpToId: null, componentSettings: {} }));

  it("returns the required MultiSpatialInput when no shapes are saved", () => {
    const missing = findFirstIncompleteRequiredSpatialElement(
      baseElements,
      [],
      {
        2: { value: true, errors: false },
        3: {
          value: { collection: { type: "FeatureCollection", features: [] } },
          errors: true,
        },
      }
    );
    expect(missing?.id).toBe(3);
  });

  it("returns null once at least one shape is saved", () => {
    const missing = findFirstIncompleteRequiredSpatialElement(
      baseElements,
      [],
      {
        2: { value: true, errors: false },
        3: {
          value: {
            collection: {
              type: "FeatureCollection",
              features: [pointFeature()],
            },
          },
          errors: false,
        },
      }
    );
    expect(missing).toBeNull();
  });

  it("returns null when the required MultiSpatialInput was skipped by logic rules", () => {
    const skipRule = {
      formElementId: 2,
      jumpToId: 4,
      position: 1,
      booleanOperator: FormLogicOperator.Or,
      conditions: [
        {
          subjectId: 2,
          operator: FieldRuleOperator.Equal,
          value: false,
        },
      ],
    };
    const missing = findFirstIncompleteRequiredSpatialElement(
      baseElements,
      [skipRule],
      {
        2: { value: false, errors: false },
      }
    );
    expect(missing).toBeNull();
  });
});
