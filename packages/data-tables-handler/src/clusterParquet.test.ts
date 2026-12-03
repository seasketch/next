import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SURVEY_ROW_COUNT_COLUMN,
  clusterColumns,
  copyObservationsParquetSql,
  rewriteParquetClustered,
  surveyObservedColumn,
  writeSurveyEventsParquet,
} from "./clusterParquet";
import { all, run, withDuckDb } from "./duckDb";

describe("clusterColumns", () => {
  it("uses only configured filter, time, and join columns", () => {
    assert.deepEqual(
      clusterColumns({
        columns: [
          "site",
          "classcode",
          "campus",
          "count",
          "year",
          "_when_start",
          "_when_end",
        ],
        joinColumn: "site",
        organismColumn: "classcode",
        requiredFilterColumns: ["campus"],
        temporalColumns: ["year"],
      }),
      ["classcode", "campus", "_when_start", "year"]
    );
  });

  it("places replicate columns immediately after survey time", () => {
    assert.deepEqual(
      clusterColumns({
        columns: [
          "site",
          "classcode",
          "campus",
          "zone",
          "transect",
          "year",
          "_when_start",
          "_when_end",
        ],
        joinColumn: "site",
        organismColumn: "classcode",
        requiredFilterColumns: ["campus"],
        temporalColumns: ["year"],
        replicateColumns: ["zone", "transect"],
      }),
      ["classcode", "campus", "_when_start", "zone", "transect", "year"]
    );
  });

  it("does not infer a filter column from its name", () => {
    assert.deepEqual(
      clusterColumns({
        columns: ["site", "classcode", "count", "year"],
        joinColumn: "site",
      }),
      ["site"]
    );
  });
});

describe("copyObservationsParquetSql", () => {
  it("orders the COPY by cluster columns", () => {
    const sql = copyObservationsParquetSql("/tmp/data.parquet", [
      "classcode",
      "_when_start",
    ]);
    assert.match(sql, /ORDER BY "classcode", "_when_start"/);
    assert.match(sql, /ROW_GROUP_SIZE 122880/);
  });

  it("prepends non-zero partition expression when zero-populated columns are provided", () => {
    const sql = copyObservationsParquetSql(
      "/tmp/data.parquet",
      ["classcode", "_when_start"],
      { nonZeroColumns: ["count", "fish_tl"], rowGroupSize: 1024 }
    );
    assert.match(
      sql,
      /ORDER BY CASE WHEN \("count" IS NOT NULL AND "count" <> 0\) OR \("fish_tl" IS NOT NULL AND "fish_tl" <> 0\) THEN 0 ELSE 1 END, "classcode", "_when_start"/
    );
    assert.match(sql, /ROW_GROUP_SIZE 1024/);
  });
});

