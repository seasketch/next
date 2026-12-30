import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "fs";
import * as path from "path";
import { dirSync } from "tmp";
import {
  decodeSurveyedMaskFromBuffer,
  isAuthoringCoverageSummary,
  isDiagnosticsReport,
  isEventSurveyed,
  isSourceRowPointer,
  parseSurveyedBinDirectory,
  siteOccupancyBit,
  siteOccupancyIndex,
  SOURCE_ROW_COLUMN,
  type DataTableV2Config,
} from "@seasketch/data-tables";
import { all, run, withDuckDb } from "../duckDb";
import {
  computeColumnStatsFromParquet,
  processCsvWithDuckDb,
} from "../processWithDuckDb";
import {
  handleAuthoringCoverage,
  handleReplicateSpotChecks,
} from "./authoringCoverage";
import { handleExcludedSourceRows } from "./excludedSourceRows";
import { compileV2ToDirectory } from "./compileV2";
import {
  buildV2SourcePipeline,
  computeAuthoringCoverageSummary,
  computeV2ColumnStats,
} from "./sourcePipeline";
import { buildTaxonSourceParquet } from "./taxonSource";

async function writeParquetFromCsv(
  csvContent: string,
  csvPath: string,
  parquetPath: string,
): Promise<void> {
  writeFileSync(csvPath, csvContent);
  await withDuckDb(async (conn) => {
    await run(
      conn,
      `COPY (SELECT * FROM read_csv('${csvPath.replace(/'/g, "''")}', header=true, auto_detect=true))
       TO '${parquetPath.replace(/'/g, "''")}' (FORMAT PARQUET)`,
    );
  });
}

