#!/usr/bin/env node
/**
 * Guard around `graphile-migrate commit`.
 *
 * Schema changes on a feature branch belong in `packages/api/migrations/current.sql`.
 * Numbered files under `packages/api/migrations/committed/` conflict across parallel
 * branches and should only be cut right before merging to master.
 */
import { spawnSync } from "node:child_process";

const confirmed = process.env.CONFIRM_DB_COMMIT === "1";
const isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

if (!confirmed && !isInteractive) {
  console.error(
    [
      "Refusing to run `graphile-migrate commit` in a non-interactive shell.",
      "Keep branch schema changes in packages/api/migrations/current.sql.",
      "Only run with CONFIRM_DB_COMMIT=1 when explicitly instructed to cut a",
      "numbered migration immediately before merging to master.",
    ].join("\n")
  );
  process.exit(1);
}

const result = spawnSync("npx", ["graphile-migrate", "commit"], {
  stdio: "inherit",
});
process.exit(result.status ?? 1);
