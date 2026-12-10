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
  parseSurveyedBinDirectory,
  type DataTableV2Config,
} from "@seasketch/data-tables";
import { all, run, withDuckDb } from "../duckDb";
import { handleAuthoringCoverage } from "./authoringCoverage";
import { compileV2ToDirectory } from "./compileV2";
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
});
