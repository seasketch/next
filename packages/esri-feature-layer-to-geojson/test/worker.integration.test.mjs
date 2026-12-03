import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { S3Client, GetObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import {
  credentials as localR2Credentials,
  endpoint as localR2Endpoint,
  packageDir as localR2PackageDir,
  spatialUploadsBucket,
  wranglerBin,
} from "../../local-r2/config.mjs";

const workerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const localR2Launcher = path.join(localR2PackageDir, "bin", "dev.mjs");

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForHttp(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      // Any HTTP response means the server is accepting connections.
      await res.arrayBuffer();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function stopProcess(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
      resolve();
    }, 5000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

/**
 * Starts a local mock ArcGIS Feature Layer server supporting:
 *   /small/0   -> 2 pages (3 features total, < 5 MiB)
 *   /large/0   -> 12 pages (~6 MiB total, triggers R2 multipart upload)
 *   /failing/0 -> metadata succeeds, page 2 fails with ArcGIS error
 */
function startMockArcgisServer() {
  const pad = "x".repeat(1000);

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    res.setHeader("content-type", "application/json");

    if (url.pathname === "/small/0") {
      res.end(JSON.stringify({ name: "Artificial Reef Locations in Florida" }));
      return;
    }
    if (url.pathname === "/small/0/query") {
      if (url.searchParams.get("returnIdsOnly") === "true") {
        res.end(JSON.stringify({ objectIdFieldName: "OBJECTID", objectIds: [1] }));
        return;
      }
      const where = url.searchParams.get("where") || "";
      if (where === "1>0") {
        res.end(
          JSON.stringify({
            type: "FeatureCollection",
            exceededTransferLimit: true,
            features: [
              {
                type: "Feature",
                id: 1,
                geometry: { type: "Point", coordinates: [-82.5, 27.5] },
                properties: { OBJECTID: 1, NAME: "Reef A" },
              },
              {
                type: "Feature",
                id: 2,
                geometry: { type: "Point", coordinates: [-82.4, 27.6] },
                properties: { OBJECTID: 2, NAME: "Reef B" },
              },
            ],
          })
        );
        return;
      }
      res.end(
        JSON.stringify({
          type: "FeatureCollection",
          exceededTransferLimit: false,
          features: [
            {
              type: "Feature",
              id: 3,
              geometry: { type: "Point", coordinates: [-82.3, 27.7] },
              properties: { OBJECTID: 3, NAME: "Reef C" },
            },
          ],
        })
      );
      return;
    }
    if (url.pathname.endsWith("/queryAttachments")) {
      res.end(JSON.stringify({ attachmentGroups: [] }));
      return;
    }

    if (url.pathname === "/large/0") {
      res.end(JSON.stringify({ name: "Large Multipart Layer" }));
      return;
    }
    if (url.pathname === "/large/0/query") {
      if (url.searchParams.get("returnIdsOnly") === "true") {
        res.end(JSON.stringify({ objectIdFieldName: "OBJECTID", objectIds: [1] }));
        return;
      }
      const where = url.searchParams.get("where") || "";
      const match = /OBJECTID>(\d+)/.exec(where);
      const startId = match ? Number(match[1]) + 1 : 1;
      const pageSize = 500;
      const maxId = 6000; // 12 pages * ~540 KB = ~6.5 MiB (> 5 MiB R2 multipart threshold)
      const endId = Math.min(startId + pageSize - 1, maxId);
      const features = [];
      for (let id = startId; id <= endId; id++) {
        features.push({
          type: "Feature",
          id,
          geometry: { type: "Point", coordinates: [-82.0, 27.0] },
          properties: { OBJECTID: id, PAYLOAD: pad },
        });
      }
      res.end(
        JSON.stringify({
          type: "FeatureCollection",
          exceededTransferLimit: endId < maxId,
          features,
        })
      );
      return;
    }

    if (url.pathname === "/failing/0") {
      res.end(JSON.stringify({ name: "Failing Layer" }));
      return;
    }
    if (url.pathname === "/failing/0/query") {
      res.end(
        JSON.stringify({
          error: { code: 500, message: "ArcGIS service exploded" },
        })
      );
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: { code: 404, message: "Not found" } }));
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

describe("esri-feature-layer-to-geojson worker R2 integration", () => {
  let persistDir;
  let workerPort;
  let localR2Port;
  let workerChild;
  let localR2Child;
  let mockArcgis;
  let s3;

  before(async () => {
    persistDir = mkdtempSync(path.join(os.tmpdir(), "esri-export-r2-test-"));
    mockArcgis = await startMockArcgisServer();
    workerPort = await freePort();
    localR2Port = await freePort();

    let workerLogs = "";
    workerChild = spawn(
      process.execPath,
      [
        wranglerBin,
        "dev",
        "--ip",
        "127.0.0.1",
        "--port",
        String(workerPort),
        "--persist-to",
        persistDir,
        "--inspector-port",
        "0",
        "--no-show-interactive-dev-session",
      ],
      {
        cwd: workerDir,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
      }
    );
    workerChild.stdout.on("data", (d) => (workerLogs += d.toString()));
    workerChild.stderr.on("data", (d) => (workerLogs += d.toString()));

    try {
      await waitForHttp(`http://127.0.0.1:${workerPort}/`);
    } catch (err) {
      throw new Error(`${err.message}\nWorker logs:\n${workerLogs}`);
    }

    let r2Logs = "";
    localR2Child = spawn(process.execPath, [localR2Launcher], {
      cwd: localR2PackageDir,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        LOCAL_R2_IP: "127.0.0.1",
        LOCAL_R2_PORT: String(localR2Port),
        LOCAL_R2_PERSIST_TO: persistDir,
      },
    });
    localR2Child.stdout.on("data", (d) => (r2Logs += d.toString()));
    localR2Child.stderr.on("data", (d) => (r2Logs += d.toString()));

    try {
      await waitForHttp(`http://127.0.0.1:${localR2Port}/`);
    } catch (err) {
      throw new Error(`${err.message}\nlocal-r2 logs:\n${r2Logs}`);
    }

    s3 = new S3Client({
      region: "auto",
      endpoint: localR2Endpoint(localR2Port),
      forcePathStyle: true,
      requestChecksumCalculation: "WHEN_REQUIRED",
      credentials: localR2Credentials,
    });
  });

  after(async () => {
    await Promise.all([
      stopProcess(workerChild),
      stopProcess(localR2Child),
      new Promise((resolve) => mockArcgis?.server.close(() => resolve())),
    ]);
    if (persistDir) {
      rmSync(persistDir, { recursive: true, force: true });
    }
  });

  test("store=true writes exported GeoJSON into R2 staging bucket readable by S3 API", async () => {
    const location = `${mockArcgis.baseUrl}/small/0`;
    const res = await fetch(
      `http://127.0.0.1:${workerPort}/?store=true&location=${encodeURIComponent(location)}&includeAttachments=true`
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.match(
      body.key,
      /^[0-9a-f-]+\/Artificial Reef Locations in Florida\.geojson\.json$/
    );

    // Fetch via S3-compatible R2 API, matching spatial-uploads-handler's getObject()
    const obj = await s3.send(
      new GetObjectCommand({
        Bucket: spatialUploadsBucket,
        Key: body.key,
      })
    );
    const geojson = JSON.parse(await obj.Body.transformToString());
    assert.equal(geojson.type, "FeatureCollection");
    assert.equal(geojson.features.length, 3);
    assert.deepEqual(
      geojson.features.map((f) => f.properties.NAME),
      ["Reef A", "Reef B", "Reef C"]
    );
  });

  test("store=true streams >5 MiB layer via R2 multipart upload", async () => {
    const location = `${mockArcgis.baseUrl}/large/0`;
    const res = await fetch(
      `http://127.0.0.1:${workerPort}/?store=true&location=${encodeURIComponent(location)}`
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.match(body.key, /^[0-9a-f-]+\/Large Multipart Layer\.geojson\.json$/);

    const obj = await s3.send(
      new GetObjectCommand({
        Bucket: spatialUploadsBucket,
        Key: body.key,
      })
    );
    assert.ok(
      (obj.ContentLength ?? 0) > 5 * 1024 * 1024,
      `Expected multipart object > 5 MiB, got ${obj.ContentLength}`
    );
    const geojson = JSON.parse(await obj.Body.transformToString());
    assert.equal(geojson.type, "FeatureCollection");
    assert.equal(geojson.features.length, 6000);
    assert.equal(geojson.features[0].id, 1);
    assert.equal(geojson.features[5999].id, 6000);
  });

  test("store=true returns HTTP 400 and writes nothing when ArcGIS query fails", async () => {
    const beforeList = await s3.send(
      new ListObjectsV2Command({ Bucket: spatialUploadsBucket })
    );
    const beforeCount = beforeList.Contents?.length ?? 0;

    const location = `${mockArcgis.baseUrl}/failing/0`;
    const res = await fetch(
      `http://127.0.0.1:${workerPort}/?store=true&location=${encodeURIComponent(location)}`
    );
    assert.equal(res.status, 400);
    const text = await res.text();
    assert.match(text, /ArcGIS service exploded/);

    const afterList = await s3.send(
      new ListObjectsV2Command({ Bucket: spatialUploadsBucket })
    );
    assert.equal(afterList.Contents?.length ?? 0, beforeCount);
  });

  test("store=false returns complete multi-page GeoJSON with accurate content-length", async () => {
    const location = `${mockArcgis.baseUrl}/small/0`;
    const res = await fetch(
      `http://127.0.0.1:${workerPort}/?location=${encodeURIComponent(location)}`,
      { headers: { "accept-encoding": "identity" } }
    );
    assert.equal(res.status, 200);
    const raw = await res.text();
    const contentLengthHeader = res.headers.get("content-length");
    if (contentLengthHeader !== null) {
      assert.equal(Number(contentLengthHeader), Buffer.byteLength(raw, "utf8"));
    }
    assert.equal(res.headers.get("x-seasketch-pages"), "2");
    const geojson = JSON.parse(raw);
    assert.equal(geojson.type, "FeatureCollection");
    assert.equal(geojson.features.length, 3);
    assert.deepEqual(
      geojson.features.map((f) => f.properties.NAME),
      ["Reef A", "Reef B", "Reef C"]
    );
  });
});
