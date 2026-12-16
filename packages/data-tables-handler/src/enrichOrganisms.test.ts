import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import MiniSearch from "minisearch";
import { ORGANISM_SEARCH_INDEX_OPTIONS } from "@seasketch/geostats-types";
import {
  classTableJoinColumn,
  enrichOrganismValues,
  joinOrganismCatalogRows,
  previewPayloadFromCatalog,
  resolveInputFromValue,
  serializeOrganismSearchIndex,
} from "./enrichOrganisms";
import type { TaxonomyClients } from "./taxonomyApis";
import { buildWormsParquet } from "./wormsParquet";

const WORMS_DWCA = join(__dirname, "..", "testdata", "worms-dwca");

const config = {
  column: "classcode",
  valueKind: "code" as const,
  classJoinColumn: "classcode",
  roles: {
    classcode: "code" as const,
    Scientific_Name: "scientificName" as const,
    Common_Name: "commonName" as const,
    taxanomic_id: "wormsAphiaId" as const,
    species_definition: "description" as const,
  },
};

function mockClients(): TaxonomyClients {
  return {
    fetch: async (url) => {
      if (url.includes("AphiaRecordByAphiaID/1702292")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            AphiaID: 1702292,
            scientificname: "Bodianus pulcher",
            valid_name: "Bodianus pulcher",
            status: "accepted",
            genus: "Bodianus",
            family: "Labridae",
          }),
        };
      }
      if (url.includes("AphiaClassificationByAphiaID/1702292")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            scientificname: "Biota",
            child: {
              scientificname: "Labridae",
              child: { scientificname: "Bodianus pulcher" },
            },
          }),
        };
      }
      if (url.includes("AphiaVernacularsByAphiaID/1702292")) {
        return {
          ok: true,
          status: 200,
          json: async () => [{ vernacular: "California Sheephead" }],
        };
      }
      if (url.includes("query.wikidata.org")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: {
              bindings: [
                { aphia: { value: "1702292" }, inat: { value: "1439813" } },
                {
                  query: { value: "Bodianus pulcher" },
                  inat: { value: "1439813" },
                },
              ],
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    },
  };
}

describe("classTableJoinColumn", () => {
  it("uses only the explicit classJoinColumn", () => {
    assert.equal(
      classTableJoinColumn(config, ["classcode", "Scientific_Name"]),
      "classcode"
    );
    assert.equal(
      classTableJoinColumn(
        { ...config, classJoinColumn: "orig_classcode" },
        ["classcode", "orig_classcode"]
      ),
      "orig_classcode"
    );
    assert.equal(
      classTableJoinColumn(
        { column: "classcode", valueKind: "code", roles: { classcode: "code" } },
        ["classcode"]
      ),
      null
    );
  });
});

describe("resolveInputFromValue", () => {
  it("reads class-table roles including AphiaID", () => {
    const input = resolveInputFromValue("SPUL", config, {
      classcode: "SPUL",
      Scientific_Name: "Bodianus pulcher",
      Common_Name: "California Sheephead",
      taxanomic_id: 1702292,
      species_definition: "Size cutoff",
    });
    assert.equal(input.scientificName, "Bodianus pulcher");
    assert.equal(input.wormsAphiaId, 1702292);
    assert.equal(input.commonName, "California Sheephead");
  });

  it("builds a scientific name from genus and species when no AphiaID is given", () => {
    const input = resolveInputFromValue(
      "AARG",
      {
        column: "classcode",
        valueKind: "code",
        classJoinColumn: "classcode",
        roles: { Genus: "genus", Species: "species" },
      },
      { classcode: "AARG", Genus: "Amphistichus", Species: "argenteus" }
    );
    assert.equal(input.scientificName, "Amphistichus argenteus");
    assert.equal(input.genus, "Amphistichus");
    assert.equal(input.species, "argenteus");
    assert.equal(input.wormsAphiaId, null);
  });

  it("reads genus and species case-insensitively and skips spp placeholders", () => {
    const input = resolveInputFromValue(
      "SEBSPP",
      {
        column: "classcode",
        valueKind: "code",
        roles: { genus: "genus", species: "species" },
      },
      { Genus: "Sebastes", Species: "spp." }
    );
    assert.equal(input.scientificName, "Sebastes");
    assert.equal(input.genus, "Sebastes");
    assert.equal(input.species, null);
  });

  it("fills genus and species from a source-table row when the join row is empty", () => {
    const input = resolveInputFromValue(
      "AARG",
      {
        column: "classcode",
        valueKind: "code",
        roles: { Genus: "genus", Species: "species" },
      },
      undefined,
      { Genus: "Amphistichus", Species: "argenteus" }
    );
    assert.equal(input.scientificName, "Amphistichus argenteus");
  });
});

