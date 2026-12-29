// Tracks whether local Compose dev images (spatial-uploads, subdivision) need
// `--build` on `npm run dev`.
//
// In dev mode, `compose-watch` (`x-initialSync: true`) syncs host handler
// output (`packages/spatial-uploads-handler/dist` and
// `packages/subdivision-worker/*.py`) into the running containers, so passing
// `--build` on every start only pays remote registry metadata/cache checks and
// occasional emulated rebuilds. We skip `--build` when the local dev image
// exists and its Dockerfile/dependency inputs have not changed since it was
// last built. Pass `--rebuild` to `npm run dev` to force a rebuild on demand.
//
// `--ci` (Playwright / GitHub Actions) does not run `compose-watch` and always
// passes `--build` directly from scripts/dev.config.mjs.
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stampDir = path.join(root, ".data", "dev-image-stamps");

export const composeBuildSpecs = {
  "spatial-uploads": {
    image: "seasketch-spatial-uploads:dev",
    inputs: [
      "packages/spatial-uploads-handler/Dockerfile",
      "packages/spatial-uploads-handler/package.json",
      "packages/geostats-types/package.json",
      "packages/metadata-parser/package.json",
      "packages/ai-data-analyst/package.json",
    ],
  },
  subdivision: {
    image: "seasketch-subdivision:dev",
    inputs: [
      "packages/subdivision-worker/Dockerfile",
      "packages/subdivision-worker/requirements.txt",
    ],
  },
};

function stampPathFor(name) {
  return path.join(stampDir, `${name}.json`);
}

function hashInputs(inputs) {
  const hash = createHash("sha256");
  for (const relPath of inputs) {
    const absPath = path.join(root, relPath);
    hash.update(relPath);
    hash.update("\0");
    if (existsSync(absPath)) {
      hash.update(readFileSync(absPath));
    } else {
      hash.update("<missing>");
    }
    hash.update("\0");
  }
  return hash.digest("hex");
}

function parseInspectOutput(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return null;
  }
  const [id, created] = trimmed.split("\t");
  const createdMs = Date.parse(created);
  if (!id || Number.isNaN(createdMs)) {
    return null;
  }
  return { id, createdMs };
}

function inspectImageAsync(image) {
  return new Promise((resolve) => {
    execFile(
      "docker",
      ["image", "inspect", "--format", "{{.Id}}\t{{.Created}}", image],
      { encoding: "utf8" },
      (error, stdout) => {
        if (error) {
          resolve(null);
          return;
        }
        resolve(parseInspectOutput(stdout));
      }
    );
  });
}

function inspectImageSync(image) {
  const result = spawnSync(
    "docker",
    ["image", "inspect", "--format", "{{.Id}}\t{{.Created}}", image],
    { encoding: "utf8" }
  );
  if (result.status !== 0) {
    return null;
  }
  return parseInspectOutput(result.stdout || "");
}

function readStamp(name) {
  const file = stampPathFor(name);
  if (!existsSync(file)) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function saveStamp(name, data) {
  mkdirSync(stampDir, { recursive: true });
  const file = stampPathFor(name);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(tmp, file);
}

export function writeComposeImageStamp(name) {
  const spec = composeBuildSpecs[name];
  if (!spec) {
    return;
  }
  const info = inspectImageSync(spec.image);
  if (!info) {
    return;
  }
  saveStamp(name, {
    image: spec.image,
    imageId: info.id,
    hash: hashInputs(spec.inputs),
  });
}

async function checkOne(name, forceRebuild) {
  const spec = composeBuildSpecs[name];
  if (!spec) {
    return { name, rebuild: false };
  }
  if (forceRebuild) {
    return { name, rebuild: true, reason: "--rebuild" };
  }
  const info = await inspectImageAsync(spec.image);
  if (!info) {
    return { name, rebuild: true, reason: `image ${spec.image} not found locally` };
  }
  const hash = hashInputs(spec.inputs);
  const stamp = readStamp(name);
  if (stamp && stamp.imageId === info.id) {
    if (stamp.hash === hash) {
      return { name, rebuild: false };
    }
    return { name, rebuild: true, reason: "Dockerfile or dependency manifest changed" };
  }
  // No matching stamp yet (first run after pulling this change, or .data was
  // reset while the Docker image stayed cached). Fall back to comparing input
  // mtimes against the image creation time so existing up-to-date images are
  // reused immediately without an unnecessary rebuild.
  for (const relPath of spec.inputs) {
    const absPath = path.join(root, relPath);
    if (!existsSync(absPath)) {
      continue;
    }
    if (statSync(absPath).mtimeMs > info.createdMs) {
      return { name, rebuild: true, reason: `${relPath} is newer than ${spec.image}` };
    }
  }
  saveStamp(name, { image: spec.image, imageId: info.id, hash });
  return { name, rebuild: false };
}

export async function selectComposeRebuilds(services, forceRebuild = false) {
  const candidates = services.filter((service) => service.name in composeBuildSpecs);
  const results = await Promise.all(
    candidates.map((service) => checkOne(service.name, forceRebuild))
  );
  const rebuildServices = new Set();
  const reasons = new Map();
  for (const result of results) {
    if (result.rebuild) {
      rebuildServices.add(result.name);
      reasons.set(result.name, result.reason);
    }
  }
  return { rebuildServices, reasons };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain && process.argv[2] === "stamp" && process.argv[3]) {
  writeComposeImageStamp(process.argv[3]);
}
