import {
  DataTableOrganismConfig,
  DataTablesColumnStats,
  GeostatsAttribute,
  ORGANISM_COLUMN_ROLES,
  OrganismCatalogRow,
  OrganismColumnRole,
  OrganismInfo,
  OrganismRoles,
  OrganismValueKind,
  buildOrganismSearchText,
  columnsWithRole,
  genusFromOrganismName,
  isOrganismCatalogRow,
  isOrganismInfo,
  isOrganismRoles,
  isOrganismValueKind,
  rolesForColumn,
  suggestOrganismColumnRoles,
  suggestOrganismIdentityColumn,
  uniqueStrings,
} from "@seasketch/geostats-types";

export type OrganismEditorFormState = {
  column: string;
  valueKind: OrganismValueKind;
  roles: OrganismRoles;
  classJoinColumn: string;
};

export type OrganismPreviewPayload = {
  column: string;
  /** @deprecated Legacy field tolerated on older preview payloads. */
  includeLowConfidenceMatches?: boolean;
  valueCount: number;
  classifiedCount: number;
  rows: OrganismCatalogRow[];
};

export type OrganismPreviewConfidenceFilter = "all" | "high" | "unresolved";

export function emptyOrganismForm(): OrganismEditorFormState {
  return {
    column: "",
    valueKind: "code",
    roles: {},
    classJoinColumn: "",
  };
}

export function formStateFromOrganism(
  organism: unknown
): OrganismEditorFormState {
  if (!isOrganismInfo(organism)) {
    return emptyOrganismForm();
  }
  return {
    column: organism.column,
    valueKind: organism.valueKind,
    roles: { ...organism.roles },
    classJoinColumn:
      typeof organism.classJoinColumn === "string"
        ? organism.classJoinColumn
        : "",
  };
}

export function configFromForm(
  form: OrganismEditorFormState,
  options?: { classHeaders?: string[] }
): DataTableOrganismConfig | null {
  if (!form.column.trim() || !isOrganismValueKind(form.valueKind)) {
    return null;
  }
  if (!isOrganismRoles(form.roles)) {
    return null;
  }
  const classHeaders = Array.isArray(options?.classHeaders)
    ? options.classHeaders
    : [];
  const classJoinColumn = form.classJoinColumn.trim();
  if (classHeaders.length > 0) {
    if (!classJoinColumn || classHeaders.indexOf(classJoinColumn) === -1) {
      return null;
    }
  }
  const config: DataTableOrganismConfig = {
    column: form.column.trim(),
    valueKind: form.valueKind,
    roles: form.roles,
  };
  if (classHeaders.length > 0) {
    config.classJoinColumn = classJoinColumn;
  }
  return config;
}

export function suggestValueKindForColumn(
  column: string
): OrganismValueKind {
  const hint = suggestOrganismIdentityColumn([column]);
  return hint?.valueKind || "mixed";
}

export function rolesForEnrichment(
  columnNames: unknown,
  identityColumn: string,
  valueKind: OrganismValueKind,
  existing?: OrganismRoles,
  table?: "source" | "join"
): OrganismRoles {
  const names = Array.isArray(columnNames)
    ? columnNames.filter((name): name is string => typeof name === "string")
    : [];
  const roles: OrganismRoles = {
    ...suggestOrganismColumnRoles(names, table ? { table } : undefined),
  };
  if (existing) {
    for (const key of Object.keys(existing)) {
      if (names.indexOf(key) !== -1) {
        roles[key] = existing[key];
      }
    }
  }
  if (
    names.indexOf(identityColumn) !== -1 &&
    valueKind !== "mixed" &&
    rolesForColumn(roles, identityColumn).length === 0
  ) {
    roles[identityColumn] = valueKind;
  }
  return roles;
}

