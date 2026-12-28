#!/usr/bin/env node
"use strict";

const path = require("path");
const { loadDependencies } = require("./consolidate-users/deps");

let deps;
try {
  deps = loadDependencies();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}

const { Command } = deps.commander;
const clack = deps["@clack/prompts"];
const Table = deps["cli-table3"];
const pc = deps.picocolors;
const { Client } = deps.pg;

if (deps.dotenv && !process.env.DATABASE_URL && !process.env.PGHOST) {
  deps.dotenv.config({ path: path.join(__dirname, "..", ".env") });
}

const { parseEmails, parseUserIds } = require("./consolidate-users/parse");
const {
  consolidateUsers,
  countProjectUserActivity,
  findUsersByCanonicalEmails,
  findUsersByIds,
  getUsersSummary,
} = require("./consolidate-users/engine");
const {
  renderAccountsTable,
  renderExecutionPlan,
  renderProjectSummaries,
  renderResult,
  renderWarnings,
} = require("./consolidate-users/format");

function buildConnectionConfig(databaseUrlOverride) {
  if (databaseUrlOverride) {
    return { connectionString: databaseUrlOverride };
  }
  if (process.env.DATABASE_URL) {
    return { connectionString: process.env.DATABASE_URL };
  }
  // Fall back to standard libpq env vars (PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD, PGSSLMODE, PGSSLROOTCERT).
  return {};
}

function collectValues(value, previous) {
  return previous.concat([value]);
}

function buildProgram() {
  const program = new Command();
  program
    .name("consolidate-users")
    .description(
      "Inspect and atomically consolidate duplicate SeaSketch user accounts and user data."
    )
    .option(
      "-e, --emails <emails...>",
      "Canonical email(s) to look up (spaces, tabs, commas, semicolons, or 'Name <email>' accepted)",
      collectValues,
      []
    )
    .option(
      "-u, --user-ids <ids...>",
      "User ID(s) to look up directly",
      collectValues,
      []
    )
    .option(
      "-t, --target <id>",
      "Primary user ID to consolidate into"
    )
    .option(
      "-m, --merge-users <ids...>",
      "User ID(s) to consolidate into --target (defaults to all other matched users)",
      collectValues,
      []
    )
    .option(
      "--delete-users",
      "Delete the consolidated user accounts after moving data and reassigning references"
    )
    .option(
      "--keep-users",
      "Keep the consolidated user accounts and their project participation records"
    )
    .option(
      "--copy-profile-from <id>",
      "If --target has no user_profiles row, copy the profile from this consolidated user ID"
    )
    .option(
      "--dry-run",
      "Execute inside a transaction, report exact row counts, and roll back"
    )
    .option(
      "-y, --yes",
      "Skip interactive confirmation prompt (non-interactive mode)"
    )
    .option(
      "--json",
      "Output structured JSON (summary/plan/result) instead of formatted tables"
    )
    .option(
      "--verbose",
      "Show all metric rows and expand every project matrix"
    )
    .option(
      "--database-url <url>",
      "Override PostgreSQL connection URL (defaults to DATABASE_URL / PG* env vars)"
    )
    .addHelpText(
      "after",
      `
Examples:
  Interactive mode (prompts for emails, primary user, options, and confirmation):
    npm run users:consolidate

  Pre-populate emails, then pick options interactively:
    npm run users:consolidate -- --emails "alice@example.com, alice.work@example.com"

  Non-interactive dry run:
    npm run users:consolidate -- --emails alice@example.com --target 101 --merge-users 202 --delete-users --dry-run --yes

  Non-interactive live consolidation (keeping old user accounts):
    npm run users:consolidate -- --target 101 --merge-users 202 303 --keep-users --yes
`
    );

  return program;
}

function handleCancel(value) {
  if (clack.isCancel(value)) {
    clack.cancel("Operation cancelled.");
    process.exit(0);
  }
  return value;
}

function computeUserTotalItems(summary, userId) {
  let projects = 0;
  let items = summary.unscopedMapBookmarksByUser[userId] || 0;
  for (const proj of summary.projects) {
    const m = proj.byUser[userId];
    const act = countProjectUserActivity(m);
    items += act;
    if (m.participation || m.groups.length > 0 || act > 0 || m.isProjectCreator) {
      projects += 1;
    }
  }
  return { projects, items };
}

async function promptForEmails(existingEmails = []) {
  const raw = handleCancel(
    await clack.text({
      message:
        existingEmails.length === 0
          ? "Enter all canonical email address(es) for the users to consolidate:"
          : "Enter additional canonical email address(es) to include:",
      placeholder: "user@example.com  other@example.com, third@example.com",
      validate(value) {
        const parsed = parseEmails(value);
        if (parsed.emails.length === 0) {
          return "Please enter at least one valid email address (separate multiple with spaces, tabs, commas, or semicolons).";
        }
        if (parsed.invalid.length > 0) {
          return `Could not parse as email(s): ${parsed.invalid.join(", ")}`;
        }
        return undefined;
      },
    })
  );
  return parseEmails(raw).emails;
}