describe("Data Tables v2 DuckDB sourcePipeline, authoringCoverage & compileV2", () => {
  it("handles exclusions, nodata, bad dates, zero/null sentinels, unified zero+null vs zero-only, checklist anomalies, and surveyed.bin", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const parquetPath = path.join(tmp.name, "source.parquet");
      const geojsonPath = path.join(tmp.name, "sites.geojson");
      const taxonCsvPath = path.join(tmp.name, "taxa.csv");
      const taxonParquetPath = path.join(tmp.name, "taxon-source.parquet");

      // Sites ordered N->S: NORTH_A (39N), MID_B (36N), SOUTH_C (33N), UNUSED_D (35N)
      writeFileSync(
        geojsonPath,
        JSON.stringify({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              properties: { site_id: "NORTH_A", name: "Mendocino" },
              geometry: { type: "Point", coordinates: [-123.8, 39.3] },
            },
            {
              type: "Feature",
              properties: { site_id: "MID_B", name: "Monterey" },
              geometry: { type: "Point", coordinates: [-121.9, 36.6] },
            },
            {
              type: "Feature",
              properties: { site_id: "SOUTH_C", name: "San Diego" },
              geometry: { type: "Point", coordinates: [-117.2, 32.8] },
            },
            {
              type: "Feature",
              properties: { site_id: "UNUSED_D", name: "Big Sur" },
              geometry: { type: "Point", coordinates: [-121.6, 36.2] },
            },
          ],
        }),
      );

      writeFileSync(
        taxonCsvPath,
        [
          "code,sci,common",
          "SPUL,Semicossyphus pulcher,California sheephead",
          "MEGSPP,Megathura crenulata,Giant keyhole limpet",
          "GHOST,Ghostus neverseen,Never observed fish",
        ].join("\n"),
      );
      await buildTaxonSourceParquet(
        taxonCsvPath,
        {
          column: "species",
          valueKind: "code",
          classJoinColumn: "code",
          roles: { code: "code", sci: "scientificName", common: "commonName" },
        },
        taxonParquetPath,
      );

      // Synthetic dataset exercising EVERY v2 rule:
      // - campus = 'DROP_ME' / 'drop_me' excluded by case-insensitive rule
      // - count = -88 converted to NULL by nodataValues
      // - date '2023-08-32' logged in unparseableDates without crashing
      // - species = 'ABORTED' (null sentinel) excludes entire event at MID_B T2
      // - species = 'NO_ORG' (zero sentinel) registers empty event at NORTH_A T2 (_any_subject=1, individual species=0)
      // - MEGSPP: explicit NULL at NORTH_A T1 (UCSB style) AND omitted at MID_B T1 (UCSC style) -> BOTH surveyed=0!
      // - MEGSPP: explicit 0 at SOUTH_C T1 -> surveyed=1, folded into surveyed.bin!
      // - SPUL: positive at SOUTH_C T1 (also negative temp anomaly -2.5!), explicit 0 at NORTH_A T1 & MID_B T1
      // - GHOST: explicit 0 everywhere, never observed (>0) -> flagged as SUBJECTS_NEVER_OBSERVED + sentinel candidate
      // - UNKNOWN_SP: not in taxon-source.parquet -> flagged in funnel.unknownSubjects
      // - MISSING_SITE: not in GeoJSON -> flagged in funnel.unknownJoinFeatures
      await writeParquetFromCsv(
        [
          "site,campus,survey_date,transect,level,species,count,temp_delta,sex,notes",
          // Excluded rows (case-insensitive 'pa' / 'PA')
          "NORTH_A,PA,2020-01-15,1,BOT,SPUL,5,1.0,M,excluded upper",
          "NORTH_A,pa,2020-01-15,1,BOT,SPUL,3,1.0,F,excluded lower",
          // Event 1: NORTH_A 2020-01 T1 (SPUL=0, MEGSPP=NULL via -88 nodata, GHOST=0)
          "NORTH_A,HSU,2020-01-15,1,BOT,SPUL,0,0,,",
          "NORTH_A,HSU,2020-01-15,1,BOT,MEGSPP,-88,,,",
          "NORTH_A,HSU,2020-01-15,1,BOT,GHOST,0,0,,empty check",
          // Event 2: NORTH_A 2020-01 T2 (NO_ORG zero sentinel -> empty survey!)
          "NORTH_A,HSU,2020-01-15,2,BOT,NO_ORG,0,0,,nothing seen on transect",
          // Event 3: MID_B 2020-03 T1 (note 2020-02 is an empty calendar gap!)
          // MEGSPP omitted completely (UCSC style); SPUL=0, GHOST=0, UNKNOWN_SP=2
          "MID_B,UCSC,2020-03-10,1,BOT,SPUL,0,0,,",
          "MID_B,UCSC,2020-03-10,1,BOT,GHOST,0,0,,",
          "MID_B,UCSC,2020-03-10,1,BOT,UNKNOWN_SP,2,0,,unlisted",
          // Aborted event: MID_B 2020-03 T2 has ABORTED null-sentinel alongside a row
          "MID_B,UCSC,2020-03-10,2,BOT,ABORTED,,,,aborted dive",
          "MID_B,UCSC,2020-03-10,2,BOT,SPUL,10,0,,should be dropped with aborted event",
          // Event 4: SOUTH_C 2020-03 T1 (SPUL=4 with negative temp_delta=-2.5, MEGSPP=0, GHOST=0)
          "SOUTH_C,UCSB,2020-03-20,1,BOT,SPUL,4,-2.5,M,male observed",
          "SOUTH_C,UCSB,2020-03-20,1,BOT,MEGSPP,0,0,,looked saw none",
          "SOUTH_C,UCSB,2020-03-20,1,BOT,GHOST,0,0,,",
          // Unparseable date row + unmatched site row
          "MISSING_SITE,UCSB,2023-08-32,1,BOT,SPUL,1,0,,bad date and site",
        ].join("\n"),
        path.join(tmp.name, "source.csv"),
        parquetPath,
      );

      const config: DataTableV2Config = {
        joinColumn: "site",
        overlayJoinColumn: "site_id",
        visualizationColumns: ["count", "temp_delta"],
        subjectColumn: "species",
        observationDetailColumns: ["sex"],
        additionalReplicateIdentifiers: ["transect"],
        replicateLabel: "transect",
        withinReplicateOp: "sum",
        zeroPopulationMode: "filtered_subjects_only",
        sentinelRules: [
          {
            id: "s-zero",
            label: "Empty transect",
            column: "species",
            values: ["NO_ORG"],
            effect: "zero",
          },
          {
            id: "s-abort",
            label: "Aborted dive",
            column: "species",
            values: ["ABORTED"],
            effect: "null",
          },
        ],
        exclusionRules: [
          {
            id: "ex-pa",
            label: "Drop PA method",
            conditions: [
              {
                column: "campus",
                op: "in",
                values: ["pa"],
                caseInsensitive: true,
              },
            ],
          },
        ],
        nodataValues: [-88],
        temporal: {
          version: 1,
          granularity: "row",
          coverage: {
            kind: "interval",
            start: "2020-01-01",
            end: "2020-12-31",
            precision: "day",
          },
          nativeResolution: "day",
          defaultViewResolution: "month",
          mapping: {
            type: "row",
            startColumn: "_when_start",
            endColumn: "_when_end",
            sourceColumns: {
              kind: "instant",
              column: "survey_date",
              format: "iso",
            },
          },
        },
      };

      // 1. Run synchronous authoringCoverage
      const summary = await handleAuthoringCoverage({
        action: "authoringCoverage",
        sourceParquetRemote: `file://${parquetPath}`,
        taxonSourceRemote: `file://${taxonParquetPath}`,
        overlayGeometryRemote: `file://${geojsonPath}`,
        overlayJoinColumn: "site_id",
        config,
        preferredResolution: "month",
        siteMatrixDimensionColumn: "campus",
      });

      assert.equal(isAuthoringCoverageSummary(summary), true);
      assert.equal(summary.funnel.sourceRows, 15);
      assert.equal(summary.funnel.exclusions.totalDroppedRows, 2);
      assert.equal(summary.funnel.exclusions.perRule[0].droppedRows, 2);
      assert.equal(summary.funnel.nodata.totalCellsConverted, 1);
      assert.equal(summary.funnel.nodata.perColumn[0].column, "count");
      assert.equal(summary.funnel.nodata.perColumn[0].beforeMin, -88);
      assert.equal(summary.funnel.nodata.perColumn[0].afterMin, 0);
      assert.equal(summary.funnel.unparseableDates.rowCount, 1);
      assert.ok(summary.funnel.unparseableDates.samples.includes("2023-08-32"));
      assert.equal(summary.funnel.unknownJoinFeatures.distinctCount, 1);
      assert.equal(summary.funnel.unknownJoinFeatures.samples[0].key, "MISSING_SITE");
      assert.equal(summary.funnel.unknownSubjects.taxonSourcePresent, true);
      assert.equal(summary.funnel.unknownSubjects.distinctCount, 1);
      assert.equal(summary.funnel.unknownSubjects.samples[0].key, "UNKNOWN_SP");

      // Events: NORTH_A T1, NORTH_A T2 (NO_ORG), MID_B T1, SOUTH_C T1, MISSING_SITE (bad date) = 5 valid events
      // (MID_B T2 aborted dive excluded completely!)
      assert.equal(summary.funnel.events, 5);
      // Non-zero observations: UNKNOWN_SP (2), SPUL (4, -2.5), MISSING_SITE SPUL (1) = 3
      assert.equal(summary.funnel.observations, 3);
      // Folded zeros: NORTH_A(SPUL, GHOST), MID_B(SPUL, GHOST), SOUTH_C(MEGSPP, GHOST) = 6
      assert.equal(summary.funnel.foldedZeroRows, 6);
      assert.equal(summary.coverage.negativeRowCount, 1);

      // Calendar grid preserves empty 2020-02 gap!
      assert.equal(summary.timeline.resolution, "month");
      assert.deepEqual(
        summary.timeline.periods.map((p) => p.key),
        ["2020-01", "2020-02", "2020-03"],
      );
      assert.equal(summary.timeline.periods[1].eventCount, 0);

      // Geographic ordering N->S with zero-data map site UNUSED_D included and MISSING_SITE at bottom
      assert.equal(summary.siteMatrix.orientation, "north-south");
      assert.deepEqual(
        summary.siteMatrix.sites.map((s) => s.joinKey),
        ["NORTH_A", "MID_B", "UNUSED_D", "SOUTH_C", "MISSING_SITE"],
      );
      assert.equal(summary.siteMatrix.sites[2].totalEvents, 0);
      assert.equal(summary.siteMatrix.sites[4].matchedInOverlay, false);
      assert.equal(summary.siteMatrix.dimensionColumn, "campus");
      assert.ok((summary.siteMatrix.dimensionValues || []).length >= 3);

      // Checklist diagnostics: GHOST is never observed, SPUL has wide surveyed span (32.8..39.3) vs narrow observed span (32.8..32.8)
      assert.equal(summary.coverage.neverObservedSubjectCount, 2); // GHOST and MEGSPP
      const ghost = summary.coverage.subjectSummaries?.find(
        (s) => s.subject === "GHOST",
      );
      assert.ok(ghost);
      assert.equal(ghost.observedEvents, 0);
      assert.equal(ghost.surveyedEvents, 3);

      const spul = summary.coverage.subjectSummaries?.find(
        (s) => s.subject === "SPUL",
      );
      assert.ok(spul);
      assert.ok(spul.surveyedSpan && spul.observedSpan);
      assert.ok(spul.surveyedSpan.max > 39 && spul.surveyedSpan.min < 33);
      assert.ok(Math.abs(spul.observedSpan.max - 32.8) < 0.01);

      const occupancy = siteOccupancyIndex(summary.coverage.siteOccupancyKeys || []);
      assert.deepEqual(summary.coverage.siteOccupancyKeys, [
        "MID_B",
        "MISSING_SITE",
        "NORTH_A",
        "SOUTH_C",
        "UNUSED_D",
      ]);
      assert.ok(spul.surveyedOccupancy && spul.observedOccupancy);
      assert.equal(siteOccupancyBit(spul.surveyedOccupancy, occupancy.get("NORTH_A")!), true);
      assert.equal(siteOccupancyBit(spul.surveyedOccupancy, occupancy.get("MID_B")!), true);
      assert.equal(siteOccupancyBit(spul.surveyedOccupancy, occupancy.get("SOUTH_C")!), true);
      assert.equal(siteOccupancyBit(spul.surveyedOccupancy, occupancy.get("UNUSED_D")!), false);
      assert.equal(siteOccupancyBit(spul.observedOccupancy, occupancy.get("SOUTH_C")!), true);
      assert.equal(siteOccupancyBit(spul.observedOccupancy, occupancy.get("NORTH_A")!), false);
      assert.equal(siteOccupancyBit(spul.observedOccupancy, occupancy.get("MID_B")!), false);
      assert.equal(ghost.observedOccupancy && siteOccupancyBit(ghost.observedOccupancy, occupancy.get("SOUTH_C")!), false);

      // Warning codes
      const warningCodes = new Set(summary.warnings.map((w) => w.code));
      assert.ok(warningCodes.has("UNMATCHED_JOIN_KEYS"));
      assert.ok(warningCodes.has("UNKNOWN_SUBJECTS"));
      assert.ok(warningCodes.has("UNPARSEABLE_DATES"));
      assert.ok(warningCodes.has("SUBJECTS_NEVER_OBSERVED"));
      assert.ok(!warningCodes.has("UNIFORM_SUBJECT_CHECKLIST"));

      // Sentinel hits & candidates
      const hitZero = summary.sentinels.applied.find((s) => s.ruleId === "s-zero");
      const hitAbort = summary.sentinels.applied.find((s) => s.ruleId === "s-abort");
      assert.equal(hitZero?.matchedRows, 1);
      assert.equal(hitAbort?.matchedRows, 1);
      assert.equal(hitAbort?.affectedEvents, 1);
      assert.ok(summary.sentinels.candidates.some((c) => c.value === "GHOST"));

      // 2. Compile full v2 artifacts and verify parquet schemas + surveyed.bin bit-exactness
      const outDir = path.join(tmp.name, "v2-out");
      require("fs").mkdirSync(outDir, { recursive: true });
      const compiled = await compileV2ToDirectory({
        sourceParquetPath: parquetPath,
        config,
        tableName: "Test Fish Survey",
        revision: 1,
        outputDir: outDir,
        overlayGeometryRemote: `file://${geojsonPath}`,
        taxonSourcePath: taxonParquetPath,
      });

      assert.equal(isDiagnosticsReport(compiled.diagnostics), true);
      assert.equal(compiled.diagnostics.revision, 1);
      assert.ok(compiled.diagnostics.artifactBytes.eventsParquet > 0);
      assert.ok(compiled.diagnostics.artifactBytes.observationsParquet > 0);
      assert.ok(compiled.diagnostics.artifactBytes.surveyedBin > 0);
      assert.ok(compiled.derivedTemporal !== null);
      assert.equal(compiled.derivedTemporal?.mapping.startColumn, "_when_start");

      // Verify observations.parquet omits `replicate_id`, contains `event_id` + negative `temp_delta`
      await withDuckDb(async (conn) => {
        const obsCols = await all<{ column_name: string }>(
          conn,
          `DESCRIBE SELECT * FROM read_parquet('${compiled.observationsParquetPath.replace(/'/g, "''")}')`,
        );
        const colNames = obsCols.map((c) => c.column_name);
        assert.ok(colNames.includes("event_id"));
        assert.ok(!colNames.includes("replicate_id"));
        assert.ok(colNames.includes("notes")); // auto-promoted observation column!

        // Check events table to map (site, transect) -> event_id
        const evRows = await all<{
          event_id: number;
          site: string;
          transect: number;
        }>(
          conn,
          `SELECT event_id, site, transect FROM read_parquet('${compiled.eventsParquetPath.replace(/'/g, "''")}') ORDER BY event_id`,
        );
        assert.equal(evRows.length, 5);
        // Aborted event MID_B transect 2 MUST NOT exist in events.parquet!
        assert.ok(!evRows.some((e) => e.site === "MID_B" && Number(e.transect) === 2));

        const evNorthT1 = Number(evRows.find((e) => e.site === "NORTH_A" && Number(e.transect) === 1)!.event_id);
        const evNorthT2 = Number(evRows.find((e) => e.site === "NORTH_A" && Number(e.transect) === 2)!.event_id);
        const evMidT1 = Number(evRows.find((e) => e.site === "MID_B" && Number(e.transect) === 1)!.event_id);
        const evSouthT1 = Number(evRows.find((e) => e.site === "SOUTH_C" && Number(e.transect) === 1)!.event_id);

        // Decode surveyed.bin and verify unified zero+null & zero-only semantics!
        const binBytes = new Uint8Array(readFileSync(compiled.surveyedBinPath!));
        const idx = parseSurveyedBinDirectory(binBytes);
        assert.equal(idx.header.eventCount, 5);
        assert.equal(idx.header.hasAnySubject, true);

        const anyMask = decodeSurveyedMaskFromBuffer(binBytes, null).mask;
        const spulMask = decodeSurveyedMaskFromBuffer(binBytes, ["SPUL"]).mask;
        const megMask = decodeSurveyedMaskFromBuffer(binBytes, ["MEGSPP"]).mask;

        // NO_ORG event (evNorthT2): `_any_subject` = 1, but NO individual species fabricated!
        assert.equal(isEventSurveyed(anyMask, evNorthT2), true);
        assert.equal(isEventSurveyed(spulMask, evNorthT2), false);
        assert.equal(isEventSurveyed(megMask, evNorthT2), false);

        // MEGSPP: explicit NULL (-88) at NORTH_A T1 AND absent at MID_B T1 -> BOTH false (0)!
        // Explicit 0 at SOUTH_C T1 -> true (1)!
        assert.equal(isEventSurveyed(megMask, evNorthT1), false);
        assert.equal(isEventSurveyed(megMask, evMidT1), false);
        assert.equal(isEventSurveyed(megMask, evSouthT1), true);

        // NO_ORG and ABORTED must not appear in the subject list!
        assert.equal(idx.subjects.has("NO_ORG"), false);
        assert.equal(idx.subjects.has("ABORTED"), false);
      });
    } finally {
      tmp.removeCallback();
    }
  });

  it("handles any_missing_subjects (all-NULL excluded, ALL_ONES compression) and summary tables without subjectColumn", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      // Case A: any_missing_subjects with an all-NULL event (excluded)
      const sparseParquet = path.join(tmp.name, "sparse.parquet");
      await writeParquetFromCsv(
        [
          "site,year,haul,species,count",
          "S1,2021,1,A,5",
          "S1,2021,2,B,3",
          // All-NULL haul (e.g. unmeasured -88) -> excluded from events!
          "S1,2021,3,A,-88",
        ].join("\n"),
        path.join(tmp.name, "sparse.csv"),
        sparseParquet,
      );

      const sparseOut = path.join(tmp.name, "sparse-out");
      require("fs").mkdirSync(sparseOut, { recursive: true });
      const sparseCompiled = await compileV2ToDirectory({
        sourceParquetPath: sparseParquet,
        config: {
          joinColumn: "site",
          overlayJoinColumn: "site",
          visualizationColumns: ["count"],
          subjectColumn: "species",
          observationDetailColumns: [],
          additionalReplicateIdentifiers: ["haul"],
          withinReplicateOp: "sum",
          zeroPopulationMode: "any_missing_subjects",
          sentinelRules: [],
          exclusionRules: [],
          nodataValues: [-88],
          temporal: null,
        },
        tableName: "Sparse Seine",
        revision: 1,
        outputDir: sparseOut,
      });

      assert.equal(sparseCompiled.diagnostics.funnel.allNullExcludedEvents, 1);
      assert.equal(sparseCompiled.diagnostics.funnel.events, 2);
      const binBytes = new Uint8Array(readFileSync(sparseCompiled.surveyedBinPath!));
      const maskA = decodeSurveyedMaskFromBuffer(binBytes, ["A"]).mask;
      const maskB = decodeSurveyedMaskFromBuffer(binBytes, ["B"]).mask;
      assert.equal(isEventSurveyed(maskA, 0), true);
      assert.equal(isEventSurveyed(maskA, 1), true);
      assert.equal(isEventSurveyed(maskB, 0), true);
      assert.equal(isEventSurveyed(maskB, 1), true);

      // Case B: Summary table (subjectColumn = null, no replicates -> explicit 0 rows retained!)
      const summaryParquet = path.join(tmp.name, "summary.parquet");
      await writeParquetFromCsv(
        [
          "site,year,surfers,kayakers",
          "B1,2020,0,5",
          "B1,2021,0,0",
          "B2,2021,3,2",
        ].join("\n"),
        path.join(tmp.name, "summary.csv"),
        summaryParquet,
      );

      const summaryOut = path.join(tmp.name, "summary-out");
      require("fs").mkdirSync(summaryOut, { recursive: true });
      const summaryCompiled = await compileV2ToDirectory({
        sourceParquetPath: summaryParquet,
        config: {
          joinColumn: "site",
          overlayJoinColumn: "site",
          visualizationColumns: ["surfers", "kayakers"],
          subjectColumn: null,
          observationDetailColumns: [],
          additionalReplicateIdentifiers: [],
          withinReplicateOp: "sum",
          zeroPopulationMode: "any_missing_subjects",
          sentinelRules: [],
          exclusionRules: [],
          nodataValues: [],
          temporal: null,
        },
        tableName: "Human Use",
        revision: 1,
        outputDir: summaryOut,
      });

      assert.equal(summaryCompiled.surveyedBinPath, null);
      assert.equal(summaryCompiled.diagnostics.funnel.events, 3);
      assert.equal(summaryCompiled.diagnostics.funnel.observations, 3);
      assert.equal(summaryCompiled.diagnostics.funnel.foldedZeroRows, 0);
    } finally {
      tmp.removeCallback();
    }
  });

  it("emits UNIFORM_SUBJECT_CHECKLIST when all subjects are surveyed in 100% of events under filtered_subjects_only", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const parquetPath = path.join(tmp.name, "uniform.parquet");
      const rows = ["site,year,transect,species,count"];
      const species = ["SP1", "SP2", "SP3", "SP4", "SP5"];
      for (let t = 1; t <= 10; t++) {
        for (const sp of species) {
          rows.push(`S1,2020,${t},${sp},${sp === "SP5" ? 0 : t % 2}`);
        }
      }
      await writeParquetFromCsv(
        rows.join("\n"),
        path.join(tmp.name, "uniform.csv"),
        parquetPath,
      );

      const summary = await handleAuthoringCoverage({
        action: "authoringCoverage",
        sourceParquetRemote: `file://${parquetPath}`,
        config: {
          joinColumn: "site",
          overlayJoinColumn: "site",
          visualizationColumns: ["count"],
          subjectColumn: "species",
          observationDetailColumns: [],
          additionalReplicateIdentifiers: ["transect"],
          withinReplicateOp: "sum",
          zeroPopulationMode: "filtered_subjects_only",
          sentinelRules: [],
          exclusionRules: [],
          nodataValues: [],
          temporal: null,
        },
      });

      assert.equal(summary.coverage.universalSubjectCount, 5);
      assert.equal(summary.coverage.neverObservedSubjectCount, 1);
      assert.equal(summary.coverage.subjectCoverageQuantiles?.min, 1);
      assert.equal(summary.coverage.subjectCoverageQuantiles?.max, 1);
      const codes = new Set(summary.warnings.map((w) => w.code));
      assert.ok(codes.has("UNIFORM_SUBJECT_CHECKLIST"));
      assert.ok(codes.has("SUBJECTS_NEVER_OBSERVED"));
    } finally {
      tmp.removeCallback();
    }
  });

  it("auto-promotes zero-filled numeric observation columns and subject-attribute columns without shattering events, and avoids flagging rare positive species as sentinels", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const parquetPath = path.join(tmp.name, "real_world_shapes.parquet");
      const rows = [
        "site,year,transect,level,species,common_name,count,row_biomass_kgt,notes",
      ];
      // 120 transects x 2 levels = 240 events.
      // RARE is observed once (119/120 > 99% zeros!) — must NOT be flagged as sentinel.
      // NO_ORG and HSTE are 100% zeros — both flagged, with NO_ORG ranked first.
      for (let t = 1; t <= 120; t++) {
        for (const lvl of ["BOT", "CAN"]) {
          rows.push(
            `S1,2020,${t},${lvl},COMMON,Kelp Bass,3,1.5,good vis`,
            `S1,2020,${t},${lvl},RARE,Rare Fish,${t === 1 && lvl === "BOT" ? 1 : 0},${t === 1 && lvl === "BOT" ? 0.4 : 0},`,
            `S1,2020,${t},${lvl},NO_ORG,No Organisms,0,0,empty pass`,
            `S1,2020,${t},${lvl},HSTE,Unseen Code,0,0,`,
          );
        }
      }
      await writeParquetFromCsv(
        rows.join("\n"),
        path.join(tmp.name, "real_world_shapes.csv"),
        parquetPath,
      );

      const outDir = path.join(tmp.name, "out");
      const compiled = await compileV2ToDirectory({
        sourceParquetPath: parquetPath,
        config: {
          joinColumn: "site",
          overlayJoinColumn: "site",
          visualizationColumns: ["count"],
          subjectColumn: "species",
          observationDetailColumns: [],
          additionalReplicateIdentifiers: ["transect"],
          withinReplicateOp: "sum",
          zeroPopulationMode: "filtered_subjects_only",
          sentinelRules: [],
          exclusionRules: [],
          nodataValues: [],
          temporal: null,
        },
        tableName: "Real World Shapes",
        revision: 1,
        outputDir: outDir,
      });

      // Events stay at 240 (120 transects x 2 levels); neither row_biomass_kgt
      // nor common_name shattered events!
      assert.equal(compiled.diagnostics.funnel.events, 240);
      assert.equal(compiled.diagnostics.funnel.replicates, 120);
      assert.equal(compiled.diagnostics.coverage.universalSubjectCount, 4);

      // Sentinel candidates: NO_ORG first, HSTE second, RARE NOT flagged!
      const candVals = compiled.diagnostics.sentinels.candidates.map(
        (c) => c.value,
      );
      assert.deepEqual(candVals, ["NO_ORG", "HSTE"]);
      assert.ok(
        compiled.diagnostics.sentinels.candidates[0].sampleNotes.includes(
          "empty pass",
        ),
      );

      // Verify row_biomass_kgt and common_name landed on observations.parquet, not events.parquet.
      await withDuckDb(async (conn) => {
        const evCols = (
          await all<{ column_name: string }>(
            conn,
            `DESCRIBE SELECT * FROM read_parquet('${compiled.eventsParquetPath}')`,
          )
        ).map((r) => r.column_name);
        const obsCols = (
          await all<{ column_name: string }>(
            conn,
            `DESCRIBE SELECT * FROM read_parquet('${compiled.observationsParquetPath}')`,
          )
        ).map((r) => r.column_name);
        assert.ok(evCols.includes("level"));
        assert.ok(!evCols.includes("row_biomass_kgt"));
        assert.ok(!evCols.includes("common_name"));
        assert.ok(obsCols.includes("row_biomass_kgt"));
        assert.ok(obsCols.includes("common_name"));
        assert.ok(!obsCols.includes("replicate_id"));
      });
    } finally {
      tmp.removeCallback();
    }
  });

  it("assigns shared replicate_id via DENSE_RANK when additionalReplicateIdentifiers is empty and a survey column varies within a visit", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const parquetPath = path.join(tmp.name, "visit_level.parquet");
      // 2 visits: (S1, 2022-05-01) and (S1, 2023-05-01).
      // Each visit has 2 method_code values ("IP", "GSES") -> 4 events,
      // but because additionalReplicateIdentifiers is [], replicate_id MUST
      // group by (site, date) -> 2 replicates, NOT 4!
      const csv = [
        "site,date,method_code,species,count",
        "S1,2022-05-01,IP,PISASTER,4",
        "S1,2022-05-01,IP,KATHARINA,1",
        "S1,2022-05-01,GSES,PISASTER,2",
        "S1,2022-05-01,GSES,EVASTERIAS,1",
        "S1,2023-05-01,IP,PISASTER,6",
        "S1,2023-05-01,IP,KATHARINA,3",
        "S1,2023-05-01,GSES,EVASTERIAS,5",
        "S1,2023-05-01,GSES,KATHARINA,2",
      ].join("\n");
      await writeParquetFromCsv(
        csv,
        path.join(tmp.name, "visit_level.csv"),
        parquetPath,
      );

      const outDir = path.join(tmp.name, "out");
      const compiled = await compileV2ToDirectory({
        sourceParquetPath: parquetPath,
        config: {
          joinColumn: "site",
          overlayJoinColumn: "site",
          visualizationColumns: ["count"],
          subjectColumn: "species",
          observationDetailColumns: [],
          additionalReplicateIdentifiers: [],
          withinReplicateOp: "sum",
          zeroPopulationMode: "any_missing_subjects",
          sentinelRules: [],
          exclusionRules: [],
          nodataValues: [],
          temporal: {
            version: 1,
            granularity: "row",
            nativeResolution: "day",
            coverage: {
              kind: "interval",
              start: "2022-05-01",
              end: "2023-05-01",
              precision: "day",
            },
            mapping: {
              type: "row",
              startColumn: "_when_start",
              endColumn: "_when_end",
              sourceColumns: {
                kind: "instant",
                column: "date",
                format: "iso",
              },
            },
          },
        },
        tableName: "Visit Level Replicates",
        revision: 1,
        outputDir: outDir,
      });

      assert.equal(compiled.diagnostics.funnel.events, 4);
      assert.equal(compiled.diagnostics.funnel.replicates, 2);

      await withDuckDb(async (conn) => {
        const repRows = await all<{ replicate_id: number; ev_cnt: number }>(
          conn,
          `SELECT replicate_id, COUNT(*)::INTEGER AS ev_cnt
           FROM read_parquet('${compiled.eventsParquetPath}')
           GROUP BY replicate_id
           ORDER BY replicate_id`,
        );
        assert.deepEqual(repRows, [
          { replicate_id: 0, ev_cnt: 2 },
          { replicate_id: 1, ev_cnt: 2 },
        ]);
      });
    } finally {
      tmp.removeCallback();
    }
  });

  it("matches stringified numeric exclusion values on DOUBLE columns and warns on non-numeric exclusion values", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const parquetPath = path.join(tmp.name, "numeric_excl.parquet");
      const csv = [
        "site,month,species,estimatedcover",
        "S1,1,SP_A,-88.0",
        "S1,1,SP_B,12.5",
        "S1,2,SP_A,25.0",
        "S1,2,SP_B,-88.0",
      ].join("\n");
      await writeParquetFromCsv(
        csv,
        path.join(tmp.name, "numeric_excl.csv"),
        parquetPath,
      );

      const summary = await handleAuthoringCoverage({
        action: "authoringCoverage",
        sourceParquetRemote: `file://${parquetPath}`,
        config: {
          joinColumn: "site",
          overlayJoinColumn: "site",
          visualizationColumns: ["estimatedcover"],
          subjectColumn: "species",
          observationDetailColumns: [],
          additionalReplicateIdentifiers: ["month"],
          withinReplicateOp: "sum",
          zeroPopulationMode: "any_missing_subjects",
          sentinelRules: [],
          exclusionRules: [
            {
              id: "drop-neg88",
              label: "Drop -88 sentinel cover",
              conditions: [
                { column: "estimatedcover", op: "in", values: ["-88"] },
              ],
            },
            {
              id: "bad-month-strings",
              label: "Non-numeric months on BIGINT column",
              conditions: [
                { column: "month", op: "in", values: ["Aug", "Dec"] },
              ],
            },
          ],
          nodataValues: [],
          temporal: null,
        },
      });

      // Stringified "-88" MUST match DOUBLE -88.0 rows (2 rows dropped)!
      assert.equal(summary.funnel.exclusions.totalDroppedRows, 2);
      assert.equal(summary.funnel.exclusions.perRule[0].droppedRows, 2);
      assert.equal(summary.funnel.exclusions.perRule[1].droppedRows, 0);
      assert.equal(summary.funnel.retainedRows, 2);

      // Non-numeric strings on BIGINT `month` emit EXCLUSION_TYPE_MISMATCH.
      const mismatch = summary.warnings.find(
        (w) => w.code === "EXCLUSION_TYPE_MISMATCH",
      );
      assert.ok(mismatch, "expected EXCLUSION_TYPE_MISMATCH warning");
      assert.deepEqual(mismatch.details?.columns, ["month"]);
    } finally {
      tmp.removeCallback();
    }
  });

  it("promotes row-index columns, compound *notes columns, case-variant FDs, and reverse-FD synonym columns to observations.parquet", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const parquetPath = path.join(tmp.name, "partition_cleanup.parquet");
      // 30 rows across 3 visits; column00 is a 1..30 row index;
      // lengthnotes / identificationnotes are compound notes columns;
      // common_name has capitalization inconsistency ("kelp bass" vs "Kelp Bass");
      // species_synonym has spelling typos per species (forward FD fails, reverse FD holds!).
      const rows = [
        "column00,site,year,species,common_name,species_synonym,lengthnotes,identificationnotes,count",
      ];
      let idx = 1;
      for (const yr of [2021, 2022, 2023]) {
        rows.push(
          `${idx++},S1,${yr},SP_A,Kelp Bass,Paralabrax clathratus,ok,clear,4`,
          `${idx++},S1,${yr},SP_A,kelp bass,Paralabrax clathratuss,note2,,2`,
          `${idx++},S1,${yr},SP_B,Vermilion Rockfish,Sebastes miniatus,,good,5`,
          `${idx++},S1,${yr},SP_B,Vermilion Rockfish,Sebastes minatus,fast,,1`,
          `${idx++},S1,${yr},SP_C,California Sheephead,Semicossyphus pulcher,,,3`,
          `${idx++},S1,${yr},SP_C,california sheephead,Semicossyphus pulcherr,juv,,2`,
          `${idx++},S1,${yr},SP_D,Garibaldi,Hypsypops rubicundus,,,6`,
          `${idx++},S1,${yr},SP_D,Garibaldi,Hypsypops rubicunduss,,,1`,
        );
      }
      await writeParquetFromCsv(
        rows.join("\n"),
        path.join(tmp.name, "partition_cleanup.csv"),
        parquetPath,
      );

      const outDir = path.join(tmp.name, "out");
      const compiled = await compileV2ToDirectory({
        sourceParquetPath: parquetPath,
        config: {
          joinColumn: "site",
          overlayJoinColumn: "site",
          visualizationColumns: ["count"],
          subjectColumn: "species",
          observationDetailColumns: [],
          additionalReplicateIdentifiers: [],
          withinReplicateOp: "sum",
          zeroPopulationMode: "any_missing_subjects",
          sentinelRules: [],
          exclusionRules: [],
          nodataValues: [],
          temporal: {
            version: 1,
            granularity: "row",
            nativeResolution: "year",
            coverage: {
              kind: "interval",
              start: "2021",
              end: "2023",
              precision: "year",
            },
            mapping: {
              type: "row",
              startColumn: "_when_start",
              endColumn: "_when_end",
              sourceColumns: {
                kind: "instant",
                column: "year",
                format: "year",
              },
            },
          },
        },
        tableName: "Partition Cleanup",
        revision: 1,
        outputDir: outDir,
      });

      // Exactly 3 visits -> 3 events and 3 replicates (zero event bloat!).
      assert.equal(compiled.diagnostics.funnel.events, 3);
      assert.equal(compiled.diagnostics.funnel.replicates, 3);
      assert.deepEqual(
        compiled.diagnostics.replicates.withinEventVaryingSurveyColumns,
        [],
      );

      await withDuckDb(async (conn) => {
        const evCols = (
          await all<{ column_name: string }>(
            conn,
            `DESCRIBE SELECT * FROM read_parquet('${compiled.eventsParquetPath}')`,
          )
        ).map((r) => r.column_name);
        const obsCols = (
          await all<{ column_name: string }>(
            conn,
            `DESCRIBE SELECT * FROM read_parquet('${compiled.observationsParquetPath}')`,
          )
        ).map((r) => r.column_name);
        for (const col of [
          "column00",
          "common_name",
          "species_synonym",
          "lengthnotes",
          "identificationnotes",
        ]) {
          assert.ok(!evCols.includes(col), `${col} should not be on events.parquet`);
          assert.ok(obsCols.includes(col), `${col} should be on observations.parquet`);
        }
      });
    } finally {
      tmp.removeCallback();
    }
  });

  it("preserves explicit zero rows in observations.parquet when withinReplicateOp is mean", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const parquetPath = path.join(tmp.name, "mean_zeros.parquet");
      // Within replicate (S1, T1), SP_A has both 0 and 10 -> within-replicate mean MUST be 5,
      // not 10, so the explicit 0 row must NOT be folded away!
      const csv = [
        "site,transect,species,cover",
        "S1,T1,SP_A,0",
        "S1,T1,SP_A,10",
        "S1,T2,SP_A,0",
      ].join("\n");
      await writeParquetFromCsv(
        csv,
        path.join(tmp.name, "mean_zeros.csv"),
        parquetPath,
      );

      const outDir = path.join(tmp.name, "out");
      const compiled = await compileV2ToDirectory({
        sourceParquetPath: parquetPath,
        config: {
          joinColumn: "site",
          overlayJoinColumn: "site",
          visualizationColumns: ["cover"],
          subjectColumn: "species",
          observationDetailColumns: [],
          additionalReplicateIdentifiers: ["transect"],
          withinReplicateOp: "mean",
          zeroPopulationMode: "filtered_subjects_only",
          sentinelRules: [],
          exclusionRules: [],
          nodataValues: [],
          temporal: null,
        },
        tableName: "Mean Explicit Zeros",
        revision: 1,
        outputDir: outDir,
      });

      assert.equal(compiled.diagnostics.funnel.foldedZeroRows, 0);
      assert.equal(compiled.diagnostics.funnel.observations, 3);
    } finally {
      tmp.removeCallback();
    }
  });

  it("emits MISSING_CONFIGURED_COLUMNS warning when config references nonexistent columns", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const parquetPath = path.join(tmp.name, "missing_cols.parquet");
      const csv = [
        "site,Transect_n,species,Size_cm,Count",
        "S1,1,SP_A,10,4",
        "S1,2,SP_A,12,6",
      ].join("\n");
      await writeParquetFromCsv(
        csv,
        path.join(tmp.name, "missing_cols.csv"),
        parquetPath,
      );

      const summary = await handleAuthoringCoverage({
        action: "authoringCoverage",
        sourceParquetRemote: `file://${parquetPath}`,
        config: {
          joinColumn: "site",
          overlayJoinColumn: "site",
          visualizationColumns: ["Count", "Amount"],
          subjectColumn: "species",
          observationDetailColumns: ["Size_cm", "Sex_Age"],
          additionalReplicateIdentifiers: ["Transect"],
          requiredFilterColumns: ["Size_bin_cm"],
          withinReplicateOp: "sum",
          zeroPopulationMode: "any_missing_subjects",
          sentinelRules: [],
          exclusionRules: [],
          nodataValues: [],
          temporal: null,
        },
      });

      const missing = summary.warnings.find(
        (w) => w.code === "MISSING_CONFIGURED_COLUMNS",
      );
      assert.ok(missing, "expected MISSING_CONFIGURED_COLUMNS warning");
      assert.deepEqual(
        new Set(missing.details?.columns as string[]),
        new Set(["Amount", "Sex_Age", "Transect", "Size_bin_cm"]),
      );
    } finally {
      tmp.removeCallback();
    }
  });

  it("matches compile mode bit-for-bit when running in preview mode (with and without excluded events and dimension split)", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const parquetPath = path.join(tmp.name, "parity.parquet");
      const csv = [
        "site,survey_year,transect,campus,species,count,notes",
        "S1,2020,T1,UCSB,SP_A,5,ok",
        "S1,2020,T1,UCSB,SP_B,0,",
        "S1,2020,T2,UCSB,NO_ORG,0,empty",
        "S1,2021,T1,UCSC,SP_A,0,",
        "S1,2021,T1,UCSC,SP_B,3,",
        "S2,2020,T1,UCSC,ABORTED,0,aborted pass",
        "S2,2020,T1,UCSC,SP_A,2,",
        "S2,2021,T1,UCSC,SP_A,-999,",
        "S2,2021,T2,UCSC,SP_B,7,",
      ].join("\n");
      await writeParquetFromCsv(
        csv,
        path.join(tmp.name, "parity.csv"),
        parquetPath,
      );

      for (const withAborted of [false, true]) {
        const config: DataTableV2Config = {
          joinColumn: "site",
          overlayJoinColumn: "site",
          visualizationColumns: ["count"],
          subjectColumn: "species",
          observationDetailColumns: [],
          additionalReplicateIdentifiers: ["transect"],
          withinReplicateOp: "sum",
          zeroPopulationMode: "filtered_subjects_only",
          sentinelRules: [
            {
              id: "zero-no-org",
              column: "species",
              effect: "zero",
              values: ["NO_ORG"],
            },
            ...(withAborted
              ? [
                  {
                    id: "null-aborted",
                    column: "species",
                    effect: "null" as const,
                    values: ["ABORTED"],
                  },
                ]
              : []),
          ],
          exclusionRules: [],
          nodataValues: [-999],
          temporal: {
            version: 1,
            granularity: "row",
            coverage: {
              kind: "interval",
              start: "2020",
              end: "2022",
              precision: "year",
            },
            nativeResolution: "year",
            defaultViewResolution: "year",
            supportedViewResolutions: ["year"],
            mapping: {
              type: "row",
              startColumn: "_when_start",
              endColumn: "_when_end",
              sourceColumns: {
                kind: "instant",
                column: "survey_year",
                format: "year",
              },
            },
            authoredBy: "admin",
          },
        };

        for (const dimCol of [null, "campus"]) {
          const [compiledSummary, previewSummary] = await Promise.all([
            withDuckDb(async (conn) => {
              const ctx = await buildV2SourcePipeline(conn, {
                sourceParquetPath: parquetPath,
                config,
                mode: "compile",
              });
              assert.equal(ctx.hasSurveyedPairsTable, true);
              return computeAuthoringCoverageSummary(conn, ctx, {
                startTimeMs: 0,
                siteMatrixDimensionColumn: dimCol,
              });
            }),
            withDuckDb(async (conn) => {
              const ctx = await buildV2SourcePipeline(conn, {
                sourceParquetPath: parquetPath,
                config,
                mode: "preview",
              });
              assert.equal(ctx.hasSurveyedPairsTable, false);
              return computeAuthoringCoverageSummary(conn, ctx, {
                startTimeMs: 0,
                siteMatrixDimensionColumn: dimCol,
              });
            }),
          ]);

          const norm = (s: typeof compiledSummary) => {
            const copy = JSON.parse(JSON.stringify(s));
            copy.computedAt = "";
            copy.durationMs = 0;
            if (copy.siteMatrix.dimensionValues) {
              const dv = copy.siteMatrix.dimensionValues as string[];
              copy.siteMatrix.cells = copy.siteMatrix.cells
                .map((c: number[]) => [...c.slice(0, 6), dv[c[6]]])
                .sort(
                  (a: [number, number, ...unknown[]], b: [number, number, ...unknown[]]) =>
                    a[0] - b[0] ||
                    a[1] - b[1] ||
                    String(a[6]).localeCompare(String(b[6])),
                );
              copy.siteMatrix.dimensionValues = [...dv].sort();
            }
            return copy;
          };

          assert.equal(compiledSummary.timeline.nativeHistogram?.resolution, "year");
          assert.ok(
            (compiledSummary.timeline.nativeHistogram?.buckets.length ?? 0) > 0,
            "nativeHistogram should contain non-empty buckets",
          );
          assert.deepEqual(
            norm(previewSummary),
            norm(compiledSummary),
            `preview vs compile mismatch (withAborted=${withAborted}, dimCol=${dimCol})`,
          );
        }
      }
    } finally {
      tmp.removeCallback();
    }
  });

  it("writes _source_row CSV line numbers and emits withinEventVaryingDetails with row pointers", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const csvPath = path.join(tmp.name, "input.csv");
      const parquetPath = path.join(tmp.name, "source.parquet");
      writeFileSync(
        csvPath,
        [
          "site,year,transect,depth,site_name_old,classcode,count",
          // Line 2 & 3: SITE_B clean transect
          "SITE_B,2022,1,10.5,OLD_B,SP_A,4",
          "SITE_B,2022,1,10.5,OLD_B,SP_B,2",
          // Line 4 & 5: SITE_A transect where depth differs (12.0 vs 12.5) and site_name_old has blank vs value
          "SITE_A,2022,1,12.0,OLD_A1,SP_A,5",
          "SITE_A,2022,1,12.5,,SP_B,3",
          // Line 6: SITE_A second clean transect
          "SITE_A,2022,2,8.0,OLD_A1,SP_A,1",
        ].join("\n"),
      );

      const processed = await processCsvWithDuckDb(csvPath, parquetPath, {
        delimiter: ",",
        hasHeaderRow: true,
        joinColumn: "site",
        overlayJoinColumn: "site",
        name: "Test",
      });
      assert.equal(processed.rowCount, 5);
      assert.ok(!processed.headers.includes(SOURCE_ROW_COLUMN));

      const stats = await computeColumnStatsFromParquet(parquetPath, "Test", {
        column: "site",
        overlayColumn: "site",
        distinctCount: 2,
      });
      assert.ok(!stats.columns.some((c) => c.attribute === SOURCE_ROW_COLUMN));

      const config: DataTableV2Config = {
        joinColumn: "site",
        overlayJoinColumn: "site",
        visualizationColumns: ["count"],
        subjectColumn: "classcode",
        additionalReplicateIdentifiers: ["transect"],
        observationDetailColumns: [],
        temporal: {
          mode: "derived",
          mapping: {
            kind: "year",
            yearColumn: "year",
            startColumn: "_when_start",
            endColumn: "_when_end",
          },
          precision: "year",
          minYear: 2022,
          maxYear: 2022,
          parsedRows: 5,
          unparsedRows: 0,
        },
        zeroPopulationMode: "any_missing_subjects",
        withinReplicateOp: "sum",
        exclusionRules: [],
        nodataValues: [],
        sentinelRules: [],
        replicateLabel: "transect",
        replicateLabelCustom: null,
        derivedProductVersion: 2,
      };

      const summary = await withDuckDb(async (conn) => {
        const ctx = await buildV2SourcePipeline(conn, {
          sourceParquetPath: parquetPath,
          config,
          mode: "preview",
        });
        assert.equal(ctx.hasSourceRowColumn, true);
        return computeAuthoringCoverageSummary(conn, ctx, { startTimeMs: 0 });
      });

      assert.deepEqual(
        [...summary.replicates.withinEventVaryingSurveyColumns].sort(),
        ["depth", "site_name_old"],
      );
      const details = summary.replicates.withinEventVaryingDetails ?? [];
      assert.equal(details.length, 2);

      const depthDetail = details.find((d) => d.column === "depth")!;
      assert.equal(depthDetail.varyingReplicateCount, 1);
      assert.equal(depthDetail.totalReplicateCount, 3);
      assert.equal(depthDetail.varianceKind, "values_differ");
      assert.equal(depthDetail.samplePointers.length, 1);
      assert.ok(isSourceRowPointer(depthDetail.samplePointers[0]));
      // Original CSV lines 4 and 5 are the conflicting SITE_A transect 1 rows!
      assert.deepEqual(depthDetail.samplePointers[0].sourceRows, [4, 5]);
      assert.equal(depthDetail.samplePointers[0].parquetRows.length, 2);

      const oldSiteDetail = details.find((d) => d.column === "site_name_old")!;
      assert.equal(oldSiteDetail.varyingReplicateCount, 1);
      assert.equal(oldSiteDetail.varianceKind, "null_and_value");
      assert.deepEqual(oldSiteDetail.samplePointers[0].sourceRows, [4, 5]);

      const warn = summary.warnings.find(
        (w) => w.code === "WITHIN_EVENT_VARYING_COLUMNS",
      );
      assert.ok(warn && (warn.samplePointers?.length ?? 0) >= 2);
    } finally {
      tmp.removeCallback();
    }
  });

  it("spot-checks a species repeated on one replicate instead of every species on it", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const parquetPath = path.join(tmp.name, "repeat_subject.parquet");
      const csv = [
        "site,transect,species,count",
        "S1,T1,SP_A,10",
        "S1,T1,SP_A,20",
        "S1,T1,SP_B,5",
        "S2,T1,SP_C,1",
        "S2,T1,SP_D,1",
        "S2,T1,SP_E,1",
        "S2,T1,SP_F,1",
        "S2,T1,SP_G,1",
      ].join("\n");
      await writeParquetFromCsv(
        csv,
        path.join(tmp.name, "repeat_subject.csv"),
        parquetPath,
      );

      const summary = await handleAuthoringCoverage({
        action: "authoringCoverage",
        sourceParquetRemote: `file://${parquetPath}`,
        config: {
          joinColumn: "site",
          overlayJoinColumn: "site",
          visualizationColumns: ["count"],
          subjectColumn: "species",
          observationDetailColumns: [],
          additionalReplicateIdentifiers: ["transect"],
          withinReplicateOp: "sum",
          zeroPopulationMode: "filtered_subjects_only",
          sentinelRules: [],
          exclusionRules: [],
          nodataValues: [],
          temporal: null,
        },
      });

      assert.equal(summary.replicates.spotChecksGroupedBySubject, true);
      assert.equal(summary.replicates.multiRowReplicateCount, 1);
      assert.equal(summary.replicates.multiRowGroupCount, 1);
      assert.equal(summary.replicates.spotChecks.length, 1);
      const example = summary.replicates.spotChecks[0];
      assert.equal(example.subject, "SP_A");
      assert.equal(example.joinKey, "S1");
      assert.equal(example.replicateIdentifiers.transect, "T1");
      assert.equal(example.observationCount, 2);
      assert.equal(example.withinSum, 30);
      assert.equal(example.withinMean, 15);
      assert.equal(example.valueColumn, "count");
      assert.ok(example.samplePointer, "expected samplePointer on spotCheck");
      assert.deepEqual(example.samplePointer.parquetRows, [0, 1]);
      assert.equal(example.samplePointer.totalMatchingRows, 2);
      assert.deepEqual(example.samplePointer.highlightColumns, [
        "count",
        "site",
        "transect",
        "species",
      ]);
    } finally {
      tmp.removeCallback();
    }
  });

  it("diversifies inline spot-checks across replicates and pages all multi-row groups with search", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const csv = [
        "site,transect,species,count",
        // S1/T1 has 3 repeated species (would previously monopolize top 5)
        "S1,T1,SP_A,10",
        "S1,T1,SP_A,20",
        "S1,T1,SP_B,5",
        "S1,T1,SP_B,7",
        "S1,T1,SP_C,2",
        "S1,T1,SP_C,4",
        // S2/T2 has 1 repeated species
        "S2,T2,SP_D,3",
        "S2,T2,SP_D,9",
        "S2,T2,SP_D,6",
        // S3/T3 has only single-row species (not multi-row)
        "S3,T3,SP_E,11",
      ].join("\n");
      const csvPath = path.join(tmp.name, "source.csv");
      const parquetPath = path.join(tmp.name, "source.parquet");
      await writeParquetFromCsv(csv, csvPath, parquetPath);
      const config: DataTableV2Config = {
        joinColumn: "site",
        overlayJoinColumn: "site",
        visualizationColumns: ["count"],
        subjectColumn: "species",
        observationDetailColumns: [],
        additionalReplicateIdentifiers: ["transect"],
        withinReplicateOp: "sum",
        zeroPopulationMode: "filtered_subjects_only",
        sentinelRules: [],
        exclusionRules: [],
        nodataValues: [],
        temporal: null,
      };

      const summary = await handleAuthoringCoverage({
        action: "authoringCoverage",
        sourceParquetRemote: `file://${parquetPath}`,
        config,
      });

      assert.equal(summary.replicates.totalReplicates, 3);
      assert.equal(summary.replicates.multiRowReplicateCount, 2);
      assert.equal(summary.replicates.multiRowGroupCount, 4);
      assert.equal(summary.replicates.multiRowJoinKeyCount, 2);
      assert.deepEqual(summary.replicates.multiRowJoinKeys, [
        { value: "S1", replicateCount: 1 },
        { value: "S2", replicateCount: 1 },
      ]);
      // Diversified top-5 picks one from S2/T2 and one from S1/T1 before repeating S1/T1
      assert.equal(summary.replicates.spotChecks.length, 4);
      assert.equal(summary.replicates.spotChecks[0].joinKey, "S2");
      assert.equal(summary.replicates.spotChecks[1].joinKey, "S1");

      // Paged service: page 1 (limit 2, offset 0)
      const page1 = await handleReplicateSpotChecks({
        action: "replicateSpotChecks",
        sourceParquetRemote: `file://${parquetPath}`,
        config,
        offset: 0,
        limit: 2,
      });
      assert.equal(page1.totalGroups, 4);
      assert.equal(page1.totalReplicates, 2);
      assert.equal(page1.allReplicatesCount, 3);
      assert.equal(page1.totalJoinKeys, 2);
      assert.deepEqual(page1.joinKeys, [
        { value: "S1", replicateCount: 1 },
        { value: "S2", replicateCount: 1 },
      ]);
      assert.equal(page1.groupedBySubject, true);
      assert.equal(page1.items.length, 2);
      assert.equal(page1.hasMore, true);
      assert.equal(page1.items[0].joinKey, "S2");
      assert.equal(page1.items[0].observationCount, 3);
      assert.ok(page1.items[0].samplePointer);

      // Page 2 (limit 2, offset 2)
      const page2 = await handleReplicateSpotChecks({
        action: "replicateSpotChecks",
        sourceParquetRemote: `file://${parquetPath}`,
        config,
        offset: 2,
        limit: 2,
      });
      assert.equal(page2.items.length, 2);
      assert.equal(page2.hasMore, false);

      // Search filter narrows by species/site
      const searched = await handleReplicateSpotChecks({
        action: "replicateSpotChecks",
        sourceParquetRemote: `file://${parquetPath}`,
        config,
        offset: 0,
        limit: 25,
        search: "sp_b",
      });
      assert.equal(searched.totalGroups, 1);
      assert.equal(searched.totalReplicates, 1);
      assert.equal(searched.totalJoinKeys, 1);
      assert.deepEqual(searched.joinKeys, [{ value: "S1", replicateCount: 1 }]);
      assert.equal(searched.items[0].subject, "SP_B");
    } finally {
      tmp.removeCallback();
    }
  });

  it("pages excluded source rows on demand without storing ordinals on the coverage summary", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const csv = [
        "site,classcode,depth",
        "A,KEEP,1",
        "B,DELETE,2",
        "C,KEEP,3",
        "D,DELETE,20",
        "E,other,4",
      ].join("\n");
      const csvPath = path.join(tmp.name, "source.csv");
      const parquetPath = path.join(tmp.name, "source.parquet");
      writeFileSync(csvPath, csv);
      const escapedCsv = csvPath.replace(/'/g, "''");
      const escapedParquet = parquetPath.replace(/'/g, "''");
      await withDuckDb(async (conn) => {
        await run(
          conn,
          `COPY (
             SELECT site, classcode, depth, src_line AS "_source_row"
             FROM (
               SELECT *, (row_number() OVER ())::BIGINT + 1 AS src_line
               FROM read_csv('${escapedCsv}', header=true, auto_detect=true)
             )
             ORDER BY src_line
           ) TO '${escapedParquet}' (FORMAT PARQUET)`,
        );
      });

      const deleteRule = {
        id: "ex-delete",
        label: "Exclude DELETE QA rows",
        conditions: [
          {
            column: "classcode",
            op: "in" as const,
            values: ["delete"],
            caseInsensitive: true,
          },
        ],
      };
      const siteRule = {
        id: "ex-site",
        label: "Drop site E",
        conditions: [
          { column: "site", op: "in" as const, values: ["E"] },
        ],
      };
      const depthRule = {
        id: "ex-depth",
        label: "Deep rows",
        conditions: [{ column: "depth", op: "gt" as const, value: 10 }],
      };

      const remote = `file://${parquetPath}`;
      const union = await handleExcludedSourceRows({
        action: "excludedSourceRows",
        sourceParquetRemote: remote,
        rules: [deleteRule, siteRule],
        offset: 0,
        limit: 2,
      });
      assert.equal(union.total, 3);
      assert.equal(union.rows.length, 2);
      assert.equal(union.hasMore, true);
      assert.equal(union.offset, 0);
      assert.deepEqual(union.highlightColumns, ["classcode", "site"]);

      const page2 = await handleExcludedSourceRows({
        action: "excludedSourceRows",
        sourceParquetRemote: remote,
        rules: [deleteRule, siteRule],
        offset: 2,
        limit: 2,
      });
      assert.equal(page2.rows.length, 1);
      assert.equal(page2.hasMore, false);
      assert.deepEqual(
        [...union.rows, ...page2.rows].map((row) => row.parquetRow),
        [1, 3, 4],
      );
      assert.deepEqual(
        [...union.rows, ...page2.rows].map((row) => row.sourceRow),
        [3, 5, 6],
      );

      const depthOnly = await handleExcludedSourceRows({
        action: "excludedSourceRows",
        sourceParquetRemote: remote,
        rules: [depthRule],
      });
      assert.equal(depthOnly.total, 1);
      assert.deepEqual(depthOnly.rows, [{ parquetRow: 3, sourceRow: 5 }]);
      assert.deepEqual(depthOnly.highlightColumns, ["depth"]);

      const summary = await handleAuthoringCoverage({
        action: "authoringCoverage",
        sourceParquetRemote: remote,
        config: {
          joinColumn: "site",
          overlayJoinColumn: "site",
          visualizationColumns: ["depth"],
          subjectColumn: null,
          observationDetailColumns: [],
          additionalReplicateIdentifiers: [],
          withinReplicateOp: "sum",
          zeroPopulationMode: "any_missing_subjects",
          sentinelRules: [],
          exclusionRules: [deleteRule, siteRule],
          nodataValues: [],
          temporal: null,
        },
      });
      assert.equal(summary.funnel.exclusions.totalDroppedRows, 3);
      assert.equal(summary.funnel.exclusions.perRule[0].droppedRows, 2);
      assert.equal(summary.funnel.exclusions.perRule[1].droppedRows, 1);
      assert.equal(
        JSON.stringify(summary.funnel.exclusions).includes("parquet"),
        false,
      );
    } finally {
      tmp.removeCallback();
    }
  });

  it("pins row-level tally weightColumn to observations, computes spot-check weighted means, and suppresses zero-fill mismatch on mean tables", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const parquetPath = path.join(tmp.name, "source.parquet");
      await withDuckDb(async (conn) => {
        await run(
          conn,
          `COPY (
            SELECT * FROM (VALUES
              ('SITE_A', '2024-06-01', 1, 'STRPUR', 2.0, 1),
              ('SITE_A', '2024-06-01', 1, 'STRPUR', 10.0, 9),
              ('SITE_A', '2024-06-01', 2, 'STRPUR', 4.0, 5),
              ('SITE_B', '2024-06-01', 1, 'STRPUR', 6.0, 0),
              ('SITE_B', '2024-06-01', 1, 'STRPUR', 8.0, 4)
            ) AS t(site, survey_date, transect, species, size_cm, tally)
          ) TO '${parquetPath.replace(/'/g, "''")}' (FORMAT PARQUET)`,
        );
      });

      await withDuckDb(async (conn) => {
        const ctx = await buildV2SourcePipeline(conn, {
          sourceParquetPath: parquetPath,
          config: {
            joinColumn: "site",
            overlayJoinColumn: "site",
            visualizationColumns: ["size_cm"],
            subjectColumn: "species",
            observationDetailColumns: [],
            additionalReplicateIdentifiers: ["transect"],
            withinReplicateOp: "mean",
            zeroPopulationMode: "filtered_subjects_only",
            weightColumn: "tally",
            acrossReplicateWeighting: "weighted",
            sentinelRules: [],
            exclusionRules: [],
            nodataValues: [],
            temporal: {
              version: 1,
              granularity: "row",
              coverage: {
                kind: "interval",
                start: "2024-01-01",
                end: "2024-12-31",
                precision: "day",
              },
              nativeResolution: "day",
              mapping: {
                type: "row",
                startColumn: "_when_start",
                endColumn: "_when_end",
                sourceColumns: {
                  kind: "instant",
                  column: "survey_date",
                  format: "iso",
                },
              },
            },
          },
        });

        // `tally` has low cardinality (5) and varies within replicate, yet must
        // be pinned to observations.parquet without splitting events or warning.
        assert.equal(ctx.weightColumn, "tally");
        assert.equal(ctx.acrossReplicateWeighting, "weighted");
        assert.equal(ctx.observationColumns.includes("tally"), true);
        assert.equal(ctx.eventColumns.includes("tally"), false);
        assert.equal(ctx.withinEventVaryingSurveyColumns.length, 0);
        assert.equal(ctx.stats.eventCount, 3);
        assert.equal(ctx.stats.replicateCount, 3);

        const summary = await computeAuthoringCoverageSummary(conn, ctx, {
          tableName: "invertebrate_size",
        });

        assert.equal(summary.coverage.weightColumn, "tally");
        assert.equal(summary.coverage.acrossReplicateWeighting, "weighted");
        // No bogus suggestion to switch a `mean` size table to `any_missing_subjects`
        assert.equal(summary.coverage.modeMismatchSuggested, null);
        assert.equal(
          summary.warnings.some((w) => w.code === "ZERO_POPULATION_MODE_MISMATCH"),
          false,
        );
        // Non-positive weight warning surfaces for the tally=0 row
        const nonPosWarn = summary.warnings.find(
          (w) => w.code === "WEIGHT_COLUMN_NON_POSITIVE",
        );
        assert.ok(nonPosWarn);
        assert.equal(nonPosWarn.severity, "warning");
        assert.equal(nonPosWarn.details?.nonPositiveRowCount, 1);

        // Spot checks report exact weighted mean & weight sum
        const siteASpot = summary.replicates.spotChecks.find(
          (s) => s.joinKey === "SITE_A" && s.replicateIdentifiers.transect === "1",
        );
        assert.ok(siteASpot);
        assert.equal(siteASpot.weightColumn, "tally");
        assert.equal(siteASpot.withinMean, 6);
        assert.ok(
          Math.abs((siteASpot.withinWeightedMean ?? 0) - 9.2) < 1e-9,
          `expected 9.2, got ${siteASpot.withinWeightedMean}`,
        );
        assert.equal(siteASpot.withinWeightSum, 10);

        const stats = await computeV2ColumnStats(conn, ctx, {
          tableName: "invertebrate_size",
          summary,
        });
        assert.equal(stats.v2.weightColumn, "tally");
        assert.equal(stats.v2.acrossReplicateWeighting, "weighted");
      });
    } finally {
      tmp.removeCallback();
    }
  });

  it("handles event-level and observation-level effort weights on sum tables correctly", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      // 1. Event-level area weight (constant per survey): stays in events.parquet & still folds zeros
      const eventWeightedPath = path.join(tmp.name, "event_weighted.parquet");
      // 2. Observation-level effort weight (varies per species within survey): promotes to observations.parquet & preserves explicit zeros
      const obsWeightedPath = path.join(tmp.name, "obs_weighted.parquet");

      await withDuckDb(async (conn) => {
        await run(
          conn,
          `COPY (
            SELECT * FROM (VALUES
              ('SITE_A', '2024-01-01', 'PISOCH', 2.0, 100.0),
              ('SITE_A', '2024-01-01', 'STRPUR', 0.0, 100.0),
              ('SITE_A', '2024-06-01', 'PISOCH', 0.0, 50.0),
              ('SITE_A', '2024-06-01', 'STRPUR', 1.0, 50.0)
            ) AS t(site, survey_date, species, density, area_m2)
          ) TO '${eventWeightedPath.replace(/'/g, "''")}' (FORMAT PARQUET)`,
        );
        await run(
          conn,
          `COPY (
            SELECT * FROM (VALUES
              ('SITE_A', '2024-01-01', 'WOLF_EEL', 0.0, 6),
              ('SITE_A', '2024-01-01', 'KELP_BASS', 5.0, 18),
              ('SITE_A', '2024-06-01', 'WOLF_EEL', 1.0, 12),
              ('SITE_A', '2024-06-01', 'KELP_BASS', 0.0, 18)
            ) AS t(site, survey_date, species, count_val, transect_n)
          ) TO '${obsWeightedPath.replace(/'/g, "''")}' (FORMAT PARQUET)`,
        );
      });

      await withDuckDb(async (conn) => {
        const ctx1 = await buildV2SourcePipeline(conn, {
          sourceParquetPath: eventWeightedPath,
          config: {
            joinColumn: "site",
            overlayJoinColumn: "site",
            visualizationColumns: ["density"],
            subjectColumn: "species",
            observationDetailColumns: [],
            additionalReplicateIdentifiers: [],
            withinReplicateOp: "sum",
            zeroPopulationMode: "filtered_subjects_only",
            weightColumn: "area_m2",
            acrossReplicateWeighting: "equal", // normalized to "weighted" for sum + weightColumn
            sentinelRules: [],
            exclusionRules: [],
            nodataValues: [],
            temporal: {
              version: 1,
              granularity: "row",
              coverage: {
                kind: "interval",
                start: "2024-01-01",
                end: "2024-12-31",
                precision: "day",
              },
              nativeResolution: "day",
              mapping: {
                type: "row",
                startColumn: "_when_start",
                endColumn: "_when_end",
                sourceColumns: {
                  kind: "instant",
                  column: "survey_date",
                  format: "iso",
                },
              },
            },
          },
        });
        assert.equal(ctx1.weightColumn, "area_m2");
        assert.equal(ctx1.acrossReplicateWeighting, "weighted");
        assert.equal(ctx1.eventColumns.includes("area_m2"), true);
        assert.equal(ctx1.observationColumns.includes("area_m2"), false);
        assert.equal(ctx1.stats.foldedZeroRows, 2);

        const ctx2 = await buildV2SourcePipeline(conn, {
          sourceParquetPath: obsWeightedPath,
          config: {
            joinColumn: "site",
            overlayJoinColumn: "site",
            visualizationColumns: ["count_val"],
            subjectColumn: "species",
            observationDetailColumns: [],
            additionalReplicateIdentifiers: [],
            withinReplicateOp: "sum",
            zeroPopulationMode: "filtered_subjects_only",
            weightColumn: "transect_n",
            acrossReplicateWeighting: "weighted",
            sentinelRules: [],
            exclusionRules: [],
            nodataValues: [],
            temporal: {
              version: 1,
              granularity: "row",
              coverage: {
                kind: "interval",
                start: "2024-01-01",
                end: "2024-12-31",
                precision: "day",
              },
              nativeResolution: "day",
              mapping: {
                type: "row",
                startColumn: "_when_start",
                endColumn: "_when_end",
                sourceColumns: {
                  kind: "instant",
                  column: "survey_date",
                  format: "iso",
                },
              },
            },
          },
        });
        assert.equal(ctx2.weightColumn, "transect_n");
        assert.equal(ctx2.acrossReplicateWeighting, "weighted");
        assert.equal(ctx2.observationColumns.includes("transect_n"), true);
        assert.equal(ctx2.eventColumns.includes("transect_n"), false);
        assert.equal(ctx2.withinEventVaryingSurveyColumns.length, 0);
        // Zero rows MUST stay in observations.parquet so WOLF_EEL's transect_n=6 is preserved
        assert.equal(ctx2.stats.foldedZeroRows, 0);
        assert.equal(ctx2.stats.observationCount, 4);
      });
    } finally {
      tmp.removeCallback();
    }
  });

  it("emits WEIGHT_COLUMN_NON_NUMERIC error when weightColumn is a string column", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const parquetPath = path.join(tmp.name, "non_num_weight.parquet");
      await withDuckDb(async (conn) => {
        await run(
          conn,
          `COPY (
            SELECT * FROM (VALUES
              ('SITE_A', 'STRPUR', 4.0, 'heavy'),
              ('SITE_A', 'STRPUR', 6.0, 'light')
            ) AS t(site, species, size_cm, label_w)
          ) TO '${parquetPath.replace(/'/g, "''")}' (FORMAT PARQUET)`,
        );
      });

      await withDuckDb(async (conn) => {
        const ctx = await buildV2SourcePipeline(conn, {
          sourceParquetPath: parquetPath,
          config: {
            joinColumn: "site",
            overlayJoinColumn: "site",
            visualizationColumns: ["size_cm"],
            subjectColumn: "species",
            observationDetailColumns: [],
            additionalReplicateIdentifiers: [],
            withinReplicateOp: "mean",
            zeroPopulationMode: "filtered_subjects_only",
            weightColumn: "label_w",
            acrossReplicateWeighting: "weighted",
            sentinelRules: [],
            exclusionRules: [],
            nodataValues: [],
            temporal: null,
          },
        });
        assert.equal(ctx.weightColumn, null);
        assert.equal(ctx.acrossReplicateWeighting, "equal");
        const summary = await computeAuthoringCoverageSummary(conn, ctx, {
          tableName: "bad_weight",
        });
        const warn = summary.warnings.find(
          (w) => w.code === "WEIGHT_COLUMN_NON_NUMERIC",
        );
        assert.ok(warn);
        assert.equal(warn.severity, "error");
      });
    } finally {
      tmp.removeCallback();
    }
  });

  it("supports mixed per-column calculations where one value column (count) weights another (fish_tl)", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const parquetPath = path.join(tmp.name, "kfm_fish_mixed.parquet");
      await withDuckDb(async (conn) => {
        await run(
          conn,
          `COPY (
            SELECT * FROM (VALUES
              ('NAPLES', 'T4', 'CPUN', 1,   20.0, 0.115),
              ('NAPLES', 'T4', 'CPUN', 6,   15.0, 0.289),
              ('NAPLES', 'T4', 'CPUN', 500, 16.0, 29.299),
              ('NAPLES', 'T4', 'CPUN', 11,  25.0, 2.478),
              ('NAPLES', 'T1', 'PCLA', 0,   NULL, 0.0)
            ) AS t(site, transect, classcode, count, fish_tl, row_biomass)
          ) TO '${parquetPath.replace(/'/g, "''")}' (FORMAT PARQUET)`,
        );
      });

      await withDuckDb(async (conn) => {
        const ctx = await buildV2SourcePipeline(conn, {
          sourceParquetPath: parquetPath,
          config: {
            joinColumn: "site",
            overlayJoinColumn: "site",
            visualizationColumns: ["count", "fish_tl", "row_biomass"],
            subjectColumn: "classcode",
            observationDetailColumns: [],
            additionalReplicateIdentifiers: ["transect"],
            withinReplicateOp: "sum",
            columnCalculations: {
              count: { withinReplicateOp: "sum" },
              fish_tl: {
                withinReplicateOp: "mean",
                weightColumn: "count",
                acrossReplicateWeighting: "weighted",
              },
              row_biomass: { withinReplicateOp: "sum" },
            },
            zeroPopulationMode: "filtered_subjects_only",
            sentinelRules: [],
            exclusionRules: [],
            nodataValues: [],
            temporal: null,
          },
        });

        assert.deepEqual(ctx.columnCalculations, {
          count: { withinReplicateOp: "sum" },
          fish_tl: {
            withinReplicateOp: "mean",
            weightColumn: "count",
            acrossReplicateWeighting: "weighted",
          },
          row_biomass: { withinReplicateOp: "sum" },
        });
        assert.deepEqual(ctx.weightColumns, ["count"]);
        assert.equal(ctx.observationColumns.includes("count"), true);
        assert.equal(ctx.observationColumns.includes("fish_tl"), true);
        assert.equal(ctx.observationColumns.includes("row_biomass"), true);
        // Zero-count row with NULL fish_tl folds into surveyed.bin cleanly
        // because mean columns never zero-fill from surveyed.bin.
        assert.equal(ctx.stats.foldedZeroRows, 1);
        assert.equal(ctx.stats.observationCount, 4);

        const summary = await computeAuthoringCoverageSummary(conn, ctx, {
          tableName: "kfm_fish",
        });
        assert.deepEqual(summary.coverage.columnCalculations, ctx.columnCalculations);
        const spot = summary.replicates.spotChecks.find((s) => s.subject === "CPUN");
        assert.ok(spot);
        assert.equal(spot.perColumn?.count?.withinSum, 518);
        assert.equal(spot.perColumn?.fish_tl?.weightColumn, "count");
        assert.equal(spot.perColumn?.fish_tl?.withinWeightSum, 518);
        const expectedWeightedTl = (1 * 20 + 6 * 15 + 500 * 16 + 11 * 25) / 518;
        assert.ok(
          Math.abs((spot.perColumn?.fish_tl?.withinWeightedMean ?? 0) - expectedWeightedTl) < 1e-6,
        );
        assert.ok(
          Math.abs((spot.perColumn?.row_biomass?.withinSum ?? 0) - 32.181) < 1e-6,
        );

        const stats = await computeV2ColumnStats(conn, ctx, {
          tableName: "kfm_fish",
          summary,
        });
        assert.deepEqual(stats.v2?.columnCalculations, ctx.columnCalculations);
      });
    } finally {
      tmp.removeCallback();
    }
  });
});
