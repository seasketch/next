#!/usr/bin/env node
/**
 * Executable repository invariants.
 *
 * Replaces unstructured agent-facing prose rules with fast, deterministic
 * checks run in CI (`unit-tests.yml`) and locally (`npm run check:invariants`).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ---------------------------------------------------------------------------
// 1. SQL publish/copy column sync (replaces prose rule in AGENTS.md)
// ---------------------------------------------------------------------------

/**
 * Columns intentionally omitted from publish/copy INSERT lists.
 * Generated columns (`GENERATED ALWAYS AS`) are automatically excluded.
 * Any newly added non-generated column on these tables MUST either be copied
 * by the publish/copy SQL functions or explicitly documented here.
 */
export const INTENTIONALLY_EXCLUDED_COPY_COLUMNS = {
  data_sources: {
    _publish_copy_data_source: new Set([
      "id",
      "created_at",
      "uploaded_by",
      "was_converted_from_esri_feature_layer",
      "changelog",
      "data_library_template_id",
      "data_library_metadata",
    ]),
    copy_table_of_contents_item: new Set([
      "id",
      "created_at",
      "data_library_template_id",
      "data_library_metadata",
    ]),
  },
  data_upload_outputs: {
    _publish_copy_data_source: new Set([
      "id",
      "is_custom_upload",
      "fgb_header_size",
      "num_invalid_features",
      "num_features",
      "num_repaired_features",
      "was_repaired",
      "contains_overlapping_features",
    ]),
    copy_table_of_contents_item: new Set([
      "id",
      "is_custom_upload",
      "fgb_header_size",
      "source_processing_job_key",
      "contains_overlapping_features",
    ]),
  },
  interactivity_settings: {
    _publish_copy_draft_toc_item: new Set(["id", "layers"]),
    copy_table_of_contents_item: new Set(["id"]),
  },
  data_layers: {
    _publish_copy_draft_toc_item: new Set(["id", "static_id"]),
    copy_table_of_contents_item: new Set(["id"]),
  },
  table_of_contents_items: {
    _publish_copy_draft_toc_item: new Set(["id", "data_library_template_id"]),
    // Note: enable_data_tables and data_table_join_column are copied in
    // copy_table_of_contents_item_recursive right after calling copy_table_of_contents_item.
    copy_table_of_contents_item: new Set([
      "id",
      "is_draft",
      "geoprocessing_reference_id",
      "data_library_template_id",
      "published_at",
    ]),
  },
  overlay_data_tables: {
    _publish_copy_draft_toc_item: new Set([
      "id",
      "created_at",
      "updated_at",
      "deleted_at",
      "replaced_by_id",
    ]),
    copy_table_of_contents_item_recursive: new Set([
      "id",
      "created_at",
      "updated_at",
      "deleted_at",
      "replaced_by_id",
      "stable_id",
    ]),
  },
};

function stripSqlComments(sql) {
  return sql.replace(/--[^\n]*/g, "");
}

function parseTableColumnsFromSchema(schemaSql, tableName) {
  const re = new RegExp(`CREATE TABLE public\\.${tableName} \\(([\\s\\S]*?)\\n\\);`);
  const match = schemaSql.match(re);
  if (!match) {
    throw new Error(`Could not find CREATE TABLE public.${tableName} in schema.sql`);
  }
  const cols = new Set();
  const generated = new Set();
  for (const rawLine of match[1].split("\n")) {
    const line = rawLine.trim();
    if (
      !line ||
      /^(CONSTRAINT|PRIMARY KEY|UNIQUE|CHECK|FOREIGN KEY)\b/i.test(line)
    ) {
      continue;
    }
    const col = line.split(/\s+/)[0].replace(/^"|"$/g, "");
    if (!col) continue;
    if (/GENERATED ALWAYS AS/i.test(line)) {
      generated.add(col);
    } else {
      cols.add(col);
    }
  }
  return { cols, generated };
}

