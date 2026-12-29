/* eslint-disable i18next/no-literal-string */
import {
  isTranslatedProps,
  localizedLegendLabel,
} from "./legendItemLabel";

function getTranslatedProp(
  propName: string,
  record?: { title?: string; name?: string; translatedProps: unknown }
) {
  if (!record) {
    return "";
  }
  const translatedProps = record.translatedProps;
  if (!isTranslatedProps(translatedProps)) {
    const fallback = record[propName as "title" | "name"];
    return typeof fallback === "string" ? fallback : "";
  }
  const langProps = translatedProps.sm;
  if (
    isTranslatedProps(langProps) &&
    propName in langProps &&
    typeof langProps[propName] === "string" &&
    (langProps[propName] as string).length > 0
  ) {
    return langProps[propName] as string;
  }
  const fallback = record[propName as "title" | "name"];
  return typeof fallback === "string" ? fallback : "";
}

describe("isTranslatedProps", () => {
  it("rejects null, undefined, and non-objects", () => {
    expect(isTranslatedProps(null)).toBe(false);
    expect(isTranslatedProps(undefined)).toBe(false);
    expect(isTranslatedProps("sm")).toBe(false);
    expect(isTranslatedProps(1)).toBe(false);
    expect(isTranslatedProps(["sm"])).toBe(false);
  });

  it("accepts a translations object", () => {
    expect(isTranslatedProps({ sm: { title: "Fanua" } })).toBe(true);
    expect(isTranslatedProps({})).toBe(true);
  });
});

describe("localizedLegendLabel", () => {
  it("returns the fallback when the record is missing", () => {
    expect(
      localizedLegendLabel("Land", null, "title", getTranslatedProp)
    ).toBe("Land");
    expect(
      localizedLegendLabel("Land", undefined, "title", getTranslatedProp)
    ).toBe("Land");
  });

  it("returns the fallback when translatedProps is unusable", () => {
    expect(
      localizedLegendLabel(
        "Land",
        { title: "Land", translatedProps: null },
        "title",
        getTranslatedProp
      )
    ).toBe("Land");
    expect(
      localizedLegendLabel(
        "Land",
        { title: "Land", translatedProps: "nope" },
        "title",
        getTranslatedProp
      )
    ).toBe("Land");
  });

  it("returns the translated TOC title when present", () => {
    expect(
      localizedLegendLabel(
        "Land",
        {
          title: "Land",
          translatedProps: { sm: { title: "Fanua" } },
        },
        "title",
        getTranslatedProp
      )
    ).toBe("Fanua");
  });

  it("returns the translated sketch class name when present", () => {
    expect(
      localizedLegendLabel(
        "Marine Protected Area",
        {
          name: "Marine Protected Area",
          translatedProps: { sm: { name: "Nofoaga Puipuia" } },
        },
        "name",
        getTranslatedProp
      )
    ).toBe("Nofoaga Puipuia");
  });

  it("falls back when the active language has no translation", () => {
    expect(
      localizedLegendLabel(
        "Land",
        {
          title: "Land",
          translatedProps: { es: { title: "Tierra" } },
        },
        "title",
        getTranslatedProp
      )
    ).toBe("Land");
  });
});