export function rolesForSourceAndJoinTables(
  sourceColumns: unknown,
  joinColumns: unknown,
  identityColumn: string,
  valueKind: OrganismValueKind,
  existing?: OrganismRoles
): OrganismRoles {
  return {
    ...rolesForEnrichment(
      sourceColumns,
      identityColumn,
      valueKind,
      existing,
      "source"
    ),
    ...rolesForEnrichment(
      joinColumns,
      identityColumn,
      valueKind,
      existing,
      "join"
    ),
  };
}

export function toggleOrganismRole(
  roles: OrganismRoles,
  columnName: string,
  role: OrganismColumnRole
): OrganismRoles {
  const current = rolesForColumn(roles, columnName);
  const next = current.includes(role)
    ? current.filter((item) => item !== role)
    : ORGANISM_COLUMN_ROLES.filter(
        (item) => item === role || current.includes(item)
      );
  const copy: OrganismRoles = { ...roles };
  if (next.length === 0) {
    delete copy[columnName];
  } else if (next.length === 1) {
    copy[columnName] = next[0];
  } else {
    copy[columnName] = next;
  }
  return copy;
}

export function classTableJoinColumnName(
  identityColumn: string,
  roles: OrganismRoles,
  headers: string[]
): string | null {
  const codes = columnsWithRole(roles, "code").filter((name) =>
    headers.includes(name)
  );
  if (codes[0]) return codes[0];
  if (headers.includes(identityColumn)) return identityColumn;
  const scientific = columnsWithRole(roles, "scientificName").filter((name) =>
    headers.includes(name)
  );
  if (scientific[0]) return scientific[0];
  const common = columnsWithRole(roles, "commonName").filter((name) =>
    headers.includes(name)
  );
  return common[0] || null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isOrganismPreviewPayload(
  value: unknown
): value is OrganismPreviewPayload {
  if (!isRecord(value)) return false;
  if (typeof value.column !== "string" || value.column.length === 0) {
    return false;
  }
  if (
    value.includeLowConfidenceMatches !== undefined &&
    typeof value.includeLowConfidenceMatches !== "boolean"
  ) {
    return false;
  }
  if (
    typeof value.valueCount !== "number" ||
    !Number.isInteger(value.valueCount) ||
    value.valueCount < 0
  ) {
    return false;
  }
  if (
    typeof value.classifiedCount !== "number" ||
    !Number.isInteger(value.classifiedCount) ||
    value.classifiedCount < 0
  ) {
    return false;
  }
  if (!Array.isArray(value.rows)) return false;
  return value.rows.every(isOrganismCatalogRow);
}

export function parseCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  out.push(current.trim());
  return out;
}

export function parseCsvHeaderLine(text: unknown): string[] {
  if (typeof text !== "string") return [];
  const first = text.replace(/^\uFEFF/, "").split(/\r?\n/, 1)[0] || "";
  if (!first.trim()) return [];
  const delimiter = first.includes("\t") && !first.includes(",") ? "\t" : ",";
  return parseCsvLine(first, delimiter).filter((name) => name.length > 0);
}

export function parseCsvRecords(text: unknown): {
  headers: string[];
  rows: Array<Record<string, string>>;
} {
  if (typeof text !== "string") return { headers: [], rows: [] };
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };
  const delimiter = lines[0].includes("\t") && !lines[0].includes(",") ? "\t" : ",";
  const headers = parseCsvLine(lines[0], delimiter).filter(
    (name) => name.length > 0
  );
  if (headers.length === 0) return { headers: [], rows: [] };
  const rows: Array<Record<string, string>> = [];
  for (const line of lines.slice(1)) {
    const cells = parseCsvLine(line, delimiter);
    const row: Record<string, string> = {};
    for (let i = 0; i < headers.length; i++) {
      row[headers[i]] = cells[i] || "";
    }
    rows.push(row);
  }
  return { headers, rows };
}

export async function readCsvHeaders(file: File): Promise<string[]> {
  const parsed = parseCsvRecords(await file.slice(0, 64 * 1024).text());
  return parsed.headers;
}

export async function readCsvRecords(file: File): Promise<{
  headers: string[];
  rows: Array<Record<string, string>>;
}> {
  return parseCsvRecords(await file.text());
}

