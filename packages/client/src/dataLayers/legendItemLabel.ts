export function isTranslatedProps(
  value: unknown
): value is { [lang: string]: unknown } {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export type TranslatableLegendRecord = {
  title?: unknown;
  name?: unknown;
  translatedProps?: unknown;
};

type TranslatedPropLookup = {
  title?: string;
  name?: string;
  translatedProps: unknown;
};

export function localizedLegendLabel(
  fallback: string,
  record: TranslatableLegendRecord | null | undefined,
  propName: "title" | "name",
  getTranslatedProp: (propName: string, record?: TranslatedPropLookup) => string
): string {
  if (!record || !isTranslatedProps(record.translatedProps)) {
    return fallback;
  }
  const defaultValue =
    propName === "title" && typeof record.title === "string"
      ? record.title
      : propName === "name" && typeof record.name === "string"
      ? record.name
      : fallback;
  const lookup: TranslatedPropLookup = {
    translatedProps: record.translatedProps,
  };
  if (propName === "title") {
    lookup.title = defaultValue;
  } else {
    lookup.name = defaultValue;
  }
  const translated = getTranslatedProp(propName, lookup);
  return translated || fallback;
}