function overlayCurrentMigrationColumns(currentSql, tableName, cols, generated) {
  const cleaned = stripSqlComments(currentSql);
  const alterRe = new RegExp(
    `ALTER\\s+TABLE\\s+(?:ONLY\\s+)?(?:public\\.)?${tableName}\\b([\\s\\S]*?);`,
    "gi"
  );
  for (const match of cleaned.matchAll(alterRe)) {
    const body = match[1];
    const addRe = /ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"([^"]+)"|([a-z_][a-z0-9_]*))([^,;]*)/gi;
    for (const addMatch of body.matchAll(addRe)) {
      const col = addMatch[1] || addMatch[2];
      const def = addMatch[3] || "";
      if (/GENERATED\s+ALWAYS\s+AS/i.test(def)) {
        generated.add(col);
      } else {
        cols.add(col);
      }
    }
    const dropRe = /DROP\s+COLUMN\s+(?:IF\s+EXISTS\s+)?(?:"([^"]+)"|([a-z_][a-z0-9_]*))/gi;
    for (const dropMatch of body.matchAll(dropRe)) {
      const col = dropMatch[1] || dropMatch[2];
      cols.delete(col);
      generated.delete(col);
    }
  }
}

function getLatestFunctionBody(schemaSql, currentSql, fnName) {
  const fnRe = new RegExp(
    `CREATE(?:\\s+OR\\s+REPLACE)?\\s+FUNCTION\\s+(?:public\\.)?${fnName}\\s*\\([^)]*\\)[\\s\\S]*?AS\\s+(\\$[a-zA-Z0-9_]*\\$)([\\s\\S]*?)\\1`,
    "gi"
  );
  let body = null;
  for (const m of schemaSql.matchAll(fnRe)) {
    body = m[2];
  }
  for (const m of currentSql.matchAll(fnRe)) {
    body = m[2];
  }
  return body;
}

function getInsertedColumns(fnBody, tableName) {
  const cleaned = stripSqlComments(fnBody);
  const re = new RegExp(
    `insert\\s+into\\s+(?:public\\.)?${tableName}\\s*\\(([\\s\\S]*?)\\)`,
    "gi"
  );
  const cols = new Set();
  for (const match of cleaned.matchAll(re)) {
    for (const part of match[1].split(",")) {
      const col = part.trim().replace(/^"|"$/g, "");
      if (col) cols.add(col);
    }
  }
  return cols;
}

function getUpdatedColumns(fnBody, tableName) {
  const cleaned = stripSqlComments(fnBody);
  const re = new RegExp(
    `update\\s+(?:public\\.)?${tableName}\\b[\\s\\S]*?\\bset\\s+([\\s\\S]*?)(?:\\bfrom\\b|\\bwhere\\b|;)`,
    "gi"
  );
  const cols = new Set();
  for (const match of cleaned.matchAll(re)) {
    for (const assign of match[1].matchAll(/(?:^|,)\s*(?:"([^"]+)"|([a-z_][a-z0-9_]*))\s*=/gi)) {
      cols.add(assign[1] || assign[2]);
    }
  }
  return cols;
}