describe("rewriteParquetClustered and writeSurveyEventsParquet", () => {
  it("partitions zero-populated tables non-zero-first, clusters by family/genus, and builds survey-events.parquet", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cluster-zp-"));
    const parquetPath = path.join(dir, "data.parquet");
    const catalogPath = path.join(dir, "organism-catalog.parquet");
    const surveyPath = path.join(dir, "survey-events.parquet");

    try {
      await withDuckDb(async (conn) => {
        await run(
          conn,
          `CREATE TABLE obs_seed AS
           WITH passes AS (
             SELECT
               'S' || (p % 5) AS site,
               CASE WHEN p % 2 = 0 THEN 'UCSB' ELSE 'UCSC' END AS campus,
               'T' || ((p % 3) + 1) AS transect,
               10.5::DOUBLE AS depth,
               0::INTEGER AS pctcnpy,
               2020::INTEGER AS year,
               1577836800::BIGINT + (p * 86400)::BIGINT AS _when_start,
               1577923200::BIGINT + (p * 86400)::BIGINT AS _when_end
             FROM range(0, 500) t(p)
           ),
           taxa(classcode) AS (
             VALUES ('GBY'), ('SMEL'), ('SCAR'), ('AARG'), ('SPUL'),
                    ('OPEL'), ('PCLA'), ('HDEC'), ('CPRI'), ('EMOR')
           )
           SELECT
             passes.*,
             taxa.classcode,
             CASE
               WHEN taxa.classcode IN ('GBY', 'SMEL') AND passes.site = 'S0' THEN 4
               WHEN taxa.classcode = 'SPUL' AND passes.site = 'S1' THEN 2
               ELSE 0
             END::INTEGER AS count,
             CASE
               WHEN taxa.classcode IN ('GBY', 'SMEL') AND passes.site = 'S0' THEN 24.0
               WHEN taxa.classcode = 'SPUL' AND passes.site = 'S1' THEN 31.5
               ELSE NULL
             END::DOUBLE AS fish_tl,
             CASE
               WHEN taxa.classcode = 'SPUL' AND passes.site = 'S1' THEN 'adult'
               ELSE NULL
             END::VARCHAR AS notes
           FROM passes CROSS JOIN taxa`
        );
        await run(
          conn,
          `COPY obs_seed TO '${parquetPath.replace(/'/g, "''")}' (FORMAT PARQUET)`
        );
        await run(
          conn,
          `COPY (
             SELECT * FROM (VALUES
               ('GBY', 'Sebastidae', 'Sebastes'),
               ('SMEL', 'Sebastidae', 'Sebastes'),
               ('SCAR', 'Sebastidae', 'Sebastes'),
               ('SPUL', 'Labridae', 'Semicossyphus'),
               ('AARG', 'Embiotocidae', 'Amphistichus')
             ) c(value, family, genus)
           ) TO '${catalogPath.replace(/'/g, "''")}' (FORMAT PARQUET)`
        );
      });

      const hints = {
        joinColumn: "site",
        subjectColumn: "classcode",
        organismColumn: "classcode",
        requiredFilterColumns: ["campus"],
        temporalColumns: ["year"],
        replicateColumns: ["transect"],
        visualizationColumns: ["count"],
        detailColumns: ["fish_tl"],
        organismCatalogPath: catalogPath,
      };

      await rewriteParquetClustered(parquetPath, hints, { rowGroupSize: 2048 });

      const rgStats = await withDuckDb((conn) =>
        all<{
          row_group_id: number;
          num_rows: number;
          stats_min: string | null;
          stats_max: string | null;
        }>(
          conn,
          `SELECT
             row_group_id::INTEGER AS row_group_id,
             row_group_num_rows::INTEGER AS num_rows,
             stats_min_value AS stats_min,
             stats_max_value AS stats_max
           FROM parquet_metadata('${parquetPath.replace(/'/g, "''")}')
           WHERE path_in_schema = 'count'
           ORDER BY row_group_id`
        )
      );

      assert.equal(rgStats.length, 3); // 5000 rows / 2048 per row group
      // Row group 0 holds all 300 positive rows; row groups 1..2 are pure zeros (min=0, max=0)
      assert.ok(Number(rgStats[0].stats_max) > 0);
      for (let i = 1; i < rgStats.length; i++) {
        assert.equal(Number(rgStats[i].stats_min), 0);
        assert.equal(Number(rgStats[i].stats_max), 0);
      }

      // Within positive rows, Sebastidae codes ('GBY', 'SMEL') are contiguous even though
      // 'SPUL' sits alphabetically between 'GBY' and 'SMEL' by genus/species without family sort
      const positiveCodes = await withDuckDb((conn) =>
        all<{ classcode: string }>(
          conn,
          `SELECT classcode FROM read_parquet('${parquetPath.replace(/'/g, "''")}') WHERE count > 0`
        )
      );
      const distinctOrder: string[] = [];
      for (const r of positiveCodes) {
        if (distinctOrder[distinctOrder.length - 1] !== r.classcode) {
          distinctOrder.push(r.classcode);
        }
      }
      assert.deepEqual(distinctOrder, ["SPUL", "GBY", "SMEL"]);

      const sidecar = await writeSurveyEventsParquet(
        parquetPath,
        surveyPath,
        hints
      );
      assert.ok(sidecar);
      assert.equal(sidecar.rowCount, 500);
      assert.ok(sidecar.columns.includes("site"));
      assert.ok(sidecar.columns.includes("campus"));
      assert.ok(sidecar.columns.includes("depth"));
      assert.ok(sidecar.columns.includes("pctcnpy"));
      assert.ok(!sidecar.columns.includes("classcode"));
      assert.ok(!sidecar.columns.includes("count"));
      assert.ok(!sidecar.columns.includes("fish_tl"));
      assert.ok(!sidecar.columns.includes("notes"));

      const sumCheck = await withDuckDb((conn) =>
        all<{
          total: number;
          obs_count_passes: number;
          obs_tl_passes: number;
        }>(
          conn,
          `SELECT
             SUM("${SURVEY_ROW_COUNT_COLUMN}")::INTEGER AS total,
             COUNT(*) FILTER (WHERE "${surveyObservedColumn("count")}")::INTEGER AS obs_count_passes,
             COUNT(*) FILTER (WHERE "${surveyObservedColumn("fish_tl")}")::INTEGER AS obs_tl_passes
           FROM read_parquet('${surveyPath.replace(/'/g, "''")}')`
        )
      );
      assert.equal(sumCheck[0]?.total, 5000);
      assert.equal(sumCheck[0]?.obs_count_passes, 500);
      // Only passes at S0 and S1 (2 out of 5 sites = 200 passes) observed fish_tl
      assert.equal(sumCheck[0]?.obs_tl_passes, 200);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("skips writing survey-events.parquet when each row is already a distinct event", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "cluster-flat-"));
    const parquetPath = path.join(dir, "flat.parquet");
    const surveyPath = path.join(dir, "survey-events.parquet");
    try {
      await withDuckDb((conn) =>
        run(
          conn,
          `COPY (
             SELECT 'S' || i AS site, i::INTEGER AS year, (i * 2)::DOUBLE AS temp
             FROM range(0, 10) t(i)
           ) TO '${parquetPath.replace(/'/g, "''")}' (FORMAT PARQUET)`
        )
      );
      const res = await writeSurveyEventsParquet(parquetPath, surveyPath, {
        joinColumn: "site",
        temporalColumns: ["year"],
      });
      assert.equal(res, null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
