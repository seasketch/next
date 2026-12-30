import { env } from "cloudflare:workers";
import { generateKeyPair } from "jose";
import { describe, expect, it } from "vitest";
import { parquetWriteBuffer } from "hyparquet-writer";
import { encodeSurveyedBin } from "@seasketch/data-tables";
import {
  ORGANISM_SEARCH_INDEX_OPTIONS,
  ORGANISM_SIDECAR_FILES,
  catalogRowToSearchDocument,
  type OrganismCatalogRow,
} from "@seasketch/geostats-types";
import MiniSearch from "minisearch";
import type { ProjectAclDoc } from "../../src/auth/types";
import { handleDataTableQuery } from "../../src/dataTablesBackend";
import { handleClassifiedRequest } from "../../src/gateway";
import { handleObjectRequest } from "../../src/objectBackend";
import { aclNamespaceFromRequest, classifyResource } from "../../src/resource";
import {
  isV2DataTableQueryPath,
  isV2RawRequest,
  parseV2QueryPath,
} from "../../src/dataTablesV2/params";
import {
  executeOrgQuery,
  normalizeOrgQueryTableRef,
  resetOrgQueryCache,
  type OrgQueryStore,
} from "../../src/dataTables/orgQuery";

const UUID = "b2c3d4e5-f6a7-8901-bcde-f23456789012";
const SLUG = "v2-worker-test";
const TABLE_PATH = `projects/${SLUG}/public/${UUID}/dataTables/tbl-1`;
const V2_PREFIX = `${TABLE_PATH}/v2/1`;
const ORIGINAL_CSV_KEY = `${TABLE_PATH}/original.csv`;

async function writeAcl(
  ns: string,
  slug: string,
  doc: Omit<ProjectAclDoc, "slug">,
) {
  await env.TILES_BUCKET.put(
    `acl/${ns}/projects/${slug}.json`,
    JSON.stringify({ ...doc, slug }),
  );
}

async function seedV2Artifacts(prefix = V2_PREFIX) {
  const eventsBuf = parquetWriteBuffer({
    columnData: [
      { name: "event_id", data: [0, 1, 2], type: "INT32" },
      { name: "replicate_id", data: [0, 1, 2], type: "INT32" },
      { name: "site", data: ["S1", "S1", "S2"], type: "STRING" },
      {
        name: "_when_start",
        data: [
          BigInt(Math.floor(Date.UTC(2023, 5, 1) / 1000)),
          BigInt(Math.floor(Date.UTC(2023, 6, 1) / 1000)),
          BigInt(Math.floor(Date.UTC(2023, 7, 1) / 1000)),
        ],
        type: "INT64",
      },
    ],
  });
  const obsBuf = parquetWriteBuffer({
    columnData: [
      { name: "event_id", data: [0, 2], type: "INT32" },
      { name: "classcode", data: ["SPUL", "SPUL"], type: "STRING" },
      { name: "count", data: [10, 6], type: "DOUBLE" },
    ],
  });
  const mask = new Uint8Array([0b111]); // events 0, 1, 2 all surveyed
  const surveyedBytes = encodeSurveyedBin({
    eventCount: 3,
    subjects: { SPUL: mask },
    anySubject: mask,
  });
  const statsJson = JSON.stringify({
    v2: {
      subjectColumn: "classcode",
      hasSurveyedBin: true,
      withinReplicateOp: "sum",
    },
  });

  await Promise.all([
    env.TILES_BUCKET.put(`${prefix}/events.parquet`, eventsBuf),
    env.TILES_BUCKET.put(`${prefix}/observations.parquet`, obsBuf),
    env.TILES_BUCKET.put(`${prefix}/surveyed.bin`, surveyedBytes),
    env.TILES_BUCKET.put(`${prefix}/column-stats.json`, statsJson),
  ]);
}

