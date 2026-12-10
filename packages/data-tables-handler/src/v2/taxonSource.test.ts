import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "fs";
import * as path from "path";
import { dirSync } from "tmp";
import {
  buildTaxonSourceParquet,
  organismConfigForTaxonSource,
  readTaxonSourceAsClassRows,
} from "./taxonSource";

describe("taxonSource", () => {
  it("normalizes a taxon CSV into taxon-source.parquet and reads it back as class rows", async () => {
    const tmp = dirSync({ unsafeCleanup: true });
    try {
      const csvPath = path.join(tmp.name, "taxa.csv");
      const parquetPath = path.join(tmp.name, "taxon-source.parquet");
      writeFileSync(
        csvPath,
        [
          "classcode,species_definition,common_name,genus,species,aphia_id,notes",
          "SPUL,Semicossyphus pulcher,California sheephead,Semicossyphus,pulcher,276227,Reef predator",
          "PCLA,Paralabrax clathratus,Kelp bass,Paralabrax,clathratus,282035,Kelp forest",
          // Duplicate code filling missing description on second row:
          "SMYS,Sebastes mystinus,Blue rockfish,Sebastes,mystinus,,",
          "SMYS,,,,,,Schooling rockfish",
        ].join("\n"),
      );

      const config = {
        column: "classcode",
        valueKind: "code" as const,
        classJoinColumn: "CLASSCODE", // case-insensitive header resolution
        roles: {
          classcode: "code" as const,
          species_definition: "scientificName" as const,
          common_name: "commonName" as const,
          genus: "genus" as const,
          species: "species" as const,
          aphia_id: "wormsAphiaId" as const,
          notes: "description" as const,
        },
      };

      const res = await buildTaxonSourceParquet(csvPath, config, parquetPath);
      assert.equal(res.rowCount, 4);
      assert.equal(res.distinctCodes, 3);

      const rows = await readTaxonSourceAsClassRows(parquetPath);
      assert.equal(rows.length, 3);
      const smys = rows.find((r) => r.code === "SMYS");
      assert.ok(smys);
      assert.equal(smys.scientificName, "Sebastes mystinus");
      assert.equal(smys.commonName, "Blue rockfish");
      assert.equal(smys.description, "Schooling rockfish");
      assert.equal(smys.classJoinColumn, "classcode");

      const normalizedCfg = organismConfigForTaxonSource(config);
      assert.equal(normalizedCfg.classJoinColumn, "code");
      assert.equal(normalizedCfg.column, "classcode");
      assert.equal(normalizedCfg.roles.scientificName, "scientificName");
    } finally {
      tmp.removeCallback();
    }
  });
});
