import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  checkDataTablesQaQcCoupling,
  checkNoInlineClientGraphqlOpsInSource,
  checkReportWidgetWiring,
  checkSqlCopyColumnSync,
  checkSubdivisionWorkerDockerfile,
  checkTypeGuardsInSource,
  runAllInvariants,
} from "./check-repo-invariants.mjs";

test("real repository passes all invariants", () => {
  assert.deepEqual(runAllInvariants(), []);
});

test("SQL copy sync flags a new column added in current.sql without updating copy/publish functions", () => {
  const schemaSql = fs.readFileSync("packages/api/schema.sql", "utf8");
  const failures = checkSqlCopyColumnSync({
    schemaSql,
    currentSql: "ALTER TABLE public.table_of_contents_items ADD COLUMN my_new_flag boolean DEFAULT false;",
  });
  assert.ok(
    failures.some((f) => f.includes("_publish_copy_draft_toc_item") && f.includes("my_new_flag")),
    `Expected _publish_copy_draft_toc_item failure, got: ${failures.join("; ")}`
  );
  assert.ok(
    failures.some((f) => f.includes("copy_table_of_contents_item") && f.includes("my_new_flag")),
    `Expected copy_table_of_contents_item failure, got: ${failures.join("; ")}`
  );
});

test("SQL copy sync flags triggers on publish/copy tables in current.sql", () => {
  const schemaSql = fs.readFileSync("packages/api/schema.sql", "utf8");
  const failures = checkSqlCopyColumnSync({
    schemaSql,
    currentSql:
      "CREATE TRIGGER sync_flag AFTER INSERT ON public.data_layers FOR EACH ROW EXECUTE FUNCTION foo();",
  });
  assert.ok(
    failures.some((f) => f.includes("sync_flag") && f.includes("data_layers")),
    `Expected trigger failure, got: ${failures.join("; ")}`
  );
});

test("Subdivision Dockerfile check flags an imported local module missing from COPY", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "subdiv-check-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "Dockerfile"),
      "FROM python:3.11\nCOPY lambda_handler.py ./\n"
    );
    fs.writeFileSync(path.join(tmpDir, "lambda_handler.py"), "import helper_mod\n");
    fs.writeFileSync(path.join(tmpDir, "helper_mod.py"), "x = 1\n");

    const failures = checkSubdivisionWorkerDockerfile(tmpDir);
    assert.ok(
      failures.some((f) => f.includes("helper_mod.py")),
      `Expected missing helper_mod.py failure, got: ${failures.join("; ")}`
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Type guard AST check rejects `any` params and unguarded casts / `in` checks", () => {
  const badAny = checkTypeGuardsInSource(
    "sample.ts",
    `export function isFoo(v: any): v is { a: number } { return Boolean(v); }`
  );
  assert.equal(badAny.length, 1);

  const badCast = checkTypeGuardsInSource(
    "sample.ts",
    `export function isFoo(v: unknown): v is { a: number } { return (v as any).a === 1; }`
  );
  assert.equal(badCast.length, 1);

  const badLeadingBareCast = checkTypeGuardsInSource(
    "sample.ts",
    `export function isFoo(v: unknown): v is { a: number } { const o = v as Record<string, unknown>; return typeof o?.a === "number"; }`
  );
  assert.equal(badLeadingBareCast.length, 1);

  const safeCastAfterGuard = checkTypeGuardsInSource(
    "sample.ts",
    `export function isFoo(v: unknown): v is { a: number } { if (typeof v !== "object" || v === null) return false; const o = v as Record<string, unknown>; return typeof o.a === "number"; }`
  );
  assert.deepEqual(safeCastAfterGuard, []);

  const badIn = checkTypeGuardsInSource(
    "sample.ts",
    `export function isFoo(v: unknown): v is { a: number } { return "a" in v; }`
  );
  assert.equal(badIn.length, 1);

  const good = checkTypeGuardsInSource(
    "sample.ts",
    `export function isFoo(v: unknown): v is { a: number } { return typeof v === "object" && v !== null && "a" in v; }`
  );
  assert.deepEqual(good, []);
});

test("Inline GraphQL check flags inline query/mutation but allows Apollo cache fragments", () => {
  const bad = checkNoInlineClientGraphqlOpsInSource(
    "Comp.tsx",
    `const Q = gql\`query Foo { me { id } }\`;`
  );
  assert.equal(bad.length, 1);

  const okFrag = checkNoInlineClientGraphqlOpsInSource(
    "Comp.tsx",
    `const F = gql\`fragment Bar on User { id }\`;`
  );
  assert.deepEqual(okFrag, []);
});

test("Report widget wiring check catches widgets missing tooltip or exporter registration", () => {
  const widgetsSource = `
    export function ReportWidgetTooltipControlsRouter(props: any) {
      switch (props.type) {
        case "AlphaWidget": return null;
      }
    }
    export function ReportWidgetNodeViewRouter(props: any) {
      switch (props.type) {
        case "AlphaWidget": return null;
        case "BetaWidget": return null;
      }
    }
  `;
  const registrySource = `
    export const NON_EXPORTED_REPORT_WIDGET_TYPES = [] as const;
    const REGISTRY = { AlphaWidget: () => [] };
  `;
  const failures = checkReportWidgetWiring({ widgetsSource, registrySource });
  assert.ok(failures.some((f) => f.includes("BetaWidget") && f.includes("TooltipControlsRouter")));
  assert.ok(failures.some((f) => f.includes("BetaWidget") && f.includes("registry.ts")));
});

test("Data Tables QA/QC coupling check flags direct raw-row queries in modal", () => {
  const failures = checkDataTablesQaQcCoupling({
    managerSource: "async fetchCalculationRows() { return fetch('/query'); }",
    modalSource: "const url = '/query?format=rows';",
  });
  assert.equal(failures.length, 2);
});
