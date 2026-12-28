"use strict";

const { createRequire } = require("module");

const CLI_DEPS = [
  { name: "commander", installSpec: "commander" },
  { name: "@clack/prompts", installSpec: "@clack/prompts" },
  { name: "cli-table3", installSpec: "cli-table3" },
  { name: "picocolors", installSpec: "picocolors" },
];

function tryRequire(name, requireFn) {
  try {
    return requireFn(name);
  } catch (err) {
    if (err && err.code === "MODULE_NOT_FOUND") {
      return null;
    }
    throw err;
  }
}

/**
 * On the maintenance bastion, `pg` is installed inside `graphile-migrate`'s
 * global node_modules even when it isn't top-level in NODE_PATH.
 */
function tryLoadPg(requireFn) {
  const direct = tryRequire("pg", requireFn);
  if (direct) {
    return direct;
  }
  try {
    const gmPkgPath = requireFn.resolve("graphile-migrate/package.json");
    const gmRequire = createRequire(gmPkgPath);
    return gmRequire("pg");
  } catch (_err) {
    return null;
  }
}

function formatMissingDepsMessage(missingInstallSpecs) {
  const installArgs = missingInstallSpecs.join(" ");
  return [
    `Missing required CLI dependencies: ${missingInstallSpecs.join(", ")}`,
    "",
    "On the maintenance bastion, install them globally with:",
    `  npm install -g ${installArgs}`,
    "",
    "Or, in a local checkout from the repository root, run:",
    "  npm install",
  ].join("\n");
}

function loadDependencies({ requireFn = require } = {}) {
  const loaded = {};
  const missing = [];

  for (const dep of CLI_DEPS) {
    const mod = tryRequire(dep.name, requireFn);
    if (!mod) {
      missing.push(dep.installSpec);
    } else {
      loaded[dep.name] = mod;
    }
  }

  const pg = tryLoadPg(requireFn);
  if (!pg) {
    missing.push("pg");
  } else {
    loaded.pg = pg;
  }

  const dotenv = tryRequire("dotenv", requireFn);
  loaded.dotenv = dotenv;

  if (missing.length > 0) {
    const error = new Error(formatMissingDepsMessage(missing));
    error.code = "MISSING_CLI_DEPENDENCIES";
    error.missingDependencies = missing;
    throw error;
  }

  return loaded;
}

module.exports = {
  CLI_DEPS,
  formatMissingDepsMessage,
  loadDependencies,
  tryLoadPg,
};