export function checkSqlCopyColumnSync({ schemaSql, currentSql = "" }) {
  const failures = [];

  for (const [tableName, fnRules] of Object.entries(INTENTIONALLY_EXCLUDED_COPY_COLUMNS)) {
    const { cols, generated } = parseTableColumnsFromSchema(schemaSql, tableName);
    overlayCurrentMigrationColumns(currentSql, tableName, cols, generated);

    for (const [fnName, excluded] of Object.entries(fnRules)) {
      const body = getLatestFunctionBody(schemaSql, currentSql, fnName);
      if (!body) {
        failures.push(`SQL copy sync: function ${fnName} not found in schema.sql/current.sql`);
        continue;
      }
      const copied = getInsertedColumns(body, tableName);

      // copy_table_of_contents_item_recursive copies extra TOC flags via UPDATE
      if (tableName === "table_of_contents_items" && fnName === "copy_table_of_contents_item") {
        const recBody = getLatestFunctionBody(
          schemaSql,
          currentSql,
          "copy_table_of_contents_item_recursive"
        );
        if (recBody) {
          for (const c of getUpdatedColumns(recBody, tableName)) {
            copied.add(c);
          }
        }
      }

      const missing = [...cols]
        .filter((col) => !copied.has(col) && !excluded.has(col))
        .sort();

      if (missing.length > 0) {
        failures.push(
          `SQL copy sync: ${fnName} omits column(s) [${missing.join(", ")}] on ${tableName}. ` +
            `Add them to ${fnName} (in packages/api/migrations/current.sql) or document intentional exclusion in scripts/check-repo-invariants.mjs.`
        );
      }
    }
  }

  // Disallow new sync triggers on high-volume publish/copy tables in current.sql
  const cleanedCurrent = stripSqlComments(currentSql);
  const triggerRe =
    /CREATE\s+(?:OR\s+REPLACE\s+)?TRIGGER\s+([^\s]+)\s+[\s\S]*?\bON\s+(?:public\.)?(table_of_contents_items|data_layers|data_sources)\b/gi;
  for (const match of cleanedCurrent.matchAll(triggerRe)) {
    failures.push(
      `SQL publish perf: packages/api/migrations/current.sql defines trigger "${match[1]}" on ${match[2]}. ` +
        `Never add triggers to backfill/copy/sync columns on publish/copy tables; update the copy/publish functions directly.`
    );
  }

  return failures;
}

// ---------------------------------------------------------------------------
// 2. Subdivision worker Dockerfile COPY sync (replaces subdivision-worker-packaging.mdc)
// ---------------------------------------------------------------------------

export function checkSubdivisionWorkerDockerfile(workerDir) {
  const failures = [];
  const dockerfilePath = path.join(workerDir, "Dockerfile");
  if (!fs.existsSync(dockerfilePath)) {
    return [`Subdivision Dockerfile check: missing ${dockerfilePath}`];
  }
  const dockerfile = fs.readFileSync(dockerfilePath, "utf8");

  const copiedFiles = new Set();
  for (const line of dockerfile.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("COPY ")) continue;
    const tokens = trimmed.split(/\s+/).slice(1);
    if (tokens.length < 2) continue;
    const sources = tokens.slice(0, -1).filter((t) => !t.startsWith("--"));
    for (const src of sources) {
      if (src.endsWith(".py")) {
        copiedFiles.add(src);
      }
    }
  }

  const localPyFiles = new Set(
    fs.readdirSync(workerDir).filter((name) => name.endsWith(".py"))
  );

  for (const f of copiedFiles) {
    if (!localPyFiles.has(f)) {
      failures.push(
        `Subdivision Dockerfile: COPY lists "${f}", which does not exist in packages/subdivision-worker/`
      );
    }
  }

  const entrypoint = "lambda_handler.py";
  if (!localPyFiles.has(entrypoint)) {
    failures.push(`Subdivision Dockerfile: entrypoint ${entrypoint} not found`);
    return failures;
  }

  const visited = new Set();
  const queue = [entrypoint];
  while (queue.length > 0) {
    const file = queue.shift();
    if (visited.has(file)) continue;
    visited.add(file);

    if (!copiedFiles.has(file)) {
      failures.push(
        `Subdivision Dockerfile: "${file}" is imported by ${entrypoint} (directly or transitively) but missing from Dockerfile COPY list`
      );
    }

    const content = fs.readFileSync(path.join(workerDir, file), "utf8");
    const importRe = /^(?:from\s+([a-zA-Z_][a-zA-Z0-9_]*)\s+import|import\s+([^\n#]+))/gm;
    for (const match of content.matchAll(importRe)) {
      const candidates = match[1]
        ? [match[1]]
        : match[2].split(",").map((part) => part.trim().split(/\s+/)[0].split(".")[0]);
      for (const mod of candidates) {
        const candidateFile = `${mod}.py`;
        if (localPyFiles.has(candidateFile) && !visited.has(candidateFile)) {
          queue.push(candidateFile);
        }
      }
    }
  }

  return failures;
}

// ---------------------------------------------------------------------------
// 3. Defensive Type Guards AST check (replaces prose rule in AGENTS.md)
// ---------------------------------------------------------------------------

function walkTsFiles(dir, result = []) {
  if (!fs.existsSync(dir)) return result;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "generated" || entry.name === "node_modules" || entry.name === "dist") {
        continue;
      }
      walkTsFiles(full, result);
    } else if (
      (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) &&
      !entry.name.endsWith(".d.ts") &&
      !/\.(test|spec|stories)\.[tj]sx?$/.test(entry.name)
    ) {
      result.push(full);
    }
  }
  return result;
}