const EMPTY_TAXON_PART =
  /^(na|n\/a|null|none|unknown|undetermined|spp\.?|sp\.?|-)$/i;

function cellFromRow(
  row: Record<string, unknown> | undefined,
  column: string
): unknown {
  if (!row) return undefined;
  if (Object.prototype.hasOwnProperty.call(row, column)) {
    return row[column];
  }
  const needle = column.toLowerCase();
  for (const key of Object.keys(row)) {
    if (key.toLowerCase() === needle) return row[key];
  }
  return undefined;
}

function cellText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed.length === 0 ? null : trimmed;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return String(value);
}

function taxonPart(value: string | null): string | null {
  if (!value || EMPTY_TAXON_PART.test(value)) return null;
  return value;
}

function cellInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  const text = cellText(value);
  if (!text || !/^\d+$/.test(text)) return null;
  const n = parseInt(text, 10);
  return n > 0 ? n : null;
}

function firstRoleText(
  row: Record<string, unknown> | undefined,
  config: DataTableOrganismConfig,
  role: OrganismColumnRole
): string | null {
  if (!row) return null;
  for (const column of columnsWithRole(config.roles, role)) {
    const text = cellText(cellFromRow(row, column));
    if (text) return text;
  }
  return null;
}

function allRoleTexts(
  row: Record<string, unknown> | undefined,
  config: DataTableOrganismConfig,
  role: OrganismColumnRole
): string[] {
  if (!row) return [];
  return uniqueStrings(
    columnsWithRole(config.roles, role).map((column) =>
      cellText(cellFromRow(row, column))
    )
  );
}

function classRowForValue(
  value: string,
  classRows: Array<Record<string, unknown>>,
  joinColumn: string | null
): Record<string, unknown> | undefined {
  if (!joinColumn) return undefined;
  const needle = value.trim().toLowerCase();
  return classRows.find(
    (row) => cellText(cellFromRow(row, joinColumn))?.toLowerCase() === needle
  );
}

/** Class-table / identity-column join only. Does not call taxonomy APIs. */
export function joinOrganismCatalogRows(options: {
  values: Array<{ value: string; occurrenceCount: number }>;
  classRows?: Array<Record<string, unknown>>;
  config: DataTableOrganismConfig;
}): OrganismCatalogRow[] {
  const classRows = options.classRows || [];
  const headers = classRows[0] ? Object.keys(classRows[0]) : [];
  const joinColumn =
    typeof options.config.classJoinColumn === "string"
      ? headers.find(
          (header) =>
            header.toLowerCase() === options.config.classJoinColumn!.toLowerCase()
        ) || null
      : null;
  return options.values.map((item) => {
    const classRow = classRowForValue(item.value, classRows, joinColumn);
    const scientificFromRole = firstRoleText(
      classRow,
      options.config,
      "scientificName"
    );
    const genusFromRole = taxonPart(
      firstRoleText(classRow, options.config, "genus")
    );
    const species = taxonPart(
      firstRoleText(classRow, options.config, "species")
    );
    const scientific =
      scientificFromRole ||
      (genusFromRole
        ? species
          ? `${genusFromRole} ${species}`
          : genusFromRole
        : null) ||
      (options.config.valueKind === "scientificName" ? item.value : null);
    const genus = genusFromRole || genusFromOrganismName(scientific);
    const commonName =
      firstRoleText(classRow, options.config, "commonName") ||
      (options.config.valueKind === "commonName" ? item.value : null);
    let wormsAphiaId: number | null = null;
    if (classRow) {
      for (const column of columnsWithRole(
        options.config.roles,
        "wormsAphiaId"
      )) {
        const id = cellInt(cellFromRow(classRow, column));
        if (id) {
          wormsAphiaId = id;
          break;
        }
      }
    }
    const description =
      allRoleTexts(classRow, options.config, "description").join(" ") || null;
    const commonNames = uniqueStrings([
      commonName,
      ...allRoleTexts(classRow, options.config, "commonName"),
    ]);
    const row: OrganismCatalogRow = {
      value: item.value,
      scientific_name: scientific,
      common_name: commonName,
      common_names: commonNames,
      genus,
      family: null,
      ancestor_names: [],
      description,
      inat_taxon_id: null,
      worms_aphia_id: wormsAphiaId,
      search_text: "",
      occurrence_count: item.occurrenceCount,
      confidence: "unresolved",
    };
    row.search_text = buildOrganismSearchText(row);
    return row;
  });
}