describe("dataTablesV2 Worker routing, caching, orgQuery, and CSV download", () => {
  it("parses v2 query paths and distinguishes raw vs aggregate requests", () => {
    expect(parseV2QueryPath(`/${V2_PREFIX}/query`)).toEqual({
      tablePath: TABLE_PATH,
      revision: 1,
      revPrefix: V2_PREFIX,
    });
    expect(isV2DataTableQueryPath(`/${V2_PREFIX}/query`)).toBe(true);
    expect(parseV2QueryPath(`/${TABLE_PATH}/query`)).toBeNull();
    expect(parseV2QueryPath(`/${TABLE_PATH}/v2/0/query`)).toBeNull();

    expect(
      isV2RawRequest(new URLSearchParams("column=count&groupBy=site")),
    ).toBe(false);
    expect(
      isV2RawRequest(new URLSearchParams("column=count&groupBy=site&raw=1")),
    ).toBe(true);
    expect(
      isV2RawRequest(
        new URLSearchParams("column=count&groupBy=site&explain=1"),
      ),
    ).toBe(true);
  });

  it("serves v2 aggregate queries with immutable Cache-Control and ETag/304", async () => {
    await seedV2Artifacts();

    const url = `https://uploads.seasketch.org/${V2_PREFIX}/query?column=count&groupBy=site&v.classcode=SPUL`;
    const res = await handleDataTableQuery(new Request(url), env);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe(
      "public, max-age=86400, s-maxage=604800, immutable",
    );
    const etag = res.headers.get("ETag");
    expect(etag).toBeTruthy();

    const body = (await res.json()) as {
      groups: Array<{
        site: string;
        mean: number;
        replicatesSurveyed: number;
      }>;
    };
    const bySite = new Map(body.groups.map((g) => [g.site, g]));
    // S1: event 0 = 10, event 1 = 0 (surveyed) => mean = 5, replicatesSurveyed = 2
    // S2: event 2 = 6 => mean = 6, replicatesSurveyed = 1
    expect(bySite.get("S1")).toMatchObject({ mean: 5, replicatesSurveyed: 2 });
    expect(bySite.get("S2")).toMatchObject({ mean: 6, replicatesSurveyed: 1 });

    // Conditional GET with matching ETag returns 304.
    const res304 = await handleDataTableQuery(
      new Request(url, { headers: { "If-None-Match": etag! } }),
      env,
    );
    expect(res304.status).toBe(304);
  });

  it("serves v2 raw=1 and explain=1 with private, no-store Cache-Control", async () => {
    await seedV2Artifacts();

    const url = `https://uploads.seasketch.org/${V2_PREFIX}/query?column=count&groupBy=site&v.classcode=SPUL&raw=1&explain=1`;
    const res = await handleDataTableQuery(new Request(url), env);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");

    const body = (await res.json()) as {
      rows: Array<Record<string, unknown>>;
      replicates?: Array<{ replicateId: number; status: string }>;
    };
    expect(
      body.rows.some(
        (r) => r._replicateId === 1 && r._status === "surveyed — 0 observed",
      ),
    ).toBe(true);
    expect(body.replicates).toHaveLength(3);
  });

  it("returns 404 for missing revision and 400 for malformed v2 query params", async () => {
    const missing = await handleDataTableQuery(
      new Request(
        `https://uploads.seasketch.org/${TABLE_PATH}/v2/99/query?column=count&groupBy=site`,
      ),
      env,
    );
    expect(missing.status).toBe(404);

    // Missing required groupBy (and neither raw=1 nor explain=1) -> 400 immediately
    const badMissingGroup = await handleDataTableQuery(
      new Request(`https://uploads.seasketch.org/${V2_PREFIX}/query?column=count`),
      env,
    );
    expect(badMissingGroup.status).toBe(400);

    // Invalid within op -> 400 immediately
    const badWithin = await handleDataTableQuery(
      new Request(
        `https://uploads.seasketch.org/${V2_PREFIX}/query?column=count&groupBy=site&within=median`,
      ),
      env,
    );
    expect(badWithin.status).toBe(400);
  });

  it("normalizes and executes /orgQuery against v2 rev paths", async () => {
    resetOrgQueryCache();
    expect(normalizeOrgQueryTableRef(V2_PREFIX)).toBe(V2_PREFIX);
    expect(
      normalizeOrgQueryTableRef(
        `https://uploads.seasketch.org/${V2_PREFIX}/query`,
      ),
    ).toBe(V2_PREFIX);
    expect(normalizeOrgQueryTableRef(`/${V2_PREFIX}/events.parquet`)).toBe(
      V2_PREFIX,
    );

    const row: OrganismCatalogRow = {
      value: "SPUL",
      scientific_name: "Bodianus pulcher",
      common_name: "California Sheephead",
      common_names: ["Sheephead"],
      genus: "Bodianus",
      family: "Labridae",
      ancestor_names: ["Labridae"],
      description: null,
      inat_taxon_id: 1439813,
      worms_aphia_id: 1702292,
      search_text: "SPUL California Sheephead Bodianus pulcher",
      occurrence_count: 100,
      confidence: "high",
    };
    const mini = new MiniSearch(ORGANISM_SEARCH_INDEX_OPTIONS);
    mini.addAll([catalogRowToSearchDocument(row, "classcode")]);
    const files: Record<string, string> = {
      [`${V2_PREFIX}/${ORGANISM_SIDECAR_FILES.searchIndex}`]:
        JSON.stringify(mini),
    };
    const store: OrgQueryStore = {
      async stat(key) {
        return key in files ? { etag: `etag-${key}` } : null;
      },
      async get(key) {
        return key in files ? { text: files[key], etag: `etag-${key}` } : null;
      },
    };
    const res = await executeOrgQuery(
      {
        tables: [V2_PREFIX],
        q: "sheephead",
        limit: 10,
      },
      store,
    );
    expect(res.hits).toHaveLength(1);
    expect(res.hits[0].value).toBe("SPUL");
  });

  it("serves original.csv?download= with Content-Disposition and enforces parent-layer ACL", async () => {
    const ns = `v2-csv-${crypto.randomUUID()}`;
    await env.TILES_BUCKET.put(
      ORIGINAL_CSV_KEY,
      "site,classcode,count\nS1,SPUL,10\n",
      {
        httpMetadata: { contentType: "text/csv" },
      },
    );
    await writeAcl(ns, SLUG, {
      v: 1,
      public: [],
      rules: [],
      protected: { [UUID]: { rule: "admins_only" } },
    });

    const objectBackend = {
      fetch: (request: Request) => handleObjectRequest(request, env),
    };
    const gatewayEnv = {
      ...env,
      AUTH_ACL_ENABLED: "true",
      MAP_ACCESS_JWKS: JSON.stringify({
        keys: [
          {
            ...(await crypto.subtle.exportKey(
              "jwk",
              (await generateKeyPair("RS256")).publicKey,
            )),
            alg: "RS256",
            use: "sig",
          },
        ],
      }),
    };

    const csvUrl = `https://uploads.seasketch.org/${ORIGINAL_CSV_KEY}?ns=${ns}&download=${encodeURIComponent(
      "California Fish Transects.csv",
    )}`;

    // Protected layer without token -> 401 Unauthorized
    const resource = classifyResource(new URL(csvUrl).pathname)!;
    expect(resource).toEqual({
      kind: "published",
      key: ORIGINAL_CSV_KEY,
      slug: SLUG,
      uuid: UUID,
    });
    const denied = await handleClassifiedRequest(
      new Request(csvUrl),
      gatewayEnv,
      objectBackend,
      resource,
      { ns: aclNamespaceFromRequest(new Request(csvUrl)), enforce: true },
    );
    expect(denied.status).toBe(401);

    // Public layer -> 200 with Content-Disposition: attachment
    await writeAcl(ns, SLUG, {
      v: 1,
      public: [UUID],
      rules: [],
      protected: {},
    });
    const allowed = await handleClassifiedRequest(
      new Request(csvUrl),
      gatewayEnv,
      objectBackend,
      resource,
      { ns: aclNamespaceFromRequest(new Request(csvUrl)), enforce: true },
    );
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("Content-Disposition")).toBe(
      'attachment; filename="California Fish Transects.csv"',
    );
    expect(await allowed.text()).toContain("S1,SPUL,10");
  });

  it("applies default weightColumn & acrossReplicateWeighting from column-stats.json and respects URL overrides", async () => {
    const weightedPrefix = `${TABLE_PATH}/v2/7`;
    const eventsBuf = parquetWriteBuffer({
      columnData: [
        { name: "event_id", data: [0, 1], type: "INT32" },
        { name: "replicate_id", data: [0, 1], type: "INT32" },
        { name: "site", data: ["S1", "S1"], type: "STRING" },
      ],
    });
    const obsBuf = parquetWriteBuffer({
      columnData: [
        { name: "event_id", data: [0, 0, 1], type: "INT32" },
        { name: "classcode", data: ["STRPUR", "STRPUR", "STRPUR"], type: "STRING" },
        { name: "size_cm", data: [2, 10, 4], type: "DOUBLE" },
        { name: "count", data: [1, 9, 20], type: "DOUBLE" },
      ],
    });
    const mask = new Uint8Array([0b11]);
    const surveyedBytes = encodeSurveyedBin({
      eventCount: 2,
      subjects: { STRPUR: mask },
      anySubject: mask,
    });
    const statsJson = JSON.stringify({
      v2: {
        subjectColumn: "classcode",
        hasSurveyedBin: true,
        withinReplicateOp: "mean",
        weightColumn: "count",
        acrossReplicateWeighting: "weighted",
      },
    });
    await Promise.all([
      env.TILES_BUCKET.put(`${weightedPrefix}/events.parquet`, eventsBuf),
      env.TILES_BUCKET.put(`${weightedPrefix}/observations.parquet`, obsBuf),
      env.TILES_BUCKET.put(`${weightedPrefix}/surveyed.bin`, surveyedBytes),
      env.TILES_BUCKET.put(`${weightedPrefix}/column-stats.json`, statsJson),
    ]);

    // 1. Default from column-stats.json -> pooled weighted mean: (2*1 + 10*9 + 4*20) / 30 = 172/30
    const resDefault = await handleDataTableQuery(
      new Request(
        `https://uploads.seasketch.org/${weightedPrefix}/query?column=size_cm&groupBy=site&v.classcode=STRPUR`,
      ),
      env,
      `${weightedPrefix}/query`,
    );
    expect(resDefault.status).toBe(200);
    const bodyDefault = (await resDefault.json()) as {
      within: string;
      weightColumn?: string;
      acrossWeighting?: string;
      groups: Array<{ site: string; mean: number }>;
    };
    expect(bodyDefault.within).toBe("mean");
    expect(bodyDefault.weightColumn).toBe("count");
    expect(bodyDefault.acrossWeighting).toBe("weighted");
    expect(bodyDefault.groups[0].mean).toBeCloseTo(172 / 30, 10);

    // 2. Override acrossWeighting=equal -> (9.2 + 4.0) / 2 = 6.6
    const resEqual = await handleDataTableQuery(
      new Request(
        `https://uploads.seasketch.org/${weightedPrefix}/query?column=size_cm&groupBy=site&v.classcode=STRPUR&acrossWeighting=equal`,
      ),
      env,
      `${weightedPrefix}/query`,
    );
    expect(resEqual.status).toBe(200);
    const bodyEqual = (await resEqual.json()) as {
      groups: Array<{ site: string; mean: number }>;
    };
    expect(bodyEqual.groups[0].mean).toBeCloseTo(6.6, 10);

    // 3. Explicit empty `?weight=` disables table default -> unweighted ((2+10)/2 + 4)/2 = 5.0
    const resUnweighted = await handleDataTableQuery(
      new Request(
        `https://uploads.seasketch.org/${weightedPrefix}/query?column=size_cm&groupBy=site&v.classcode=STRPUR&weight=`,
      ),
      env,
      `${weightedPrefix}/query`,
    );
    expect(resUnweighted.status).toBe(200);
    const bodyUnweighted = (await resUnweighted.json()) as {
      weightColumn?: string;
      groups: Array<{ site: string; mean: number }>;
    };
    expect(bodyUnweighted.weightColumn).toBeUndefined();
    expect(bodyUnweighted.groups[0].mean).toBeCloseTo(5.0, 10);
  });

  it("resolves distinct per-column calculations from v2.columnCalculations by ?column=", async () => {
    const mixedPrefix =
      "projects/ca/public/layer-1/dataTables/tbl-mixed/v2/1";
    const eventsBuf = parquetWriteBuffer({
      columnData: [
        { name: "event_id", data: [0, 1, 2], type: "INT32" },
        { name: "replicate_id", data: [0, 1, 2], type: "INT32" },
        { name: "site", data: ["S1", "S1", "S1"], type: "STRING" },
      ],
    });
    // Event 0: CPUN rows (count=1, tl=20) & (count=9, tl=10) -> count sum=10, tl wmean=11.0
    // Event 1: CPUN row (count=20, tl=16) -> count sum=20, tl wmean=16.0
    // Event 2: surveyed, CPUN absent -> count=0 (sum), tl=noValue (mean)
    const obsBuf = parquetWriteBuffer({
      columnData: [
        { name: "event_id", data: [0, 0, 1], type: "INT32" },
        { name: "classcode", data: ["CPUN", "CPUN", "CPUN"], type: "STRING" },
        { name: "count", data: [1, 9, 20], type: "DOUBLE" },
        { name: "fish_tl", data: [20, 10, 16], type: "DOUBLE" },
      ],
    });
    const mask = new Uint8Array([0b111]);
    const surveyedBytes = encodeSurveyedBin({
      eventCount: 3,
      subjects: { CPUN: mask },
      anySubject: mask,
    });
    const statsJson = JSON.stringify({
      v2: {
        subjectColumn: "classcode",
        hasSurveyedBin: true,
        withinReplicateOp: "sum",
        columnCalculations: {
          count: { withinReplicateOp: "sum" },
          fish_tl: {
            withinReplicateOp: "mean",
            weightColumn: "count",
            acrossReplicateWeighting: "weighted",
          },
        },
      },
    });
    await Promise.all([
      env.TILES_BUCKET.put(`${mixedPrefix}/events.parquet`, eventsBuf),
      env.TILES_BUCKET.put(`${mixedPrefix}/observations.parquet`, obsBuf),
      env.TILES_BUCKET.put(`${mixedPrefix}/surveyed.bin`, surveyedBytes),
      env.TILES_BUCKET.put(`${mixedPrefix}/column-stats.json`, statsJson),
    ]);

    // Querying ?column=count -> sum within replicate + zero-filled across 3 events: (10 + 20 + 0) / 3 = 10
    const resCount = await handleDataTableQuery(
      new Request(
        `https://uploads.seasketch.org/${mixedPrefix}/query?column=count&groupBy=site&v.classcode=CPUN`,
      ),
      env,
      `${mixedPrefix}/query`,
    );
    expect(resCount.status).toBe(200);
    const bodyCount = (await resCount.json()) as {
      within: string;
      weightColumn?: string;
      groups: Array<{
        site: string;
        mean: number;
        replicatesSurveyed: number;
        replicatesZero: number;
        replicatesNoValue: number;
      }>;
    };
    expect(bodyCount.within).toBe("sum");
    expect(bodyCount.weightColumn).toBeUndefined();
    expect(bodyCount.groups[0].replicatesSurveyed).toBe(3);
    expect(bodyCount.groups[0].replicatesZero).toBe(1);
    expect(bodyCount.groups[0].mean).toBeCloseTo(10, 10);

    // Querying ?column=fish_tl -> mean weighted by count, pooled across the 2 observed events (absent event 2 excluded!):
    // (1*20 + 9*10 + 20*16) / (1 + 9 + 20) = 430 / 30
    const resTl = await handleDataTableQuery(
      new Request(
        `https://uploads.seasketch.org/${mixedPrefix}/query?column=fish_tl&groupBy=site&v.classcode=CPUN`,
      ),
      env,
      `${mixedPrefix}/query`,
    );
    expect(resTl.status).toBe(200);
    const bodyTl = (await resTl.json()) as {
      within: string;
      weightColumn?: string;
      acrossWeighting?: string;
      groups: Array<{
        site: string;
        mean: number;
        replicatesSurveyed: number;
        replicatesZero: number;
        replicatesNoValue: number;
      }>;
    };
    expect(bodyTl.within).toBe("mean");
    expect(bodyTl.weightColumn).toBe("count");
    expect(bodyTl.acrossWeighting).toBe("weighted");
    expect(bodyTl.groups[0].replicatesSurveyed).toBe(3);
    expect(bodyTl.groups[0].replicatesNoValue).toBe(1);
    expect(bodyTl.groups[0].mean).toBeCloseTo(430 / 30, 10);

    // Querying ?column=count with a Measurement column used as a Subject Observation Detail filter (v.fish_tl=gte.18):
    // Event 0 matches (count=1, tl=20); Event 1 (tl=16) and Event 2 (absent) both count as 0 on surveyed replicates!
    const resCountFilteredByTl = await handleDataTableQuery(
      new Request(
        `https://uploads.seasketch.org/${mixedPrefix}/query?column=count&groupBy=site&v.classcode=CPUN&v.fish_tl=gte.18`,
      ),
      env,
      `${mixedPrefix}/query`,
    );
    expect(resCountFilteredByTl.status).toBe(200);
    const bodyFiltered = (await resCountFilteredByTl.json()) as {
      within: string;
      groups: Array<{
        site: string;
        mean: number;
        replicatesSurveyed: number;
        replicatesZero: number;
        replicatesNoValue: number;
      }>;
    };
    expect(bodyFiltered.within).toBe("sum");
    expect(bodyFiltered.groups[0].replicatesSurveyed).toBe(3);
    expect(bodyFiltered.groups[0].replicatesZero).toBe(2);
    expect(bodyFiltered.groups[0].replicatesNoValue).toBe(0);
    expect(bodyFiltered.groups[0].mean).toBeCloseTo(1 / 3, 10);
  });
});
