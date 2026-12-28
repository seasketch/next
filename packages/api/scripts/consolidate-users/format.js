"use strict";

const {
  countProjectUserActivity,
  filterSurveyEmailConcerns,
} = require("./engine");

function formatDate(val) {
  if (!val) return "—";
  const d = val instanceof Date ? val : new Date(val);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toISOString().slice(0, 10);
}

function formatUserColHeader(user, pc) {
  return `${pc.bold(`#${user.id}`)} ${pc.cyan(`(${user.authProvider})`)}\n${pc.dim(
    user.canonicalEmail
  )}`;
}

function formatCount(n, pc) {
  return n > 0 ? pc.bold(String(n)) : pc.dim("0");
}

function formatSketches(m, pc) {
  if (m.sketchesTotal === 0) return pc.dim("0");
  const parts = [];
  if (m.sketchesPersonal > 0) parts.push(`${m.sketchesPersonal} personal`);
  if (m.sketchesForumShared > 0) parts.push(`${m.sketchesForumShared} forum`);
  if (m.sketchesSurveyLinked > 0) parts.push(`${m.sketchesSurveyLinked} survey`);
  return parts.length > 0
    ? `${pc.bold(String(m.sketchesTotal))} ${pc.dim(`(${parts.join(", ")})`)}`
    : pc.bold(String(m.sketchesTotal));
}

function formatBookmarks(m, pc) {
  if (m.mapBookmarks === 0) return pc.dim("0");
  const parts = [];
  if (m.mapBookmarksForum > 0) parts.push(`${m.mapBookmarksForum} forum`);
  if (m.mapBookmarksLayerLink > 0) parts.push(`${m.mapBookmarksLayerLink} link`);
  if (m.mapBookmarksMapView > 0) parts.push(`${m.mapBookmarksMapView} view`);
  return parts.length > 0
    ? `${pc.bold(String(m.mapBookmarks))} ${pc.dim(`(${parts.join(", ")})`)}`
    : pc.bold(String(m.mapBookmarks));
}

function formatChangeLogs(m, pc) {
  if (m.changeLogs === 0) return pc.dim("0");
  if (m.changeLogsOpen > 0) {
    return `${pc.bold(String(m.changeLogs))} ${pc.yellow(
      `(${m.changeLogsOpen} open)`
    )}`;
  }
  return pc.bold(String(m.changeLogs));
}

function formatDataSources(m, pc) {
  if (m.dataSourcesCreated === 0 && m.dataSourcesUploaded === 0) {
    return pc.dim("0");
  }
  return `${pc.bold(String(m.dataSourcesCreated))} created, ${pc.bold(
    String(m.dataSourcesUploaded)
  )} uploaded`;
}

function formatLayerComments(m, pc) {
  if (
    m.resolvableLayerCommentsAuthored === 0 &&
    m.resolvableLayerCommentsResolved === 0
  ) {
    return pc.dim("0");
  }
  return `${pc.bold(String(m.resolvableLayerCommentsAuthored))} authored, ${pc.bold(
    String(m.resolvableLayerCommentsResolved)
  )} resolved`;
}

function formatApiKeys(m, pc) {
  if (m.apiKeys === 0) return pc.dim("0");
  return `${pc.bold(pc.yellow(String(m.apiKeys)))} ${pc.dim(
    `(${m.apiKeysActive} active)`
  )}`;
}

function renderAccountsTable(summary, { Table, pc }) {
  const table = new Table({
    head: [
      pc.bold("ID"),
      pc.bold("Provider"),
      pc.bold("Canonical Email"),
      pc.bold("Profile Name"),
      pc.bold("Profile"),
      pc.bold("Registered"),
      pc.bold("Projects"),
      pc.bold("Items"),
    ],
    style: { head: [], border: [] },
  });

  for (const user of summary.users) {
    let projectCount = 0;
    let totalItems = summary.unscopedMapBookmarksByUser[user.id] || 0;
    for (const proj of summary.projects) {
      const m = proj.byUser[user.id];
      const act = countProjectUserActivity(m);
      totalItems += act;
      if (m.participation || m.groups.length > 0 || act > 0 || m.isProjectCreator) {
        projectCount += 1;
      }
    }

    const nameParts = [];
    if (user.profile && user.profile.fullname) {
      nameParts.push(user.profile.fullname);
    }
    if (
      user.profile &&
      user.profile.nickname &&
      user.profile.nickname !== user.profile.fullname
    ) {
      nameParts.push(pc.dim(`(${user.profile.nickname})`));
    }
    const displayName = nameParts.length > 0 ? nameParts.join(" ") : pc.dim("—");

    table.push([
      pc.bold(`#${user.id}`),
      pc.cyan(user.authProvider),
      user.canonicalEmail,
      displayName,
      user.hasProfile ? pc.green("yes") : pc.yellow("MISSING"),
      formatDate(user.registeredAt),
      String(projectCount),
      String(totalItems),
    ]);
  }

  return table.toString();
}