function hasNullOrObjectGuardBefore(bodyText, paramName) {
  const esc = paramName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`typeof\\s+${esc}\\s*(?:===|!==|==|!=)`),
    new RegExp(`${esc}\\s*(?:===|!==|==|!=)\\s*(?:null|undefined)`),
    new RegExp(`(?:null|undefined)\\s*(?:===|!==|==|!=)\\s*${esc}`),
    new RegExp(`!\\s*${esc}\\b`),
    new RegExp(`Array\\.isArray\\(\\s*${esc}\\s*\\)`),
    new RegExp(`\\bis[A-Z]\\w*\\(\\s*${esc}\\s*\\)`),
    new RegExp(`Boolean\\(\\s*${esc}\\s*\\)`),
  ];
  return patterns.some((re) => re.test(bodyText));
}

export function checkTypeGuardsInSource(filePath, sourceText) {
  const failures = [];
  const kind = filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, kind);

  function inspectFunction(node, name) {
    if (!node.type || !ts.isTypePredicateNode(node.type)) return;
    if (!ts.isIdentifier(node.type.parameterName)) return;
    const paramName = node.type.parameterName.text;
    const param = node.parameters.find(
      (p) => ts.isIdentifier(p.name) && p.name.text === paramName
    );
    if (!param) return;

    const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

    // 1. Disallow `any` on type guard parameters (except inline `.filter((x: any): x is ...)` callbacks)
    const isNamedFn = Boolean(name);
    if (
      isNamedFn &&
      param.type &&
      param.type.kind === ts.SyntaxKind.AnyKeyword
    ) {
      failures.push(
        `Unsafe type guard ${filePath}:${line} (${name}): parameter "${paramName}" is typed as \`any\`. Use \`unknown\` (or a narrowed union) and guard null/object before reading properties.`
      );
    }

    // 2. For `unknown` parameters, check for unsafe leading `(param as Foo).prop` or unguarded `in param`
    if (
      param.type &&
      param.type.kind === ts.SyntaxKind.UnknownKeyword &&
      node.body
    ) {
      const bodyText = node.body.getText(sf);
      const esc = paramName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const unsafeCastMatch = bodyText.match(
        new RegExp(`(?:\\(\\s*${esc}\\s+as\\s+[^)]+\\)\\s*\\.|\\b${esc}\\s+as\\s+(?!unknown\\b)[A-Za-z_])`)
      );
      if (unsafeCastMatch) {
        const prefix = bodyText.slice(0, unsafeCastMatch.index);
        if (!hasNullOrObjectGuardBefore(prefix, paramName)) {
          failures.push(
            `Unsafe type guard ${filePath}:${line} (${name || "anonymous"}): casts \`${paramName} as ...\` before checking null/object.`
          );
        }
      }
      const inMatch = bodyText.match(new RegExp(`\\bin\\s+${esc}\\b`));
      if (inMatch) {
        const prefix = bodyText.slice(0, inMatch.index);
        if (!hasNullOrObjectGuardBefore(prefix, paramName)) {
          failures.push(
            `Unsafe type guard ${filePath}:${line} (${name || "anonymous"}): uses \`in ${paramName}\` before checking \`typeof ${paramName} === "object" && ${paramName} !== null\`.`
          );
        }
      }
    }
  }

  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name) {
      inspectFunction(node, node.name.text);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))
    ) {
      inspectFunction(node.initializer, node.name.text);
    } else if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) {
      inspectFunction(node, node.name.text);
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return failures;
}

