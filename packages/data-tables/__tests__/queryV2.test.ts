import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  V2QueryParseError,
  parseV2QueryParams,
  serializeV2QueryParams,
  buildV2TableUrl,
} from "../lib/queryV2.js";

describe("v2 query wire contract", () => {
  it("parses and round-trips minimal v2 queries with q.*, v.*, when.*, and pagination", () => {
    const original = {
      groupBy: "site",
      column: "count",
      within: "sum" as const,
      surveyFilters: [
        { column: "campus", op: "eq" as const, value: "UCSB" },
        { column: "depth", op: "lte" as const, value: "25" },
        { column: "notes", op: "notNull" as const },
      ],
      observationFilters: [
        {
          column: "classcode",
          op: "in" as const,
          values: ["SPUL", "SARG", "Weird, \"Taxon\""],
        },
        { column: "sex", op: "eq" as const, value: "MALE" },
      ],
      when: {
        startSec: 1577836800,
        endSec: 1609459200,
        step: "year" as const,
      },
      raw: true,
      explain: true,
      limit: 500,
      offset: 25,
      orderBy: { key: "mean", direction: "desc" as const },
    };

    const qs = serializeV2QueryParams(original);
    const parsed = parseV2QueryParams(qs);
    assert.deepEqual(parsed, original);
  });

  it("supports bare eq values, not.in, is.null, and defaults within to sum", () => {
    const parsed = parseV2QueryParams(
      "groupBy=site&column=size&q.method=not.in.(pa,PA)&q.zone=is.null&v.classcode=STRPUR"
    );
    assert.equal(parsed.groupBy, "site");
    assert.equal(parsed.column, "size");
    assert.equal(parsed.within, "sum");
    assert.equal(parsed.raw, false);
    assert.equal(parsed.explain, false);
    assert.deepEqual(parsed.surveyFilters, [
      { column: "method", op: "notIn", values: ["pa", "PA"] },
      { column: "zone", op: "isNull" },
    ]);
    assert.deepEqual(parsed.observationFilters, [
      { column: "classcode", op: "eq", value: "STRPUR" },
    ]);
  });

  it("allows raw queries without groupBy", () => {
    const parsed = parseV2QueryParams("raw=1&v.classcode=SPUL&limit=100");
    assert.equal(parsed.raw, true);
    assert.equal(parsed.explain, false);
    assert.equal(parsed.groupBy, "");
    assert.equal(parsed.limit, 100);
  });

  it("rejects malformed parameters with V2QueryParseError", () => {
    assert.throws(() => parseV2QueryParams("column=count"), V2QueryParseError);
    assert.throws(
      () => parseV2QueryParams("groupBy=site&within=max"),
      V2QueryParseError
    );
    assert.throws(
      () => parseV2QueryParams("groupBy=site&when.start=100"),
      V2QueryParseError
    );
    assert.throws(
      () => parseV2QueryParams("groupBy=site&when.start=200&when.end=100"),
      V2QueryParseError
    );
    assert.throws(
      () => parseV2QueryParams("groupBy=site&when.start=100&when.end=200&when.step=hour"),
      V2QueryParseError
    );
    assert.throws(
      () => parseV2QueryParams("groupBy=site&v.classcode=in.()"),
      V2QueryParseError
    );
    assert.throws(
      () => parseV2QueryParams("groupBy=site&orderBy=mean:sideways"),
      V2QueryParseError
    );
    assert.throws(
      () => parseV2QueryParams("groupBy=site&limit=-5"),
      V2QueryParseError
    );
    assert.throws(
      () => parseV2QueryParams("groupBy=site&acrossWeighting=pooled"),
      V2QueryParseError
    );
  });

  it("parses and round-trips weight and acrossWeighting parameters", () => {
    const parsed = parseV2QueryParams(
      "groupBy=site&column=size&within=mean&weight=count&acrossWeighting=weighted"
    );
    assert.equal(parsed.weightColumn, "count");
    assert.equal(parsed.acrossWeighting, "weighted");
    const serialized = serializeV2QueryParams(parsed);
    assert.equal(serialized.get("weight"), "count");
    assert.equal(serialized.get("acrossWeighting"), "weighted");
    assert.deepEqual(parseV2QueryParams(serialized), parsed);
  });

  it("builds canonical revisioned v2 URLs", () => {
    assert.equal(
      buildV2TableUrl("https://tiles.seasketch.org/projects/ca/public/u/dataTables/s/v2/3/", "query"),
      "https://tiles.seasketch.org/projects/ca/public/u/dataTables/s/v2/3/query"
    );
    assert.equal(
      buildV2TableUrl("https://tiles.seasketch.org/projects/ca/public/u/dataTables/s/v2/3", "diagnostics.json"),
      "https://tiles.seasketch.org/projects/ca/public/u/dataTables/s/v2/3/diagnostics.json"
    );
  });
});