function renderSingleProjectMatrix(project, users, { Table, pc, verbose = false }) {
  const header = `${pc.bold(pc.white(`Project: ${project.name}`))} ${pc.dim(
    `(${project.slug}, id=${project.id}, ${project.accessControl})`
  )}`;

  const table = new Table({
    head: [pc.bold("Metric"), ...users.map((u) => formatUserColHeader(u, pc))],
    style: { head: [], border: [] },
  });

  const metricsList = users.map((u) => project.byUser[u.id]);
  const any = (fn) => metricsList.some(fn);

  // Membership rows
  table.push([
    "Participant",
    ...metricsList.map((m) =>
      m.participation ? pc.green("yes") : pc.dim("no")
    ),
  ]);
  table.push([
    "Admin",
    ...metricsList.map((m) => {
      if (!m.participation) return pc.dim("—");
      return m.participation.isAdmin ? pc.bold(pc.green("ADMIN")) : pc.dim("no");
    }),
  ]);
  table.push([
    "Approved",
    ...metricsList.map((m) => {
      if (!m.participation) return pc.dim("—");
      if (m.participation.approved) return pc.green("yes");
      if (m.participation.deniedBy != null) return pc.red("denied");
      return pc.yellow("pending");
    }),
  ]);
  table.push([
    "Share Profile",
    ...metricsList.map((m) => {
      if (!m.participation) return pc.dim("—");
      return m.participation.shareProfile ? pc.green("yes") : pc.dim("no");
    }),
  ]);
  if (verbose || any((m) => m.participation && m.participation.isBannedFromForums)) {
    table.push([
      "Forum Banned",
      ...metricsList.map((m) => {
        if (!m.participation) return pc.dim("—");
        return m.participation.isBannedFromForums
          ? pc.bold(pc.red("BANNED"))
          : pc.dim("no");
      }),
    ]);
  }
  table.push([
    "Groups",
    ...metricsList.map((m) =>
      m.groups.length > 0
        ? m.groups.map((g) => g.name).join(", ")
        : pc.dim("—")
    ),
  ]);
  if (verbose || any((m) => m.isProjectCreator)) {
    table.push([
      "Project Creator",
      ...metricsList.map((m) =>
        m.isProjectCreator ? pc.bold(pc.cyan("yes")) : pc.dim("no")
      ),
    ]);
  }

  // Core data rows (always shown for clarity)
  table.push(["Sketches", ...metricsList.map((m) => formatSketches(m, pc))]);
  table.push([
    "Sketch Folders",
    ...metricsList.map((m) => formatCount(m.sketchFolders, pc)),
  ]);
  table.push([
    "Survey Responses",
    ...metricsList.map((m) => formatCount(m.surveyResponses, pc)),
  ]);
  table.push([
    "Forum Topics",
    ...metricsList.map((m) => formatCount(m.topics, pc)),
  ]);
  table.push([
    "Forum Posts",
    ...metricsList.map((m) => formatCount(m.posts, pc)),
  ]);
  table.push([
    "File Uploads",
    ...metricsList.map((m) => formatCount(m.fileUploads, pc)),
  ]);
  table.push([
    "Change Logs",
    ...metricsList.map((m) => formatChangeLogs(m, pc)),
  ]);
  table.push([
    "Data Sources",
    ...metricsList.map((m) => formatDataSources(m, pc)),
  ]);

  // Conditional rows (shown when any user has non-zero count, or when verbose)
  const optionalRows = [
    [
      "Map Bookmarks",
      any((m) => m.mapBookmarks > 0),
      (m) => formatBookmarks(m, pc),
    ],
    [
      "Overlay Data Tables",
      any((m) => m.overlayDataTables > 0),
      (m) => formatCount(m.overlayDataTables, pc),
    ],
    [
      "Background Jobs",
      any((m) => m.projectBackgroundJobs > 0),
      (m) => formatCount(m.projectBackgroundJobs, pc),
    ],
    [
      "Layer Comments",
      any(
        (m) =>
          m.resolvableLayerCommentsAuthored > 0 ||
          m.resolvableLayerCommentsResolved > 0
      ),
      (m) => formatLayerComments(m, pc),
    ],
    ["API Keys", any((m) => m.apiKeys > 0), (m) => formatApiKeys(m, pc)],
    [
      "Project Invites",
      any((m) => m.projectInvites > 0),
      (m) => formatCount(m.projectInvites, pc),
    ],
    [
      "Pending Topic Notifs",
      any((m) => m.pendingTopicNotifications > 0),
      (m) => formatCount(m.pendingTopicNotifications, pc),
    ],
    [
      "Topic Unsubscribes",
      any((m) => m.topicNotificationUnsubscribes > 0),
      (m) => formatCount(m.topicNotificationUnsubscribes, pc),
    ],
    [
      "Approved Other Users",
      any((m) => m.participantsApprovedBy > 0),
      (m) => formatCount(m.participantsApprovedBy, pc),
    ],
    [
      "Denied Other Users",
      any((m) => m.participantsDeniedBy > 0),
      (m) => formatCount(m.participantsDeniedBy, pc),
    ],
    [
      "Survey Response Edits",
      any((m) => m.surveyResponsesLastUpdatedBy > 0),
      (m) => formatCount(m.surveyResponsesLastUpdatedBy, pc),
    ],
  ];

  for (const [label, hasData, renderCell] of optionalRows) {
    if (verbose || hasData) {
      table.push([label, ...metricsList.map(renderCell)]);
    }
  }

  return `${header}\n${table.toString()}`;
}

