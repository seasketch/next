import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { generateKeyPair, SignJWT, type KeyLike } from "jose";
import { handleClassifiedRequest } from "../src/gateway";
import { classifyResource, resourceAclEnabled } from "../src/resource";

const uuid = "11111111-1111-1111-1111-111111111111";
const projectJson = `projects/router-test/public/${uuid}.json`;
const subdivided = "projects/router-test/subdivided/42-output.fgb";

let testPrivateKey: KeyLike;

beforeAll(async () => {
  testPrivateKey = (await generateKeyPair("RS256")).privateKey;
  await env.TILES_BUCKET.put(projectJson, '{"raw":true}', {
    httpMetadata: { contentType: "application/json" },
  });
  await env.TILES_BUCKET.put(subdivided, "subdivided");
  await env.TILES_BUCKET.put("router-fixture.fgb", "fixture");
});

describe("host-aware router", () => {
  it("serves opaque JSON on uploads without confusing it with TileJSON", async () => {
    const uploads = await SELF.fetch(
      `https://uploads.seasketch.org/${projectJson}`,
    );
    expect(uploads.status).toBe(200);
    expect(await uploads.json()).toEqual({ raw: true });

    const tiles = await SELF.fetch(
      `https://tiles.seasketch.org/${projectJson}`,
    );
    expect(tiles.status).toBe(404);
  });

  it("keeps root fixtures and data-library content public", async () => {
    const fixture = await SELF.fetch(
      "https://uploads.seasketch.org/router-fixture.fgb",
    );
    expect(fixture.status).toBe(200);
    expect(await fixture.text()).toBe("fixture");
  });

  it("routes fixture PMTiles ZXY through TilesBackend on the tiles host", async () => {
    // Missing archive → TilesBackend 404 body, not ObjectBackend "Object not found".
    const tiles = await SELF.fetch(
      "https://tiles.seasketch.org/crdss-cells-6/0/0/0.pbf",
    );
    expect(tiles.status).toBe(404);
    expect(await tiles.text()).toBe("Tileset not found");

    // Same path on uploads stays an opaque object key.
    const uploads = await SELF.fetch(
      "https://uploads.seasketch.org/crdss-cells-6/0/0/0.pbf",
    );
    expect(uploads.status).toBe(404);
    expect(await uploads.text()).toBe("Object not found");
  });

  it("routes dataLibrary/gmw-global TileJSON through TilesBackend", async () => {
    const tiles = await SELF.fetch(
      "https://tiles.seasketch.org/dataLibrary/gmw-global.json",
    );
    expect(tiles.status).toBe(404);
    expect(await tiles.text()).toBe("Tileset not found");

    const uploads = await SELF.fetch(
      "https://uploads.seasketch.org/dataLibrary/gmw-global.json",
    );
    expect(uploads.status).toBe(404);
    expect(await uploads.text()).toBe("Object not found");
  });

  it("keeps a raw .pmtiles download on ObjectBackend", async () => {
    const tiles = await SELF.fetch(
      "https://tiles.seasketch.org/dataLibrary/gmw-global.pmtiles",
    );
    expect(tiles.status).toBe(404);
    expect(await tiles.text()).toBe("Object not found");
  });

  it("routes fixture MRT ZXY through TilesBackend on the tiles host", async () => {
    const tiles = await SELF.fetch(
      "https://tiles.seasketch.org/raster-array/gmw-global/0/0/0.mrt",
    );
    expect(tiles.status).toBe(404);
    expect(await tiles.text()).toBe("Tileset not found");

    const uploads = await SELF.fetch(
      "https://uploads.seasketch.org/raster-array/gmw-global/0/0/0.mrt",
    );
    expect(uploads.status).toBe(404);
    expect(await uploads.text()).toBe("Object not found");
  });

  it("routes legacy Replace-tiles TileJSON through TilesBackend", async () => {
    // Without projects/ prefix, .json must still be synthesized TileJSON —
    // not an ObjectBackend lookup for a literal .json key.
    const legacy = `legacy-slug/public/${uuid}.json`;
    const tiles = await SELF.fetch(`https://tiles.seasketch.org/${legacy}`);
    expect(tiles.status).toBe(404);
    expect(await tiles.text()).toBe("Tileset not found");
    expect(tiles.headers.get("x-ss-tile-auth")).toMatch(/^allow:/);

    const uploads = await SELF.fetch(`https://uploads.seasketch.org/${legacy}`);
    expect(uploads.status).toBe(404);
    expect(await uploads.text()).toBe("Object not found");
  });

  it("still serves non-tile fixture objects from ObjectBackend on tiles", async () => {
    const response = await SELF.fetch(
      "https://tiles.seasketch.org/router-fixture.fgb",
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("fixture");
  });

  it("keeps subdivided uploads public while AUTH_SUBDIVIDED_ACL_ENABLED is false", async () => {
    const response = await SELF.fetch(
      `https://uploads.seasketch.org/${subdivided}`,
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("subdivided");
  });

  it("protects subdivided paths when AUTH_SUBDIVIDED_ACL_ENABLED is on", async () => {
    const resource = classifyResource(subdivided)!;
    const gatewayEnv = {
      TILES_BUCKET: env.TILES_BUCKET,
      AUTH_ACL_ENABLED: "false",
      AUTH_SUBDIVIDED_ACL_ENABLED: "true",
    } as Env;
    expect(resourceAclEnabled(gatewayEnv, resource)).toBe(true);

    const denied = await handleClassifiedRequest(
      new Request(`https://uploads.seasketch.org/${subdivided}?ns=dev-test`),
      gatewayEnv,
      {
        fetch: async () => new Response("should-not-run"),
      },
      resource,
      {
        ns: "dev-test",
        enforce: resourceAclEnabled(gatewayEnv, resource),
      },
    );
    expect(denied.status).toBe(401);
    expect(denied.headers.get("Cache-Control")).toBe("no-store");

    const token = await new SignJWT({
      type: "map-access",
      projectId: 1,
      projectSlug: "router-test",
      userId: 1,
      role: "admin",
      groups: [],
    })
      .setProtectedHeader({ alg: "RS256" })
      .setExpirationTime(Math.floor(Date.now() / 1000) + 3600)
      .sign(testPrivateKey);

    const allowed = await handleClassifiedRequest(
      new Request(`https://uploads.seasketch.org/${subdivided}?ns=dev-test`, {
        headers: { Authorization: `Bearer ${token}` },
      }),
      gatewayEnv,
      {
        fetch: async () => new Response("subdivided-ok"),
      },
      resource,
      {
        ns: "dev-test",
        enforce: resourceAclEnabled(gatewayEnv, resource),
      },
    );
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toBe("subdivided-ok");
  });

  it("bypasses Workers Caching for raw-row data-table queries", async () => {
    const table =
      `projects/router-test/public/${uuid}/dataTables/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa`;
    const response = await SELF.fetch(
      `https://uploads.seasketch.org/${table}/query?q.site=eq.PINOS&access_token=secret&ns=dev-test`,
      { headers: { Authorization: "Bearer secret" } },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      stub: "overlay-data-tables",
      pathname: `/${table}/query`,
      search: "?q.site=eq.PINOS",
      authorization: "bypass-workers-cache",
    });
  });

  it("forwards data-table csv downloads to the DATA_TABLES service", async () => {
    const table =
      `projects/router-test/public/${uuid}/dataTables/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa`;
    const response = await SELF.fetch(
      `https://uploads.seasketch.org/${table}/csv?download=Birds_v1.csv&access_token=secret&ns=dev-test`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      stub: "overlay-data-tables",
      pathname: `/${table}/csv`,
      search: "?download=Birds_v1.csv",
      authorization: "bypass-workers-cache",
    });
  });

  it("forwards data-table queries to the DATA_TABLES service after stripping credentials", async () => {
    const table =
      `projects/router-test/public/${uuid}/dataTables/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa`;
    const response = await SELF.fetch(
      `https://uploads.seasketch.org/${table}/query?groupBy=site&op=count&access_token=secret&ns=dev-test`,
      { headers: { Authorization: "Bearer secret" } },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      stub: "overlay-data-tables",
      pathname: `/${table}/query`,
      search: "?groupBy=site&op=count",
      authorization: null,
    });
  });

  it("authorizes orgQuery tables then forwards to the DATA_TABLES service", async () => {
    const table =
      `projects/router-test/public/${uuid}/dataTables/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa`;
    const response = await SELF.fetch(
      `https://uploads.seasketch.org/orgQuery?tables=${table}&q=rockfish&access_token=secret`,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      stub: "overlay-data-tables",
      pathname: "/orgQuery",
      search: `?tables=${encodeURIComponent(table)}&q=rockfish`,
      authorization: null,
    });
  });
});
