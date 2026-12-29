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

export function localizedLegendLabel(
  fallback: string,
  record: TranslatableLegendRecord | null | undefined,
  propName: "title" | "name",
  getTranslatedProp: (
    propName: string,
    record: TranslatableLegendRecord
  ) => string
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
  const translated = getTranslatedProp(propName, {
    title: typeof record.title === "string" ? record.title : undefined,
    name: typeof record.name === "string" ? record.name : undefined,
    translatedProps: record.translatedProps,
    [propName]: defaultValue,
  });
  return translated || fallback;
}