function formatCompactProjectCell(m, pc) {
  const act = countProjectUserActivity(m);
  if (!m.participation && m.groups.length === 0 && act === 0 && !m.isProjectCreator) {
    return pc.dim("—");
  }
  const roleParts = [];
  if (m.participation) {
    if (m.participation.isAdmin) roleParts.push(pc.green("Admin"));
    else if (m.participation.approved) roleParts.push("Member");
    else if (m.participation.deniedBy != null) roleParts.push(pc.red("Denied"));
    else roleParts.push(pc.yellow("Pending"));

    if (m.participation.isBannedFromForums) roleParts.push(pc.red("Banned"));
  } else {
    roleParts.push(pc.dim("Non-member"));
  }
  if (m.groups.length > 0) {
    roleParts.push(`${m.groups.length} grp`);
  }
  if (m.isProjectCreator) {
    roleParts.push(pc.cyan("Creator"));
  }
  return `${roleParts.join(", ")} ${pc.dim("|")} ${
    act > 0 ? pc.bold(`${act} items`) : pc.dim("0 items")
  }`;
}

function renderMultiProjectOverview(summary, { Table, pc }) {
  const table = new Table({
    head: [
      pc.bold("Project"),
      ...summary.users.map((u) => formatUserColHeader(u, pc)),
    ],
    style: { head: [], border: [] },
  });

  for (const proj of summary.projects) {
    table.push([
      `${pc.bold(proj.name)}\n${pc.dim(`${proj.slug} (#${proj.id})`)}`,
      ...summary.users.map((u) => formatCompactProjectCell(proj.byUser[u.id], pc)),
    ]);
  }

  return `${pc.bold(
    `Cross-Project Overview (${summary.projects.length} projects)`
  )}\n${table.toString()}`;
}

function renderProjectSummaries(summary, { Table, pc, verbose = false }) {
  const sections = [];

  if (summary.projects.length === 0) {
    sections.push(pc.dim("No project participation or project-scoped data found."));
  } else if (summary.projects.length <= 2 || verbose) {
    for (const proj of summary.projects) {
      sections.push(
        renderSingleProjectMatrix(proj, summary.users, { Table, pc, verbose })
      );
    }
  } else {
    // 3+ projects: compact overview first, then detailed matrices for overlapping projects
    // (or top 2 projects by activity if none overlap).
    sections.push(renderMultiProjectOverview(summary, { Table, pc }));
    const overlapping = summary.projects.filter((p) => p.involvedUserCount > 1);
    const detailed =
      overlapping.length > 0 ? overlapping : summary.projects.slice(0, 2);
    for (const proj of detailed) {
      sections.push(
        renderSingleProjectMatrix(proj, summary.users, { Table, pc, verbose })
      );
    }
    const omitted = summary.projects.length - detailed.length;
    if (omitted > 0) {
      sections.push(
        pc.dim(
          `(${omitted} additional single-account project(s) summarized in the Cross-Project Overview above; pass --verbose to expand all.)`
        )
      );
    }
  }

  const unscopedEntries = summary.users
    .map((u) => ({
      user: u,
      count: summary.unscopedMapBookmarksByUser[u.id] || 0,
    }))
    .filter((e) => e.count > 0);
  if (unscopedEntries.length > 0) {
    sections.push(
      pc.dim(
        `Unscoped map bookmarks (project_id IS NULL): ${unscopedEntries
          .map((e) => `#${e.user.id}: ${e.count}`)
          .join(", ")}`
      )
    );
  }

  return sections.join("\n\n");
}

function renderWarnings(summary, { pc, targetUserId = null, mergeUserIds = null } = {}) {
  const warnings = [];

  // 1. Survey response-access email list concerns (Decision #6: only if present)
  const surveyConcerns = filterSurveyEmailConcerns(summary, {
    targetUserId,
    mergeUserIds,
  });
  if (surveyConcerns.length > 0) {
    const lines = [
      pc.bold(
        pc.yellow(
          "WARNING: Survey response-access email allowlists detected (manual action may be required)"
        )
      ),
      "  The following survey(s) restrict response access by email (`surveys.limit_response_access_to_listed_users`):",
    ];
    for (const c of surveyConcerns) {
      lines.push(
        `  - Project "${c.projectName}" (#${c.projectId}) -> Survey "${c.surveyName}" (#${c.surveyId}): matched [${c.matchedEmails.join(
          ", "
        )}]`
      );
    }
    lines.push(
      "  Action: Consolidation does NOT modify survey email allowlists. After consolidating, open each survey's Admin -> Responses settings in SeaSketch and add the primary user's email if they should keep access."
    );
    warnings.push(lines.join("\n"));
  }

  // 2. Missing target profile warning (Decision #7)
  if (targetUserId != null) {
    const target = summary.users.find((u) => u.id === targetUserId);
    const mergedWithProfile = summary.users.filter(
      (u) =>
        u.id !== targetUserId &&
        (!mergeUserIds || mergeUserIds.includes(u.id)) &&
        u.hasProfile
    );
    if (target && !target.hasProfile && mergedWithProfile.length > 0) {
      warnings.push(
        [
          pc.bold(
            pc.yellow(
              `WARNING: Primary user #${target.id} (${target.canonicalEmail}) has NO user_profiles row`
            )
          ),
          `  Consolidated account(s) with profiles: ${mergedWithProfile
            .map((u) => `#${u.id} (${u.profile.fullname || u.canonicalEmail})`)
            .join(", ")}`,
        ].join("\n")
      );
    }
  }

  // 3. API keys notice (Decision #5)
  let totalApiKeys = 0;
  let activeApiKeys = 0;
  for (const proj of summary.projects) {
    for (const u of summary.users) {
      if (targetUserId != null && u.id === targetUserId) continue;
      if (mergeUserIds && !mergeUserIds.includes(u.id)) continue;
      totalApiKeys += proj.byUser[u.id].apiKeys;
      activeApiKeys += proj.byUser[u.id].apiKeysActive;
    }
  }
  if (totalApiKeys > 0) {
    warnings.push(
      pc.cyan(
        `Note: ${totalApiKeys} project API key(s) (${activeApiKeys} active) created by consolidated account(s) will be reassigned to the primary user and will NOT be deleted.`
      )
    );
  }

  // 4. Open changelog collisions
  if (summary.openChangelogCollisions.length > 0) {
    warnings.push(
      pc.yellow(
        `Note: ${summary.openChangelogCollisions.length} open changelog collision(s) detected on the same (entity, field_group); older/non-primary conflicting open rows will be closed before reassigning editor_id.`
      )
    );
  }

  // 5. Duplicate survey responses
  if (summary.duplicateSurveyResponses.length > 0) {
    const singleResp = summary.duplicateSurveyResponses.filter(
      (d) => d.limitToSingleResponse
    );
    const details = summary.duplicateSurveyResponses
      .map(
        (d) =>
          `"${d.surveyName}" (#${d.surveyId}, ${d.responseCount} responses${
            d.limitToSingleResponse ? ", single-response survey" : ""
          })`
      )
      .join("; ");
    warnings.push(
      pc.yellow(
        `Note: Multiple candidate accounts submitted responses to the same survey (${
          singleResp.length > 0 ? "includes single-response survey(s)" : "multiple responses allowed"
        }): ${details}. All responses will be reassigned to the primary user.`
      )
    );
  }

  return warnings.join("\n\n");
}

function renderExecutionPlan(summary, plan, { pc }) {
  const userById = new Map(summary.users.map((u) => [u.id, u]));
  const target = userById.get(plan.targetUserId);
  const merged = plan.mergeUserIds.map((id) => userById.get(id)).filter(Boolean);

  const lines = [
    pc.bold("Consolidation Plan"),
    `  Primary user (keep):  #${target.id} (${target.authProvider}) <${target.canonicalEmail}>`,
    `  Consolidate user(s):  ${merged
      .map((u) => `#${u.id} (${u.authProvider}) <${u.canonicalEmail}>`)
      .join(", ")}`,
    `  Account disposition:  ${
      plan.deleteUsers
        ? pc.bold(pc.red("DELETE consolidated user accounts after moving data"))
        : pc.bold(
            pc.green(
              "KEEP consolidated user accounts and their project participation records"
            )
          )
    }`,
    `  Permissions merge:    Max-escalated admin/approved, share_profile OR'd per project, is_banned_from_forums = false, union of groups`,
    `  Profile & notif:      ${
      plan.copyProfileFromUserId != null
        ? pc.yellow(
            `Copy user_profiles from #${plan.copyProfileFromUserId} onto primary user (primary has none); leave email/topic notification preferences untouched`
          )
        : "Leave primary user's profile, email notification preferences, and topic unsubscribes untouched"
    }`,
    `  Mode:                 ${
      plan.dryRun
        ? pc.bold(pc.yellow("DRY RUN (transaction will be rolled back)"))
        : pc.bold(pc.cyan("LIVE (single atomic transaction)"))
    }`,
  ];

  return lines.join("\n");
}

const RESULT_LABELS = [
  ["projectParticipantsMerged", "Project participations upserted (primary)"],
  ["projectGroupMembersAdded", "Project group memberships added (primary)"],
  ["projectParticipantsApprovedBy", "Participants approved_by reassigned"],
  ["projectParticipantsDeniedBy", "Participants denied_by reassigned"],
  ["sketches", "Sketches reassigned"],
  ["sketchFolders", "Sketch folders reassigned"],
  ["surveyResponses", "Survey responses reassigned"],
  ["surveyResponsesLastUpdatedBy", "Survey responses last_updated_by reassigned"],
  ["topics", "Forum topics reassigned"],
  ["posts", "Forum posts reassigned"],
  ["mapBookmarks", "Map bookmarks reassigned"],
  ["fileUploads", "File uploads reassigned"],
  ["changeLogsClosedForConflict", "Conflicting open change logs closed"],
  ["changeLogs", "Change logs reassigned"],
  ["dataSourcesCreatedBy", "Data sources created_by reassigned"],
  ["dataSourcesUploadedBy", "Data sources uploaded_by reassigned"],
  ["overlayDataTables", "Overlay data tables reassigned"],
  ["projectBackgroundJobs", "Project background jobs reassigned"],
  ["resolvableLayerCommentsAuthor", "Layer comments author reassigned"],
  ["resolvableLayerCommentsResolvedBy", "Layer comments resolved_by reassigned"],
  ["apiKeys", "API keys reassigned (never deleted)"],
  ["projectsCreator", "Projects creator_id reassigned"],
  ["projectInvites", "Project invites reassigned"],
  ["pendingTopicNotificationsMoved", "Pending topic notifications moved"],
  ["userProfilesCopied", "User profile copied onto primary"],
  ["pendingTopicNotificationsDeleted", "Duplicate pending notifications deleted"],
  ["topicNotificationUnsubscribesDeleted", "Consolidated topic unsubscribes deleted"],
  ["projectGroupMembersDeleted", "Consolidated group memberships deleted"],
  ["projectParticipantsDeleted", "Consolidated project participations deleted"],
  ["userProfilesDeleted", "Consolidated user profiles deleted"],
  ["emailNotificationPreferencesDeleted", "Consolidated email prefs deleted"],
  ["usersDeleted", "Consolidated users deleted"],
];

function renderResult(result, { Table, pc }) {
  const table = new Table({
    head: [pc.bold("Operation"), pc.bold("Rows")],
    style: { head: [], border: [] },
  });

  let anyNonZero = false;
  for (const [key, label] of RESULT_LABELS) {
    const val = result.counts[key] || 0;
    if (val > 0) {
      anyNonZero = true;
      table.push([label, pc.bold(String(val))]);
    }
  }
  if (!anyNonZero) {
    table.push([pc.dim("No rows needed modification"), pc.dim("0")]);
  }

  const lines = [table.toString()];
  if (result.deleteUsers && result.verifiedFkConstraintCount > 0) {
    lines.push(
      pc.dim(
        `Verified 0 remaining references across all ${result.verifiedFkConstraintCount} foreign keys to public.users(id).`
      )
    );
  }
  if (result.dryRun) {
    lines.push(
      pc.bold(
        pc.yellow("DRY RUN complete: transaction was rolled back; no changes were saved.")
      )
    );
  } else {
    lines.push(
      pc.bold(
        pc.green(
          `Consolidation committed atomically into primary user #${result.targetUserId}.`
        )
      )
    );
  }
  return lines.join("\n");
}

module.exports = {
  renderAccountsTable,
  renderExecutionPlan,
  renderMultiProjectOverview,
  renderProjectSummaries,
  renderResult,
  renderSingleProjectMatrix,
  renderWarnings,
};