describe("joinOrganismCatalogRows", () => {
  it("fills class-table names without calling APIs", () => {
    const rows = joinOrganismCatalogRows({
      values: [
        { value: "SPUL", occurrenceCount: 12 },
        { value: "boulder", occurrenceCount: 4 },
      ],
      classRows: [
        {
          classcode: "SPUL",
          Scientific_Name: "Bodianus pulcher",
          Common_Name: "California Sheephead",
          taxanomic_id: 1702292,
          species_definition: "Size cutoff 10 cm",
        },
        { classcode: "boulder", species_definition: "Substrate" },
      ],
      config,
    });
    assert.equal(rows[0].scientific_name, "Bodianus pulcher");
    assert.equal(rows[0].worms_aphia_id, 1702292);
    assert.equal(rows[0].inat_taxon_id, null);
    assert.equal(rows[0].confidence, "unresolved");
    assert.equal(rows[1].description, "Substrate");
  });
});

describe("enrichOrganismValues", () => {
  it("resolves AphiaID rows and leaves substrate unresolved without API calls", async () => {
    let fetches = 0;
    const clients = mockClients();
    const wrapped: TaxonomyClients = {
      fetch: async (url, init) => {
        fetches += 1;
        return clients.fetch(url, init);
      },
    };
    const rows = await enrichOrganismValues({
      values: [
        { value: "SPUL", occurrenceCount: 12 },
        { value: "boulder", occurrenceCount: 4 },
      ],
      classRows: [
        {
          classcode: "SPUL",
          Scientific_Name: "Bodianus pulcher",
          Common_Name: "California Sheephead",
          taxanomic_id: 1702292,
          species_definition: "Size cutoff 10 cm",
        },
        {
          classcode: "boulder",
          species_definition: "Substrate",
        },
      ],
      config,
      clients: wrapped,
    });
    const sheephead = rows.find((row) => row.value === "SPUL");
    const boulder = rows.find((row) => row.value === "boulder");
    assert.ok(sheephead);
    assert.equal(sheephead.scientific_name, "Bodianus pulcher");
    assert.equal(sheephead.inat_taxon_id, 1439813);
    assert.equal(sheephead.worms_aphia_id, 1702292);
    assert.equal(sheephead.confidence, "high");
    assert.match(sheephead.description || "", /Size cutoff/);
    assert.ok(boulder);
    assert.equal(boulder.confidence, "unresolved");
    assert.equal(boulder.inat_taxon_id, null);
    assert.ok(fetches > 0);
  });

  it("resolves genus and species from the parquet snapshot without a WoRMS ID", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "worms-enrich-name-"));
    await buildWormsParquet(WORMS_DWCA, outDir);
    const urls: string[] = [];
    const rows = await enrichOrganismValues({
      values: [{ value: "SPUL", occurrenceCount: 12 }],
      classRows: [
        {
          classcode: "SPUL",
          Genus: "Bodianus",
          Species: "pulcher",
          Common_Name: "California Sheephead",
        },
      ],
      config: {
        column: "classcode",
        valueKind: "code",
        classJoinColumn: "classcode",
        roles: {
          Genus: "genus",
          Species: "species",
          Common_Name: "commonName",
        },
      },
      clients: {
        wormsParquetDir: outDir,
        fetch: async (url) => {
          urls.push(url);
          if (
            url.includes("marinespecies.org") ||
            url.includes("/taxonomy/worms/")
          ) {
            throw new Error(`unexpected WoRMS REST ${url}`);
          }
          if (url.includes("query.wikidata.org")) {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                results: {
                  bindings: [
                    { aphia: { value: "1702292" }, inat: { value: "1439813" } },
                  ],
                },
              }),
            };
          }
          return { ok: true, status: 200, json: async () => ({}) };
        },
      },
    });
    assert.equal(rows[0].scientific_name, "Bodianus pulcher");
    assert.equal(rows[0].worms_aphia_id, 1702292);
    assert.equal(rows[0].family, "Labridae");
    assert.equal(rows[0].inat_taxon_id, 1439813);
    assert.equal(rows[0].confidence, "high");
    assert.equal(
      urls.filter(
        (url) =>
          url.includes("marinespecies.org") || url.includes("/taxonomy/worms/")
      ).length,
      0
    );
  });

  it("does not classify bare common-name Wikidata guesses without a WoRMS or scientific match", async () => {
    const clients: TaxonomyClients = {
      fetch: async (url) => {
        if (url.includes("query.wikidata.org")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              results: {
                bindings: [
                  { query: { value: "Sheephead" }, inat: { value: "99" } },
                ],
              },
            }),
          };
        }
        if (url.includes("/v1/taxa/99")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              results: [
                {
                  id: 99,
                  name: "Archosargus probatocephalus",
                  preferred_common_name: "Sheepshead",
                },
              ],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      },
    };
    const commonConfig = {
      column: "Common_Name",
      valueKind: "commonName" as const,
      roles: {},
    };
    const rows = await enrichOrganismValues({
      values: [{ value: "Sheephead", occurrenceCount: 1 }],
      config: commonConfig,
      clients,
    });
    assert.equal(rows[0].confidence, "unresolved");
    assert.equal(rows[0].inat_taxon_id, null);
    const preview = previewPayloadFromCatalog(rows, commonConfig);
    assert.equal(preview.classifiedCount, 0);
    assert.equal(preview.valueCount, 1);
  });

  it("serializes a MiniSearch index that can prefix-search sheephead", () => {
    const json = serializeOrganismSearchIndex(
      [
        {
          value: "SPUL",
          scientific_name: "Bodianus pulcher",
          common_name: "California Sheephead",
          common_names: ["Sheephead"],
          genus: "Bodianus",
          family: "Labridae",
          ancestor_names: ["Rockfishes"],
          description: null,
          inat_taxon_id: 1439813,
          worms_aphia_id: 1702292,
          search_text: "SPUL Sheephead",
          occurrence_count: 1,
          confidence: "high",
          in_data_table: true,
        },
        {
          value: "EXTRA_CSV_ONLY",
          scientific_name: "Sebastes mystinus",
          common_name: "Blue Rockfish",
          common_names: ["Blue Rockfish"],
          genus: "Sebastes",
          family: "Sebastidae",
          ancestor_names: ["Rockfishes"],
          description: null,
          inat_taxon_id: null,
          worms_aphia_id: 274775,
          search_text: "EXTRA_CSV_ONLY Blue Rockfish",
          occurrence_count: 0,
          confidence: "high",
          in_data_table: false,
        },
      ],
      "classcode"
    );
    const mini = MiniSearch.loadJSON(json, ORGANISM_SEARCH_INDEX_OPTIONS);
    const hits = mini.search("shee", ORGANISM_SEARCH_INDEX_OPTIONS.searchOptions);
    assert.equal(hits[0]?.id, "SPUL");
    const extraHits = mini.search(
      "Blue",
      ORGANISM_SEARCH_INDEX_OPTIONS.searchOptions
    );
    assert.equal(extraHits.length, 0);
  });

  it("classifies extra Taxonomic Table rows and preserves supplied names when includeExtraClassRows is true", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "worms-enrich-extra-"));
    await buildWormsParquet(WORMS_DWCA, outDir);
    const rows = await enrichOrganismValues({
      values: [
        { value: "SPUL", occurrenceCount: 5 },
        { value: "MYSTERY_CODE", occurrenceCount: 2 },
      ],
      classRows: [
        {
          classcode: "SPUL",
          Genus: "Bodianus",
          Species: "pulcher",
          Common_Name: "California Sheephead",
          Description: "Project description",
        },
        {
          classcode: "EXTRA_TAXA",
          Genus: "Bodianus",
          Species: "pulcher",
          Common_Name: "Unused CSV Sheephead",
        },
        {
          classcode: "UNRES_EXTRA",
          Common_Name: "Local Kelp Morph",
          Description: "Project-supplied note",
        },
      ],
      config: {
        column: "classcode",
        valueKind: "code",
        classJoinColumn: "classcode",
        roles: {
          Genus: "genus",
          Species: "species",
          Common_Name: "commonName",
          Description: "description",
        },
      },
      includeExtraClassRows: true,
      clients: {
        wormsParquetDir: outDir,
        fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
      },
    });
    const byVal = new Map(rows.map((r) => [r.value, r]));
    assert.equal(rows.length, 4);
    assert.equal(byVal.get("SPUL")?.in_data_table, true);
    assert.equal(byVal.get("SPUL")?.in_taxon_table, true);
    assert.equal(byVal.get("SPUL")?.supplied_common_name, "California Sheephead");
    assert.equal(byVal.get("SPUL")?.worms_aphia_id, 1702292);
    assert.equal(byVal.get("MYSTERY_CODE")?.in_data_table, true);
    assert.equal(byVal.get("MYSTERY_CODE")?.in_taxon_table, false);
    assert.equal(byVal.get("EXTRA_TAXA")?.in_data_table, false);
    assert.equal(byVal.get("EXTRA_TAXA")?.in_taxon_table, true);
    assert.equal(byVal.get("EXTRA_TAXA")?.occurrence_count, 0);
    assert.equal(byVal.get("EXTRA_TAXA")?.worms_aphia_id, 1702292);
    assert.equal(byVal.get("UNRES_EXTRA")?.in_data_table, false);
    assert.equal(byVal.get("UNRES_EXTRA")?.in_taxon_table, true);
    assert.equal(byVal.get("UNRES_EXTRA")?.common_name, "Local Kelp Morph");
    assert.equal(byVal.get("UNRES_EXTRA")?.description, "Project-supplied note");
    const preview = previewPayloadFromCatalog(rows, {
      column: "classcode",
      valueKind: "code",
      classJoinColumn: "classcode",
      roles: { Common_Name: "commonName" },
    });
    assert.equal(preview.valueCount, 2);
    assert.equal(preview.classifiedCount, 1);
    assert.equal(preview.catalogCount, 4);
    assert.equal(preview.catalogClassifiedCount, 2);
  });
});