export function organismFormIsDirty(
  form: OrganismEditorFormState,
  existing: OrganismInfo | null,
  classFilePresent: boolean
): boolean {
  if (classFilePresent) return true;
  if (!existing) return Boolean(form.column);
  if (existing.column !== form.column) return true;
  if (existing.valueKind !== form.valueKind) return true;
  if ((existing.classJoinColumn || "") !== form.classJoinColumn) return true;
  return JSON.stringify(existing.roles) !== JSON.stringify(form.roles);
}

export function distinctValuesFromColumnStats(
  columnStats: DataTablesColumnStats | undefined,
  column: string
): Array<{ value: string; occurrenceCount: number }> | null {
  if (!columnStats || !column) return null;
  const attr = columnStats.columns.find((item) => item.attribute === column);
  if (!attr?.values) return null;
  const entries = Object.entries(attr.values)
    .map(([value, count]) => ({
      value,
      occurrenceCount:
        typeof count === "number" && Number.isFinite(count) ? count : 0,
    }))
    .filter((item) => item.value.trim().length > 0)
    .sort((a, b) => a.value.localeCompare(b.value, undefined, { numeric: true }));
  if (
    typeof attr.countDistinct === "number" &&
    Number.isFinite(attr.countDistinct) &&
    attr.countDistinct > entries.length
  ) {
    return null;
  }
  return entries;
}

export function parseDistinctOrganismGroups(
  payload: unknown,
  column: string
): Array<{ value: string; occurrenceCount: number }> {
  if (!isRecord(payload) || !Array.isArray(payload.groups) || !column) {
    return [];
  }
  const out: Array<{ value: string; occurrenceCount: number }> = [];
  for (const group of payload.groups) {
    if (!isRecord(group)) continue;
    const raw = group[column];
    if (raw === null || raw === undefined) continue;
    const value = String(raw).trim();
    if (!value) continue;
    const count =
      typeof group.count === "number" && Number.isFinite(group.count)
        ? group.count
        : 0;
    out.push({ value, occurrenceCount: count });
  }
  return out.sort((a, b) =>
    a.value.localeCompare(b.value, undefined, { numeric: true })
  );
}

export function organismPreviewSearchText(row: OrganismCatalogRow): string {
  return [
    row.search_text,
    row.value,
    row.scientific_name,
    row.common_name,
    ...(row.common_names || []),
    row.genus,
    row.family,
    ...(row.ancestor_names || []),
    row.description,
    row.worms_aphia_id != null ? String(row.worms_aphia_id) : "",
    row.inat_taxon_id != null ? String(row.inat_taxon_id) : "",
  ]
    .filter((part): part is string => typeof part === "string" && part.length > 0)
    .join(" ")
    .toLowerCase();
}

export function filterOrganismPreviewRows(
  rows: OrganismCatalogRow[],
  query: unknown,
  confidence: OrganismPreviewConfidenceFilter = "all"
): OrganismCatalogRow[] {
  const needle =
    typeof query === "string" ? query.trim().toLowerCase() : "";
  return rows.filter((row) => {
    if (confidence === "high" && row.confidence !== "high") {
      return false;
    }
    if (confidence === "unresolved" && row.confidence === "high") {
      return false;
    }
    if (!needle) return true;
    return organismPreviewSearchText(row).includes(needle);
  });
}

