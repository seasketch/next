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
  catalogCount?: number;
  catalogClassifiedCount?: number;
  rows: OrganismCatalogRow[];
};

export type OrganismPreviewConfidenceFilter = "all" | "high" | "unresolved";

export type OrganismPreviewFilter =
  | OrganismPreviewConfidenceFilter
  | "used"
  | "missingFromTaxonTable"
  | "notInDataTable";

export interface TaxonConflictingDuplicate {
  code: string;
  rowCount: number;
  /** 1-based original CSV line numbers (header = line 1, first data row = line 2). */
  csvLines: number[];
  /** Assigned role columns (or non-join columns if no roles assigned) whose values differ across rows for this code. */
  conflictingColumns: string[];
  /** True when this code appears in the Data Table's subject column. */
  usedInDataTable: boolean;
}

export interface TaxonConflictingColumnSummary {
  column: string;
  codeCount: number;
  usedCodeCount: number;
}

export interface TaxonTableMatchDiagnostics {
  dataTableDistinctCount: number;
  taxonTableDistinctCount: number;
  taxonTableRowCount: number;
  matchedCount: number;
  /** Resolved header name in the Taxonomic Table matching the configured join column. */
  joinColumn: string;
  missingFromTaxonTable: Array<{ value: string; occurrenceCount: number }>;
  missingRowCount: number;
  extraInTaxonTable: string[];
  conflictingDuplicates: TaxonConflictingDuplicate[];
  conflictingColumnsSummary: TaxonConflictingColumnSummary[];
  usedConflictingDuplicateCount: number;
}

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
  options?: { classHeaders?: string[]; preserveClassJoinColumn?: boolean }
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
  if (
    classHeaders.length > 0 ||
    (options?.preserveClassJoinColumn && classJoinColumn.length > 0)
  ) {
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
  if (
    value.catalogCount !== undefined &&
    (typeof value.catalogCount !== "number" ||
      !Number.isInteger(value.catalogCount) ||
      value.catalogCount < 0)
  ) {
    return false;
  }
  if (
    value.catalogClassifiedCount !== undefined &&
    (typeof value.catalogClassifiedCount !== "number" ||
      !Number.isInteger(value.catalogClassifiedCount) ||
      value.catalogClassifiedCount < 0)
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

function buildJoinedRow(options: {
  value: string;
  occurrenceCount: number;
  inDataTable: boolean;
  classRow: Record<string, unknown> | undefined;
  config: DataTableOrganismConfig;
}): OrganismCatalogRow {
  const { value, occurrenceCount, inDataTable, classRow, config } = options;
  const scientificFromRole = firstRoleText(classRow, config, "scientificName");
  const genusFromRole = taxonPart(firstRoleText(classRow, config, "genus"));
  const species = taxonPart(firstRoleText(classRow, config, "species"));
  const suppliedScientific =
    scientificFromRole ||
    (genusFromRole
      ? species
        ? `${genusFromRole} ${species}`
        : genusFromRole
      : null);
  const scientific =
    suppliedScientific ||
    (config.valueKind === "scientificName" ? value : null);
  const genus = genusFromRole || genusFromOrganismName(scientific);
  const suppliedCommon = firstRoleText(classRow, config, "commonName");
  const commonName =
    suppliedCommon || (config.valueKind === "commonName" ? value : null);
  let wormsAphiaId: number | null = null;
  if (classRow) {
    for (const column of columnsWithRole(config.roles, "wormsAphiaId")) {
      const id = cellInt(cellFromRow(classRow, column));
      if (id) {
        wormsAphiaId = id;
        break;
      }
    }
  }
  const description =
    allRoleTexts(classRow, config, "description").join(" ") || null;
  const commonNames = uniqueStrings([
    commonName,
    ...allRoleTexts(classRow, config, "commonName"),
  ]);
  const row: OrganismCatalogRow = {
    value,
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
    occurrence_count: occurrenceCount,
    confidence: "unresolved",
    in_data_table: inDataTable,
    in_taxon_table: Boolean(classRow),
    supplied_scientific_name: suppliedScientific,
    supplied_common_name: suppliedCommon,
  };
  row.search_text = buildOrganismSearchText(row);
  return row;
}

/** Class-table / identity-column join only. Does not call taxonomy APIs. */
export function joinOrganismCatalogRows(options: {
  values: Array<{ value: string; occurrenceCount: number }>;
  classRows?: Array<Record<string, unknown>>;
  config: DataTableOrganismConfig;
  includeExtraClassRows?: boolean;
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
  const seenKeys = new Set<string>();
  const rows: OrganismCatalogRow[] = options.values.map((item) => {
    seenKeys.add(item.value.trim().toLowerCase());
    const classRow = classRowForValue(item.value, classRows, joinColumn);
    return buildJoinedRow({
      value: item.value,
      occurrenceCount: item.occurrenceCount,
      inDataTable: true,
      classRow,
      config: options.config,
    });
  });

  if (options.includeExtraClassRows && joinColumn) {
    const extraSeen = new Set<string>();
    const extras: OrganismCatalogRow[] = [];
    for (const classRow of classRows) {
      const code = cellText(cellFromRow(classRow, joinColumn));
      if (!code) continue;
      const key = code.toLowerCase();
      if (seenKeys.has(key) || extraSeen.has(key)) continue;
      extraSeen.add(key);
      extras.push(
        buildJoinedRow({
          value: code,
          occurrenceCount: 0,
          inDataTable: false,
          classRow,
          config: options.config,
        })
      );
    }
    extras.sort((a, b) =>
      a.value.localeCompare(b.value, undefined, { numeric: true })
    );
    rows.push(...extras);
  }

  return rows;
}

/**
 * Compute live matching diagnostics between the Data Table's distinct subject
 * values and an uploaded Taxonomic Table CSV.
 */
export function computeTaxonTableMatchDiagnostics(options: {
  distinctValues: Array<{ value: string; occurrenceCount: number }>;
  classRows: Array<Record<string, string>>;
  joinColumn: string;
  roles: OrganismRoles;
}): TaxonTableMatchDiagnostics | null {
  const { distinctValues, classRows, joinColumn, roles } = options;
  if (!joinColumn || classRows.length === 0) return null;

  const headers = classRows[0] ? Object.keys(classRows[0]) : [];
  const actualJoin = headers.find(
    (h) => h.toLowerCase() === joinColumn.toLowerCase()
  );
  if (!actualJoin) return null;

  const compareCols = headers.filter(
    (h) => h !== actualJoin && rolesForColumn(roles, h).length > 0
  );
  const sigCols =
    compareCols.length > 0
      ? compareCols
      : headers.filter((h) => h !== actualJoin);

  const byKey = new Map<
    string,
    {
      code: string;
      count: number;
      csvLines: number[];
      valueSets: Map<string, Set<string>>;
    }
  >();
  for (let i = 0; i < classRows.length; i++) {
    const row = classRows[i];
    const code = cellText(cellFromRow(row, actualJoin));
    if (!code) continue;
    const key = code.toLowerCase();
    const csvLine = i + 2;
    let entry = byKey.get(key);
    if (!entry) {
      const valueSets = new Map<string, Set<string>>();
      for (const col of sigCols) {
        const norm = (cellText(cellFromRow(row, col)) || "").toLowerCase();
        valueSets.set(col, new Set([norm]));
      }
      entry = { code, count: 1, csvLines: [csvLine], valueSets };
      byKey.set(key, entry);
    } else {
      entry.count += 1;
      entry.csvLines.push(csvLine);
      for (const col of sigCols) {
        const norm = (cellText(cellFromRow(row, col)) || "").toLowerCase();
        entry.valueSets.get(col)!.add(norm);
      }
    }
  }

  const dataKeys = new Set<string>();
  let matchedCount = 0;
  let missingRowCount = 0;
  const missingFromTaxonTable: Array<{ value: string; occurrenceCount: number }> =
    [];
  for (const item of distinctValues) {
    const trimmed = item.value.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    dataKeys.add(key);
    if (byKey.has(key)) {
      matchedCount += 1;
    } else {
      missingFromTaxonTable.push(item);
      missingRowCount += item.occurrenceCount;
    }
  }
  missingFromTaxonTable.sort(
    (a, b) =>
      b.occurrenceCount - a.occurrenceCount ||
      a.value.localeCompare(b.value, undefined, { numeric: true })
  );

  const extraInTaxonTable: string[] = [];
  const conflictingDuplicates: TaxonConflictingDuplicate[] = [];
  const columnCounts = new Map<
    string,
    { codeCount: number; usedCodeCount: number }
  >();
  let usedConflictingDuplicateCount = 0;

  for (const [key, entry] of byKey.entries()) {
    const usedInDataTable = dataKeys.has(key);
    if (!usedInDataTable) {
      extraInTaxonTable.push(entry.code);
    }
    if (entry.count > 1) {
      const conflictingColumns: string[] = [];
      for (const col of sigCols) {
        const values = entry.valueSets.get(col);
        if (values && values.size > 1) {
          conflictingColumns.push(col);
          const colStat = columnCounts.get(col);
          if (colStat) {
            colStat.codeCount += 1;
            if (usedInDataTable) colStat.usedCodeCount += 1;
          } else {
            columnCounts.set(col, {
              codeCount: 1,
              usedCodeCount: usedInDataTable ? 1 : 0,
            });
          }
        }
      }
      if (conflictingColumns.length > 0) {
        if (usedInDataTable) usedConflictingDuplicateCount += 1;
        conflictingDuplicates.push({
          code: entry.code,
          rowCount: entry.count,
          csvLines: entry.csvLines,
          conflictingColumns,
          usedInDataTable,
        });
      }
    }
  }
  extraInTaxonTable.sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true })
  );
  conflictingDuplicates.sort(
    (a, b) =>
      Number(b.usedInDataTable) - Number(a.usedInDataTable) ||
      a.code.localeCompare(b.code, undefined, { numeric: true })
  );

  const conflictingColumnsSummary: TaxonConflictingColumnSummary[] = Array.from(
    columnCounts.entries()
  )
    .map(([column, counts]) => ({
      column,
      codeCount: counts.codeCount,
      usedCodeCount: counts.usedCodeCount,
    }))
    .sort(
      (a, b) =>
        b.codeCount - a.codeCount ||
        a.column.localeCompare(b.column, undefined, { numeric: true })
    );

  return {
    dataTableDistinctCount: dataKeys.size,
    taxonTableDistinctCount: byKey.size,
    taxonTableRowCount: classRows.length,
    matchedCount,
    joinColumn: actualJoin,
    missingFromTaxonTable,
    missingRowCount,
    extraInTaxonTable,
    conflictingDuplicates,
    conflictingColumnsSummary,
    usedConflictingDuplicateCount,
  };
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
    row.supplied_scientific_name,
    row.supplied_common_name,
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
  filter: OrganismPreviewFilter = "all"
): OrganismCatalogRow[] {
  const needle =
    typeof query === "string" ? query.trim().toLowerCase() : "";
  return rows.filter((row) => {
    if (filter === "used" && row.in_data_table === false) {
      return false;
    }
    if (filter === "high" && row.confidence !== "high") {
      return false;
    }
    if (filter === "unresolved" && row.confidence === "high") {
      return false;
    }
    if (
      filter === "missingFromTaxonTable" &&
      (row.in_data_table === false || row.in_taxon_table !== false)
    ) {
      return false;
    }
    if (filter === "notInDataTable" && row.in_data_table !== false) {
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
    message === "downloading source parquet" ||
    message === "reading distinct subjects"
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
  if (
    message === "writing catalog" ||
    message === "committing v2 revision" ||
    message === "uploading taxonomy catalog" ||
    message === "committing taxonomy revision"
  ) {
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