export function checkTypeGuards(rootDir) {
  const dirs = [
    path.join(rootDir, "packages/client/src"),
    path.join(rootDir, "packages/geostats-types/src"),
  ];
  const failures = [];
  for (const dir of dirs) {
    for (const filePath of walkTsFiles(dir)) {
      const src = fs.readFileSync(filePath, "utf8");
      if (!src.includes(" is ")) continue;
      failures.push(...checkTypeGuardsInSource(path.relative(rootDir, filePath), src));
    }
  }
  return failures;
}

// ---------------------------------------------------------------------------
// 4. Client GraphQL operations must live in .graphql files (AGENTS.md)
// ---------------------------------------------------------------------------

export function checkNoInlineClientGraphqlOpsInSource(filePath, sourceText) {
  const failures = [];
  const kind = filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, kind);

  function visit(node) {
    if (
      ts.isTaggedTemplateExpression(node) &&
      ts.isIdentifier(node.tag) &&
      node.tag.text === "gql"
    ) {
      const raw = node.template.getText(sf).slice(1, -1).trim();
      const firstWord = raw.replace(/^#[^\n]*\n/gm, "").trim().split(/\s+/)[0];
      if (firstWord === "query" || firstWord === "mutation" || firstWord === "subscription") {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        failures.push(
          `Inline GraphQL ${firstWord} in ${filePath}:${line}. Define client operations in packages/client/src/queries/*.graphql and regenerate via graphql-codegen.`
        );
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return failures;
}

export function checkNoInlineClientGraphqlOps(rootDir) {
  const failures = [];
  for (const filePath of walkTsFiles(path.join(rootDir, "packages/client/src"))) {
    const src = fs.readFileSync(filePath, "utf8");
    if (!src.includes("gql`")) continue;
    failures.push(...checkNoInlineClientGraphqlOpsInSource(path.relative(rootDir, filePath), src));
  }
  return failures;
}

// ---------------------------------------------------------------------------
// 5. Report widget router & exporter exhaustiveness (reports/widgets/README.md)
// ---------------------------------------------------------------------------

function extractSwitchCases(sourceText, fnName) {
  const sf = ts.createSourceFile("widgets.tsx", sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const cases = new Set();

  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name?.text === fnName && node.body) {
      function visitBody(child) {
        if (ts.isCaseClause(child) && ts.isStringLiteral(child.expression)) {
          cases.add(child.expression.text);
        }
        ts.forEachChild(child, visitBody);
      }
      visitBody(node.body);
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return cases;
}

export function checkReportWidgetWiring({ widgetsSource, registrySource }) {
  const failures = [];
  const nodeViewCases = extractSwitchCases(widgetsSource, "ReportWidgetNodeViewRouter");
  const tooltipCases = extractSwitchCases(widgetsSource, "ReportWidgetTooltipControlsRouter");

  if (nodeViewCases.size === 0) {
    failures.push("Report widget check: could not extract cases from ReportWidgetNodeViewRouter");
    return failures;
  }

  const sf = ts.createSourceFile("registry.ts", registrySource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const exportedRegistryKeys = new Set();
  const nonExportedKeys = new Set();

  function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (node.name.text === "REGISTRY" && ts.isObjectLiteralExpression(node.initializer)) {
        for (const prop of node.initializer.properties) {
          if (ts.isPropertyAssignment(prop)) {
            if (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) {
              exportedRegistryKeys.add(prop.name.text);
            }
          }
        }
      }
      if (node.name.text === "NON_EXPORTED_REPORT_WIDGET_TYPES") {
        let init = node.initializer;
        if (ts.isAsExpression(init)) init = init.expression;
        if (ts.isArrayLiteralExpression(init)) {
          for (const el of init.elements) {
            if (ts.isStringLiteral(el)) nonExportedKeys.add(el.text);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);

  for (const type of nodeViewCases) {
    if (!tooltipCases.has(type)) {
      failures.push(
        `Report widget wiring: "${type}" is in ReportWidgetNodeViewRouter but missing from ReportWidgetTooltipControlsRouter`
      );
    }
    if (!exportedRegistryKeys.has(type) && !nonExportedKeys.has(type)) {
      failures.push(
        `Report widget wiring: "${type}" is in ReportWidgetNodeViewRouter but missing from exports/registry.ts (add an exporter to REGISTRY or list in NON_EXPORTED_REPORT_WIDGET_TYPES)`
      );
    }
  }
  for (const type of tooltipCases) {
    if (!nodeViewCases.has(type)) {
      failures.push(
        `Report widget wiring: "${type}" is in ReportWidgetTooltipControlsRouter but missing from ReportWidgetNodeViewRouter`
      );
    }
  }
  for (const type of exportedRegistryKeys) {
    if (!nodeViewCases.has(type)) {
      failures.push(
        `Report widget wiring: "${type}" is in exports/registry.ts REGISTRY but not rendered by ReportWidgetNodeViewRouter`
      );
    }
  }

  return failures;
}

// ---------------------------------------------------------------------------
// 6. Data Tables QA/QC single coupling point (replaces data-tables-query-qa-qc.mdc)
// ---------------------------------------------------------------------------

export function checkDataTablesQaQcCoupling({ managerSource, modalSource }) {
  const failures = [];
  if (
    !/fetchCalculationRows\s*\([\s\S]*?deriveDataTableCalculationRowsQuery\s*\(/.test(
      managerSource
    )
  ) {
    failures.push(
      "Data Tables QA/QC invariant: DataTableQueryManager.fetchCalculationRows must derive raw-row queries via deriveDataTableCalculationRowsQuery."
    );
  }
  if (/format=rows|\/query\b/.test(modalSource)) {
    failures.push(
      "Data Tables QA/QC invariant: DataTableCalculationRowsModal must not construct raw-row /query requests independently; use DataTableQueryManager.fetchCalculationRows."
    );
  }
  return failures;
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

export function runAllInvariants(rootDir = defaultRoot) {
  const schemaSql = fs.readFileSync(path.join(rootDir, "packages/api/schema.sql"), "utf8");
  const currentSqlPath = path.join(rootDir, "packages/api/migrations/current.sql");
  const currentSql = fs.existsSync(currentSqlPath)
    ? fs.readFileSync(currentSqlPath, "utf8")
    : "";

  const widgetsSource = fs.readFileSync(
    path.join(rootDir, "packages/client/src/reports/widgets/widgets.tsx"),
    "utf8"
  );
  const registrySource = fs.readFileSync(
    path.join(rootDir, "packages/client/src/reports/widgets/exports/registry.ts"),
    "utf8"
  );
  const managerSource = fs.readFileSync(
    path.join(rootDir, "packages/client/src/dataLayers/DataTableQueryManager.ts"),
    "utf8"
  );
  const modalSource = fs.readFileSync(
    path.join(rootDir, "packages/client/src/dataLayers/DataTableCalculationRowsModal.tsx"),
    "utf8"
  );

  return [
    ...checkSqlCopyColumnSync({ schemaSql, currentSql }),
    ...checkSubdivisionWorkerDockerfile(path.join(rootDir, "packages/subdivision-worker")),
    ...checkTypeGuards(rootDir),
    ...checkNoInlineClientGraphqlOps(rootDir),
    ...checkReportWidgetWiring({ widgetsSource, registrySource }),
    ...checkDataTablesQaQcCoupling({ managerSource, modalSource }),
  ];
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const failures = runAllInvariants(defaultRoot);
  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`ERROR: ${failure}`);
    }
    process.exit(1);
  }
  console.log("All repository invariants passed.");
}