export function observationColumnNames(
  columnStats?: DataTablesColumnStats | null
): string[] {
  if (!columnStats || !Array.isArray(columnStats.columns)) return [];
  return columnStats.columns
    .map((column) => column.attribute)
    .filter(
      (name): name is string =>
        typeof name === "string" &&
        name.length > 0 &&
        !name.startsWith("_when_")
    )
    .slice()
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

export function observationAttributes(
  columnStats?: DataTablesColumnStats | null
): GeostatsAttribute[] {
  if (!columnStats || !Array.isArray(columnStats.columns)) return [];
  return columnStats.columns
    .filter(
      (column) =>
        column.attribute && !column.attribute.startsWith("_when_")
    )
    .slice()
    .sort((a, b) =>
      a.attribute.localeCompare(b.attribute, undefined, { sensitivity: "base" })
    );
}

export function sampleValuesForColumn(
  columnStats: DataTablesColumnStats | undefined,
  column: string,
  limit = 8
): string[] {
  if (!columnStats || !column) return [];
  const attr = columnStats.columns.find((item) => item.attribute === column);
  if (!attr || !attr.values) return [];
  return Object.entries(attr.values)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([value]) => value);
}

export function histogramDistinctCount(
  columnStats: DataTablesColumnStats | undefined,
  column: string
): number {
  if (!columnStats || !column) return 0;
  const attr = columnStats.columns.find((item) => item.attribute === column);
  if (!attr) return 0;
  if (
    typeof attr.countDistinct === "number" &&
    Number.isFinite(attr.countDistinct)
  ) {
    return attr.countDistinct;
  }
  return attr.values ? Object.keys(attr.values).length : 0;
}

export function organismInfoOrNull(value: unknown): OrganismInfo | null {
  return isOrganismInfo(value) ? value : null;
}

export function organismJobProgressMessage(
  message: string | null | undefined
):
  | { kind: "lookup"; phase: string; done: string; total: string }
  | { kind: "key"; key: string }
  | null {
  if (!message) return null;
  if (
    message === "downloading parquet" ||
    message === "downloading" ||
    message === "downloading source parquet"
  ) {
    return { kind: "key", key: "reading-table" };
  }
  if (
    message === "reading class table" ||
    message === "downloading taxon csv"
  ) {
    return { kind: "key", key: "reading-class" };
  }
  if (message === "normalizing taxon source") {
    return { kind: "key", key: "normalizing-class" };
  }
  if (message === "uploading taxon source") {
    return { kind: "key", key: "uploading-class" };
  }
  if (
    message === "compiling v2 artifacts" ||
    message === "uploading v2 artifacts"
  ) {
    return { kind: "key", key: "compiling-table" };
  }
  if (
    message === "loading worms snapshot" ||
    message === "enriching taxonomy sidecars"
  ) {
    return { kind: "key", key: "worms-snapshot" };
  }
  if (message === "resolving taxa") {
    return { kind: "key", key: "resolving" };
  }
  const match = /^resolving (.+?) (\d+)\/(\d+)$/.exec(message);
  if (match) {
    return {
      kind: "lookup",
      phase: match[1],
      done: match[2],
      total: match[3],
    };
  }
  if (message === "writing catalog" || message === "committing v2 revision") {
    return { kind: "key", key: "writing" };
  }
  return null;
}

export function formatOrganismLookupProgress(
  phase: string,
  done: string,
  total: string,
  t: (key: string, vars?: Record<string, string>) => string
) {
  const vars = { done, total, phase };
  if (phase === "taxa") {
    return t("Looking up taxa ({{done}}/{{total}})…", vars);
  }
  if (phase === "worms ids") {
    return t("Looking up WoRMS ids ({{done}}/{{total}})…", vars);
  }
  if (phase === "worms names") {
    return t("Matching scientific names ({{done}}/{{total}})…", vars);
  }
  if (phase === "worms details") {
    return t("Loading WoRMS classification ({{done}}/{{total}})…", vars);
  }
  if (phase === "wikidata") {
    return t("Matching iNaturalist ids ({{done}}/{{total}})…", vars);
  }
  return t("Looking up {{phase}} ({{done}}/{{total}})…", vars);
}