async function main() {
  const program = buildProgram();
  program.parse(process.argv);
  const opts = program.opts();

  if (opts.deleteUsers && opts.keepUsers) {
    console.error("Error: --delete-users and --keep-users cannot both be specified.");
    process.exit(1);
  }

  const parsedEmailArg = parseEmails(opts.emails);
  if (parsedEmailArg.invalid.length > 0) {
    console.error(
      `Error: invalid email(s) passed to --emails: ${parsedEmailArg.invalid.join(", ")}`
    );
    process.exit(1);
  }

  const parsedUserIdsArg = parseUserIds(opts.userIds);
  if (parsedUserIdsArg.invalid.length > 0) {
    console.error(
      `Error: invalid ID(s) passed to --user-ids: ${parsedUserIdsArg.invalid.join(", ")}`
    );
    process.exit(1);
  }

  const parsedMergeArg = parseUserIds(opts.mergeUsers);
  if (parsedMergeArg.invalid.length > 0) {
    console.error(
      `Error: invalid ID(s) passed to --merge-users: ${parsedMergeArg.invalid.join(", ")}`
    );
    process.exit(1);
  }

  let targetUserId = null;
  if (opts.target != null) {
    const parsedTarget = parseUserIds(opts.target);
    if (parsedTarget.invalid.length > 0 || parsedTarget.ids.length !== 1) {
      console.error(`Error: invalid --target user ID: ${opts.target}`);
      process.exit(1);
    }
    targetUserId = parsedTarget.ids[0];
  }

  let copyProfileFromUserId = null;
  if (opts.copyProfileFrom != null) {
    const parsedCopy = parseUserIds(opts.copyProfileFrom);
    if (parsedCopy.invalid.length > 0 || parsedCopy.ids.length !== 1) {
      console.error(
        `Error: invalid --copy-profile-from user ID: ${opts.copyProfileFrom}`
      );
      process.exit(1);
    }
    copyProfileFromUserId = parsedCopy.ids[0];
  }

  const isNonInteractive =
    Boolean(opts.yes) || Boolean(opts.json) || !process.stdin.isTTY;

  const client = new Client(buildConnectionConfig(opts.databaseUrl));
  try {
    await client.connect();
  } catch (err) {
    console.error(`Failed to connect to PostgreSQL: ${err.message}`);
    process.exit(1);
  }

  try {
    if (!isNonInteractive) {
      clack.intro(pc.bold(pc.cyan("SeaSketch User Consolidation")));
    }

    // 1. Gather candidate user IDs from emails and/or explicit IDs.
    let lookupEmails = [...parsedEmailArg.emails];
    const explicitIds = new Set([
      ...parsedUserIdsArg.ids,
      ...(targetUserId != null ? [targetUserId] : []),
      ...parsedMergeArg.ids,
    ]);

    if (lookupEmails.length === 0 && explicitIds.size === 0) {
      if (isNonInteractive) {
        console.error(
          "Error: in non-interactive mode, provide --emails, --user-ids, or --target with --merge-users."
        );
        process.exit(1);
      }
      lookupEmails = await promptForEmails();
    }

    let candidateIds = [];
    const resolveCandidates = async () => {
      const idSet = new Set(explicitIds);
      if (lookupEmails.length > 0) {
        const matched = await findUsersByCanonicalEmails(client, lookupEmails);
        for (const u of matched) {
          idSet.add(u.id);
        }
      }
      return Array.from(idSet).sort((a, b) => a - b);
    };

    candidateIds = await resolveCandidates();

    // In interactive mode, if fewer than 2 users matched, allow adding more emails.
    while (candidateIds.length < 2 && !isNonInteractive) {
      if (candidateIds.length === 0) {
        clack.log.warn(
          `No users found with canonical_email matching: ${lookupEmails.join(", ")}`
        );
      } else {
        const onlyUser = (await findUsersByIds(client, candidateIds))[0];
        clack.log.warn(
          `Only 1 user found (#${onlyUser.id} ${onlyUser.authProvider} <${onlyUser.canonicalEmail}>). Consolidation requires at least 2 accounts.`
        );
      }
      const addMore = handleCancel(
        await clack.confirm({
          message: "Enter additional canonical email(s) to search?",
          initialValue: true,
        })
      );
      if (!addMore) {
        clack.outro("No changes made.");
        return;
      }
      const more = await promptForEmails(lookupEmails);
      lookupEmails = Array.from(new Set([...lookupEmails, ...more]));
      candidateIds = await resolveCandidates();
    }

    if (candidateIds.length < 2) {
      const msg = `Found ${candidateIds.length} user(s); at least 2 users are required for consolidation.`;
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, error: msg, matchedUserIds: candidateIds }, null, 2));
      } else {
        console.error(`Error: ${msg}`);
      }
      process.exit(1);
    }

    // 2. Fetch and render full summary.
    let summary;
    if (!isNonInteractive) {
      const s = clack.spinner();
      s.start("Loading user activity and project summaries...");
      summary = await getUsersSummary(client, candidateIds);
      s.stop(`Found ${summary.users.length} account(s) across ${summary.projects.length} project(s).`);
    } else {
      summary = await getUsersSummary(client, candidateIds);
    }

    if (summary.users.length < 2) {
      const msg = `Only ${summary.users.length} of the specified user ID(s) exist in public.users.`;
      if (opts.json) {
        console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
      } else {
        console.error(`Error: ${msg}`);
      }
      process.exit(1);
    }

    if (!opts.json) {
      console.log("");
      console.log(pc.bold("Matched User Accounts (by canonical_email / ID)"));
      console.log(renderAccountsTable(summary, { Table, pc }));
      console.log("");
      console.log(
        renderProjectSummaries(summary, {
          Table,
          pc,
          verbose: Boolean(opts.verbose),
        })
      );
      const initialWarnings = renderWarnings(summary, {
        pc,
        targetUserId,
        mergeUserIds: parsedMergeArg.ids.length > 0 ? parsedMergeArg.ids : null,
      });
      if (initialWarnings) {
        console.log("");
        console.log(initialWarnings);
      }
      console.log("");
    }

    // 3. Determine primary (target) user and consolidated (merge) user IDs.
    const foundIdSet = new Set(summary.users.map((u) => u.id));
    if (targetUserId != null && !foundIdSet.has(targetUserId)) {
      throw new Error(`Target user #${targetUserId} was not found in public.users.`);
    }

    if (targetUserId == null) {
      if (isNonInteractive) {
        if (opts.json) {
          console.log(JSON.stringify({ ok: true, mode: "summary", summary }, null, 2));
          return;
        }
        console.error(
          "Error: --target <userId> is required in non-interactive mode (or run interactively without --yes)."
        );
        process.exit(1);
      }
      targetUserId = handleCancel(
        await clack.select({
          message: "Select the PRIMARY user account to consolidate INTO (will be kept):",
          options: summary.users.map((u) => {
            const totals = computeUserTotalItems(summary, u.id);
            const name =
              u.profile && u.profile.fullname ? ` — ${u.profile.fullname}` : "";
            const profNote = u.hasProfile ? "" : " [NO PROFILE]";
            return {
              value: u.id,
              label: `#${u.id} (${u.authProvider}) ${u.canonicalEmail}${name}${profNote}`,
              hint: `${totals.projects} project(s), ${totals.items} item(s)`,
            };
          }),
        })
      );
    }

    let mergeUserIds = parsedMergeArg.ids;
    if (mergeUserIds.length === 0) {
      const otherUsers = summary.users.filter((u) => u.id !== targetUserId);
      if (isNonInteractive || otherUsers.length === 1) {
        mergeUserIds = otherUsers.map((u) => u.id);
      } else {
        mergeUserIds = handleCancel(
          await clack.multiselect({
            message: `Select which account(s) to consolidate into #${targetUserId}:`,
            initialValues: otherUsers.map((u) => u.id),
            required: true,
            options: otherUsers.map((u) => {
              const totals = computeUserTotalItems(summary, u.id);
              const name =
                u.profile && u.profile.fullname ? ` — ${u.profile.fullname}` : "";
              return {
                value: u.id,
                label: `#${u.id} (${u.authProvider}) ${u.canonicalEmail}${name}`,
                hint: `${totals.projects} project(s), ${totals.items} item(s)`,
              };
            }),
          })
        );
      }
    }

    if (mergeUserIds.includes(targetUserId)) {
      throw new Error(
        `Primary user #${targetUserId} cannot also be in --merge-users.`
      );
    }
    for (const id of mergeUserIds) {
      if (!foundIdSet.has(id)) {
        throw new Error(`User #${id} in --merge-users was not found in public.users.`);
      }
    }

    // 4. Decision #7: Warn and ask if target has no user_profiles row while another consolidated user does.
    const targetUser = summary.users.find((u) => u.id === targetUserId);
    const mergedUsersWithProfiles = summary.users.filter(
      (u) => mergeUserIds.includes(u.id) && u.hasProfile
    );
    if (
      !targetUser.hasProfile &&
      mergedUsersWithProfiles.length > 0 &&
      copyProfileFromUserId == null &&
      !isNonInteractive
    ) {
      clack.log.warn(
        `Primary user #${targetUser.id} (${targetUser.canonicalEmail}) has NO user_profiles row, while ${mergedUsersWithProfiles.length} consolidated account(s) do.`
      );
      const profileChoice = handleCancel(
        await clack.select({
          message: "How would you like to handle the missing profile on the primary user?",
          options: [
            {
              value: null,
              label: "Leave primary user without a profile row (do not copy)",
            },
            ...mergedUsersWithProfiles.map((u) => ({
              value: u.id,
              label: `Copy profile from #${u.id} (${
                u.profile.fullname || u.profile.nickname || u.canonicalEmail
              })`,
              hint: u.profile.affiliations || u.canonicalEmail,
            })),
          ],
        })
      );
      copyProfileFromUserId = profileChoice;
    }

    // 5. Determine whether to keep or delete consolidated users (Decision #1).
    let deleteUsers;
    if (opts.deleteUsers) {
      deleteUsers = true;
    } else if (opts.keepUsers) {
      deleteUsers = false;
    } else if (isNonInteractive) {
      // Safe non-destructive default when neither flag is supplied in non-interactive mode.
      deleteUsers = false;
    } else {
      deleteUsers = handleCancel(
        await clack.select({
          message:
            "After moving all user data and reassigning references, what should happen to the consolidated user account(s)?",
          options: [
            {
              value: false,
              label: "Keep consolidated user account(s) and their project participation records",
              hint: "Non-destructive; old accounts remain listed in their projects",
            },
            {
              value: true,
              label: "Delete consolidated user account(s) from public.users",
              hint: "Permanently removes old account rows after verifying 0 remaining FK references",
            },
          ],
        })
      );
    }

    // 6. Dry-run prompt (if interactive and --dry-run not explicitly passed).
    let dryRun = Boolean(opts.dryRun);
    if (!isNonInteractive && !opts.dryRun) {
      dryRun = handleCancel(
        await clack.select({
          message: "Execution mode:",
          options: [
            {
              value: false,
              label: "Execute consolidation (commit atomically)",
            },
            {
              value: true,
              label: "Dry run only (execute inside transaction, show counts, roll back)",
            },
          ],
        })
      );
    }

    const plan = {
      targetUserId,
      mergeUserIds,
      deleteUsers,
      copyProfileFromUserId,
      dryRun,
    };

    if (!opts.json) {
      console.log("");
      console.log(renderExecutionPlan(summary, plan, { pc }));
      const finalWarnings = renderWarnings(summary, {
        pc,
        targetUserId,
        mergeUserIds,
      });
      if (finalWarnings) {
        console.log("");
        console.log(finalWarnings);
      }
      console.log("");
    }

    // 7. Confirmation gate.
    if (!isNonInteractive) {
      if (!dryRun && deleteUsers) {
        const typed = handleCancel(
          await clack.text({
            message: `Type the primary user ID (${targetUserId}) to confirm consolidation AND deletion of user(s) ${mergeUserIds
              .map((id) => `#${id}`)
              .join(", ")}:`,
            validate(val) {
              if (String(val || "").trim() !== String(targetUserId)) {
                return `Please type ${targetUserId} to confirm, or press Ctrl+C to cancel.`;
              }
              return undefined;
            },
          })
        );
        if (String(typed).trim() !== String(targetUserId)) {
          clack.cancel("Confirmation did not match.");
          process.exit(0);
        }
      } else {
        const ok = handleCancel(
          await clack.confirm({
            message: dryRun
              ? "Run dry-run consolidation now?"
              : `Proceed with atomic consolidation into user #${targetUserId}?`,
            initialValue: false,
          })
        );
        if (!ok) {
          clack.cancel("Consolidation aborted.");
          process.exit(0);
        }
      }
    } else if (!opts.yes && !dryRun) {
      console.error(
        "Refusing to commit changes in non-interactive mode without --yes (pass --dry-run to preview safely)."
      );
      process.exit(1);
    }

    // 8. Execute atomically.
    let result;
    if (!isNonInteractive) {
      const s = clack.spinner();
      s.start(
        dryRun
          ? "Running dry-run consolidation transaction..."
          : "Executing atomic user consolidation..."
      );
      result = await consolidateUsers(client, plan);
      s.stop(dryRun ? "Dry run complete (rolled back)." : "Consolidation committed.");
    } else {
      result = await consolidateUsers(client, plan);
    }

    if (opts.json) {
      console.log(JSON.stringify({ ok: true, plan, result }, null, 2));
    } else {
      console.log("");
      console.log(renderResult(result, { Table, pc }));
      if (!isNonInteractive) {
        clack.outro(
          dryRun
            ? "Dry run finished — no changes were committed."
            : "Done."
        );
      }
    }
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch((err) => {
  if (err && err.message) {
    console.error(`\nError: ${err.message}`);
  } else {
    console.error(err);
  }
  process.exit(1);
});
