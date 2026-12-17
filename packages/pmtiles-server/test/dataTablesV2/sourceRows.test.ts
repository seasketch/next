import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { parquetWriteBuffer } from "hyparquet-writer";
import { SOURCE_ROW_COLUMN } from "@seasketch/data-tables";
import { handleDataTableQuery } from "../../src/dataTablesBackend";

const UUID = "c3d4e5f6-a7b8-9012-cdef-123456789012";
const SLUG = "source-rows-test";
const SOURCE_DIR = `projects/${SLUG}/public/${UUID}/dataTables/tbl-src/sources/up-1`;
const LEGACY_DIR = `projects/${SLUG}/public/${UUID}/dataTables/tbl-legacy`;

async function seedSourceParquet(dir: string, withSourceRow = true) {
  const sites: string[] = [];
  const depths: (number | null)[] = [];
  const codes: string[] = [];
  const sourceRows: bigint[] = [];
  // 40 rows across 4 row groups (rowGroupSize = 10), clustered by site so
  // CSV line numbers (`_source_row`) are non-trivial and distinct from parquet row.
  for (let i = 0; i < 40; i++) {
    sites.push(`SITE_${Math.floor(i / 10)}`);
    depths.push(i === 23 ? null : 10 + (i % 5));
    codes.push(`SP_${i % 4}`);
    // Simulate original CSV lines 102..141 (reversed within blocks)
    sourceRows.push(BigInt(100 + (40 - i)));
  }
  const columnData = [
    { name: "site", data: sites, type: "STRING" as const },
    { name: "depth", data: depths, type: "DOUBLE" as const },
    { name: "classcode", data: codes, type: "STRING" as const },
    ...(withSourceRow
      ? [
          {
            name: SOURCE_ROW_COLUMN,
            data: sourceRows,
            type: "INT64" as const,
          },
        ]
      : []),
  ];
  const buf = parquetWriteBuffer({
    columnData,
    rowGroupSize: 10,
  });
  await env.TILES_BUCKET.put(`${dir}/source.parquet`, buf);
}

describe("Data Tables /source-rows endpoint (hyparquet)", () => {
  it("fetches exact rows in O(1) by parquet row ordinals and returns _source_row CSV line numbers", async () => {
    await seedSourceParquet(SOURCE_DIR, true);

    // Rows 22, 23, 24 all live in row group #2 (out of 4 row groups).
    const res = await handleDataTableQuery(
      new Request(
        `https://uploads.seasketch.org/${SOURCE_DIR}/source-rows?rows=22-24`,
      ),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      totalRows: number;
      hasSourceRow: boolean;
      sourceRowRange: { min: number; max: number } | null;
      columns: string[];
      rows: Array<{
        parquetRow: number;
        sourceRow: number | null;
        values: Record<string, unknown>;
      }>;
      rowGroups: { total: number; scanned: number };
    };

    expect(body.totalRows).toBe(40);
    expect(body.hasSourceRow).toBe(true);
    expect(body.sourceRowRange).toEqual({ min: 101, max: 140 });
    expect(body.columns).toEqual(["site", "depth", "classcode"]);
    expect(body.columns).not.toContain(SOURCE_ROW_COLUMN);
    expect(body.rowGroups.total).toBe(4);
    expect(body.rowGroups.scanned).toBe(1);
    expect(body.rows).toHaveLength(3);
    expect(body.rows[0]).toEqual({
      parquetRow: 22,
      sourceRow: 118,
      values: { site: "SITE_2", depth: 12, classcode: "SP_2" },
    });
    expect(body.rows[1]).toEqual({
      parquetRow: 23,
      sourceRow: 117,
      values: { site: "SITE_2", depth: null, classcode: "SP_3" },
    });
    expect(body.rows[2]).toEqual({
      parquetRow: 24,
      sourceRow: 116,
      values: { site: "SITE_2", depth: 14, classcode: "SP_0" },
    });
  });

  it("supports lookup by 1-based _source_row CSV line numbers with row-group pruning", async () => {
    await seedSourceParquet(SOURCE_DIR, true);

    const res = await handleDataTableQuery(
      new Request(
        `https://uploads.seasketch.org/${SOURCE_DIR}/source-rows?sourceRows=117,118`,
      ),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      rows: Array<{
        parquetRow: number;
        sourceRow: number | null;
        values: Record<string, unknown>;
      }>;
      rowGroups: { total: number; scanned: number };
    };

    expect(body.rowGroups.total).toBe(4);
    expect(body.rowGroups.scanned).toBe(1);
    expect(body.rows.map((r) => r.sourceRow)).toEqual([117, 118]);
    expect(body.rows.map((r) => r.parquetRow)).toEqual([23, 22]);
  });

  it("handles column projection and legacy source.parquet without _source_row", async () => {
    await seedSourceParquet(LEGACY_DIR, false);

    const res = await handleDataTableQuery(
      new Request(
        `https://uploads.seasketch.org/${LEGACY_DIR}/source-rows?rows=0,39&columns=site,depth`,
      ),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      hasSourceRow: boolean;
      sourceRowRange: { min: number; max: number } | null;
      columns: string[];
      rows: Array<{
        parquetRow: number;
        sourceRow: number | null;
        values: Record<string, unknown>;
      }>;
      rowGroups: { total: number; scanned: number };
    };

    expect(body.hasSourceRow).toBe(false);
    expect(body.sourceRowRange).toBeNull();
    expect(body.columns).toEqual(["site", "depth"]);
    expect(body.rowGroups.scanned).toBe(2);
    expect(body.rows).toEqual([
      { parquetRow: 0, sourceRow: null, values: { site: "SITE_0", depth: 10 } },
      { parquetRow: 39, sourceRow: null, values: { site: "SITE_3", depth: 14 } },
    ]);

    const badSrcRowRes = await handleDataTableQuery(
      new Request(
        `https://uploads.seasketch.org/${LEGACY_DIR}/source-rows?sourceRows=2`,
      ),
      env,
    );
    expect(badSrcRowRes.status).toBe(400);
  });

  it("rejects missing params, malformed ranges, and out-of-bounds ordinals", async () => {
    await seedSourceParquet(SOURCE_DIR, true);

    const missing = await handleDataTableQuery(
      new Request(`https://uploads.seasketch.org/${SOURCE_DIR}/source-rows`),
      env,
    );
    expect(missing.status).toBe(400);

    const oob = await handleDataTableQuery(
      new Request(
        `https://uploads.seasketch.org/${SOURCE_DIR}/source-rows?rows=999`,
      ),
      env,
    );
    expect(oob.status).toBe(400);

    const badCol = await handleDataTableQuery(
      new Request(
        `https://uploads.seasketch.org/${SOURCE_DIR}/source-rows?rows=0&columns=nope`,
      ),
      env,
    );
    expect(badCol.status).toBe(400);
  });
});
