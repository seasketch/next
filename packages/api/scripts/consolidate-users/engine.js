"use strict";

const { parseAuthProvider } = require("./parse");

function quoteIdent(identifier) {
  return `"${String(identifier).replace(/"/g, '""')}"`;
}

function normalizeEmailList(emails) {
  const seen = new Set();
  const out = [];
  for (const raw of emails || []) {
    const normalized = String(raw || "").trim().toLowerCase();
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

function normalizeIdList(ids) {
  const seen = new Set();
  const out = [];
  for (const raw of ids || []) {
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n <= 0) {
      throw new Error(`Invalid user ID: ${raw}`);
    }
    if (!seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  }
  return out;
}

function mapUserRow(row) {
  const provider = parseAuthProvider(row.sub);
  return {
    id: row.id,
    sub: row.sub,
    authProvider: provider.label,
    authProviderRaw: provider.raw,
    canonicalEmail: row.canonical_email,
    registeredAt: row.registered_at,
    onboarded: row.onboarded,
    legacyId: row.legacy_id,
    hasProfile: Boolean(row.has_profile),
    profile: row.has_profile
      ? {
          fullname: row.fullname,
          nickname: row.nickname,
          email: row.profile_email,
          affiliations: row.affiliations,
          picture: row.picture,
          enableAiDataAnalyst: Boolean(row.enable_ai_data_analyst),
        }
      : null,
    notificationPreferences: row.has_notification_preferences
      ? {
          unsubscribeAll: Boolean(row.unsubscribe_all),
          frequency: row.frequency,
          notifyOnReply: Boolean(row.notify_on_reply),
        }
      : null,
  };
}

const USER_BASE_SELECT = `
  SELECT
    u.id,
    u.sub,
    u.canonical_email,
    u.registered_at,
    u.onboarded,
    u.legacy_id,
    (up.user_id IS NOT NULL) AS has_profile,
    up.fullname,
    up.nickname,
    up.email::text AS profile_email,
    up.affiliations,
    up.picture,
    up.enable_ai_data_analyst,
    (enp.user_id IS NOT NULL) AS has_notification_preferences,
    enp.unsubscribe_all,
    enp.frequency::text AS frequency,
    enp.notify_on_reply
  FROM public.users u
  LEFT JOIN public.user_profiles up ON up.user_id = u.id
  LEFT JOIN public.email_notification_preferences enp ON enp.user_id = u.id
`;

/**
 * Look up users strictly by `users.canonical_email` (case-insensitive).
 * Profile emails are intentionally ignored.
 */
async function findUsersByCanonicalEmails(client, emails) {
  const normalized = normalizeEmailList(emails);
  if (normalized.length === 0) {
    return [];
  }
  const { rows } = await client.query(
    `${USER_BASE_SELECT}
     WHERE lower(trim(u.canonical_email)) = ANY($1::text[])
     ORDER BY u.id ASC`,
    [normalized]
  );
  return rows.map(mapUserRow);
}

async function findUsersByIds(client, userIds) {
  const normalized = normalizeIdList(userIds);
  if (normalized.length === 0) {
    return [];
  }
  const { rows } = await client.query(
    `${USER_BASE_SELECT}
     WHERE u.id = ANY($1::int[])
     ORDER BY u.id ASC`,
    [normalized]
  );
  return rows.map(mapUserRow);
}

function emptyProjectUserMetrics() {
  return {
    participation: null,
    groups: [],
    sketchesTotal: 0,
    sketchesPersonal: 0,
    sketchesForumShared: 0,
    sketchesSurveyLinked: 0,
    sketchFolders: 0,
    surveyResponses: 0,
    surveyResponsesLastUpdatedBy: 0,
    topics: 0,
    posts: 0,
    mapBookmarks: 0,
    mapBookmarksForum: 0,
    mapBookmarksLayerLink: 0,
    mapBookmarksMapView: 0,
    fileUploads: 0,
    changeLogs: 0,
    changeLogsOpen: 0,
    dataSourcesCreated: 0,
    dataSourcesUploaded: 0,
    overlayDataTables: 0,
    projectBackgroundJobs: 0,
    resolvableLayerCommentsAuthored: 0,
    resolvableLayerCommentsResolved: 0,
    apiKeys: 0,
    apiKeysActive: 0,
    projectInvites: 0,
    pendingTopicNotifications: 0,
    topicNotificationUnsubscribes: 0,
    participantsApprovedBy: 0,
    participantsDeniedBy: 0,
    isProjectCreator: false,
  };
}

function countProjectUserActivity(metrics) {
  return (
    metrics.sketchesTotal +
    metrics.sketchFolders +
    metrics.surveyResponses +
    metrics.topics +
    metrics.posts +
    metrics.mapBookmarks +
    metrics.fileUploads +
    metrics.changeLogs +
    metrics.dataSourcesCreated +
    metrics.dataSourcesUploaded +
    metrics.overlayDataTables +
    metrics.projectBackgroundJobs +
    metrics.resolvableLayerCommentsAuthored +
    metrics.resolvableLayerCommentsResolved +
    metrics.apiKeys +
    metrics.projectInvites +
    metrics.participantsApprovedBy +
    metrics.participantsDeniedBy +
    metrics.surveyResponsesLastUpdatedBy
  );
}

/**
 * Gather full per-user and per-project summary stats and risk callouts
 * for a set of candidate user IDs.
 */
async function getUsersSummary(client, userIds) {
  const normalizedIds = normalizeIdList(userIds);
  const users = await findUsersByIds(client, normalizedIds);
  const foundIds = users.map((u) => u.id);
  if (foundIds.length === 0) {
    return {
      users: [],
      projects: [],
      unscopedMapBookmarksByUser: {},
      projectsCreatedByUser: {},
      surveyEmailAccessConcerns: [],
      openChangelogCollisions: [],
      duplicateSurveyResponses: [],
    };
  }

  const canonicalEmails = normalizeEmailList(users.map((u) => u.canonicalEmail));

  const run = (sqlText, params) => client.query(sqlText, params);

  const participantsRes = await run(
    `SELECT
       pp.project_id,
       pp.user_id,
       COALESCE(pp.is_admin, false) AS is_admin,
       pp.approved,
       pp.share_profile,
       pp.is_banned_from_forums,
       pp.requested_at,
       pp.approved_by,
       pp.denied_by,
       pp.approved_or_denied_on
     FROM public.project_participants pp
     WHERE pp.user_id = ANY($1::int[])`,
    [foundIds]
  );
  const groupsRes = await run(
    `SELECT
       pg.project_id,
       pgm.user_id,
       pg.id AS group_id,
       pg.name AS group_name
     FROM public.project_group_members pgm
     JOIN public.project_groups pg ON pg.id = pgm.group_id
     WHERE pgm.user_id = ANY($1::int[])
     ORDER BY pg.name ASC, pg.id ASC`,
    [foundIds]
  );
  const createdProjectsRes = await run(
    `SELECT id AS project_id, creator_id AS user_id
     FROM public.projects
     WHERE creator_id = ANY($1::int[])`,
    [foundIds]
  );
  const sketchesRes = await run(
    `SELECT
       sc.project_id,
       s.user_id,
       count(*)::int AS total,
       count(*) FILTER (
         WHERE s.post_id IS NULL
           AND s.response_id IS NULL
           AND COALESCE(s.shared_in_forum, false) = false
       )::int AS personal,
       count(*) FILTER (
         WHERE s.post_id IS NOT NULL OR COALESCE(s.shared_in_forum, false) = true
       )::int AS forum_shared,
       count(*) FILTER (WHERE s.response_id IS NOT NULL)::int AS survey_linked
     FROM public.sketches s
     JOIN public.sketch_classes sc ON sc.id = s.sketch_class_id
     WHERE s.user_id = ANY($1::int[])
     GROUP BY sc.project_id, s.user_id`,
    [foundIds]
  );
  const sketchFoldersRes = await run(
    `SELECT project_id, user_id, count(*)::int AS total
     FROM public.sketch_folders
     WHERE user_id = ANY($1::int[])
     GROUP BY project_id, user_id`,
    [foundIds]
  );
  const surveyResponsesRes = await run(
    `SELECT s.project_id, sr.user_id, count(*)::int AS total
     FROM public.survey_responses sr
     JOIN public.surveys s ON s.id = sr.survey_id
     WHERE sr.user_id = ANY($1::int[])
     GROUP BY s.project_id, sr.user_id`,
    [foundIds]
  );
  const surveyUpdatedByRes = await run(
    `SELECT s.project_id, sr.last_updated_by_id AS user_id, count(*)::int AS total
     FROM public.survey_responses sr
     JOIN public.surveys s ON s.id = sr.survey_id
     WHERE sr.last_updated_by_id = ANY($1::int[])
     GROUP BY s.project_id, sr.last_updated_by_id`,
    [foundIds]
  );
  const topicsRes = await run(
    `SELECT f.project_id, t.author_id AS user_id, count(*)::int AS total
     FROM public.topics t
     JOIN public.forums f ON f.id = t.forum_id
     WHERE t.author_id = ANY($1::int[])
     GROUP BY f.project_id, t.author_id`,
    [foundIds]
  );
  const postsRes = await run(
    `SELECT f.project_id, p.author_id AS user_id, count(*)::int AS total
     FROM public.posts p
     JOIN public.topics t ON t.id = p.topic_id
     JOIN public.forums f ON f.id = t.forum_id
     WHERE p.author_id = ANY($1::int[])
     GROUP BY f.project_id, p.author_id`,
    [foundIds]
  );
  const bookmarksRes = await run(
    `SELECT
       project_id,
       user_id,
       count(*)::int AS total,
       count(*) FILTER (WHERE kind = 'forum')::int AS forum_count,
       count(*) FILTER (WHERE kind = 'layer_link')::int AS layer_link_count,
       count(*) FILTER (WHERE kind = 'map_view')::int AS map_view_count
     FROM public.map_bookmarks
     WHERE user_id = ANY($1::int[])
       AND project_id IS NOT NULL
     GROUP BY project_id, user_id`,
    [foundIds]
  );
  const unscopedBookmarksRes = await run(
    `SELECT user_id, count(*)::int AS total
     FROM public.map_bookmarks
     WHERE user_id = ANY($1::int[])
       AND project_id IS NULL
     GROUP BY user_id`,
    [foundIds]
  );
  const fileUploadsRes = await run(
    `SELECT project_id, user_id, count(*)::int AS total
     FROM public.file_uploads
     WHERE user_id = ANY($1::int[])
     GROUP BY project_id, user_id`,
    [foundIds]
  );
  const changeLogsRes = await run(
    `SELECT
       project_id,
       editor_id AS user_id,
       count(*)::int AS total,
       count(*) FILTER (WHERE status = 'open')::int AS open_count
     FROM public.change_logs
     WHERE editor_id = ANY($1::int[])
     GROUP BY project_id, editor_id`,
    [foundIds]
  );
  const dataSourcesCreatedRes = await run(
    `SELECT project_id, created_by AS user_id, count(*)::int AS total
     FROM public.data_sources
     WHERE created_by = ANY($1::int[])
     GROUP BY project_id, created_by`,
    [foundIds]
  );
  const dataSourcesUploadedRes = await run(
    `SELECT project_id, uploaded_by AS user_id, count(*)::int AS total
     FROM public.data_sources
     WHERE uploaded_by = ANY($1::int[])
     GROUP BY project_id, uploaded_by`,
    [foundIds]
  );
  const overlayTablesRes = await run(
    `SELECT project_id, created_by AS user_id, count(*)::int AS total
     FROM public.overlay_data_tables
     WHERE created_by = ANY($1::int[])
     GROUP BY project_id, created_by`,
    [foundIds]
  );
  const bgJobsRes = await run(
    `SELECT project_id, user_id, count(*)::int AS total
     FROM public.project_background_jobs
     WHERE user_id = ANY($1::int[])
     GROUP BY project_id, user_id`,
    [foundIds]
  );
  const commentsAuthoredRes = await run(
    `SELECT project_id, author_id AS user_id, count(*)::int AS total
     FROM public.resolvable_layer_comments
     WHERE author_id = ANY($1::int[])
     GROUP BY project_id, author_id`,
    [foundIds]
  );
  const commentsResolvedRes = await run(
    `SELECT project_id, resolved_by_id AS user_id, count(*)::int AS total
     FROM public.resolvable_layer_comments
     WHERE resolved_by_id = ANY($1::int[])
     GROUP BY project_id, resolved_by_id`,
    [foundIds]
  );
  const apiKeysRes = await run(
    `SELECT
       project_id,
       created_by AS user_id,
       count(*)::int AS total,
       count(*) FILTER (
         WHERE NOT is_revoked AND (expires_at IS NULL OR expires_at > now())
       )::int AS active_count
     FROM public.api_keys
     WHERE created_by = ANY($1::int[])
     GROUP BY project_id, created_by`,
    [foundIds]
  );
  const invitesRes = await run(
    `SELECT project_id, user_id, count(*)::int AS total
     FROM public.project_invites
     WHERE user_id = ANY($1::int[])
     GROUP BY project_id, user_id`,
    [foundIds]
  );
  const pendingNotifsRes = await run(
    `SELECT f.project_id, ptn.user_id, count(*)::int AS total
     FROM public.pending_topic_notifications ptn
     JOIN public.topics t ON t.id = ptn.topic_id
     JOIN public.forums f ON f.id = t.forum_id
     WHERE ptn.user_id = ANY($1::int[])
     GROUP BY f.project_id, ptn.user_id`,
    [foundIds]
  );
  const unsubscribesRes = await run(
    `SELECT f.project_id, tnu.user_id, count(*)::int AS total
     FROM public.topic_notification_unsubscribes tnu
     JOIN public.topics t ON t.id = tnu.topic_id
     JOIN public.forums f ON f.id = t.forum_id
     WHERE tnu.user_id = ANY($1::int[])
     GROUP BY f.project_id, tnu.user_id`,
    [foundIds]
  );
  const approvedOthersRes = await run(
    `SELECT project_id, approved_by AS user_id, count(*)::int AS total
     FROM public.project_participants
     WHERE approved_by = ANY($1::int[])
     GROUP BY project_id, approved_by`,
    [foundIds]
  );
  const deniedOthersRes = await run(
    `SELECT project_id, denied_by AS user_id, count(*)::int AS total
     FROM public.project_participants
     WHERE denied_by = ANY($1::int[])
     GROUP BY project_id, denied_by`,
    [foundIds]
  );
  const surveyEmailConcernsRes = await run(
    `SELECT
       s.id AS survey_id,
       s.name AS survey_name,
       s.project_id,
       p.name AS project_name,
       p.slug AS project_slug,
       s.limit_response_access_to_listed_users AS listed_emails
     FROM public.surveys s
     JOIN public.projects p ON p.id = s.project_id
     WHERE cardinality(s.limit_response_access_to_listed_users) > 0
       AND EXISTS (
         SELECT 1
         FROM unnest(s.limit_response_access_to_listed_users) AS listed(email)
         WHERE lower(trim(listed.email)) = ANY($1::text[])
       )
     ORDER BY p.id ASC, s.id ASC`,
    [canonicalEmails]
  );
  const openChangelogCollisionsRes = await run(
    `SELECT
       cl.project_id,
       p.name AS project_name,
       cl.entity_type,
       cl.entity_id,
       cl.field_group::text AS field_group,
       array_agg(DISTINCT cl.editor_id ORDER BY cl.editor_id) AS editor_ids,
       count(*)::int AS open_count
     FROM public.change_logs cl
     JOIN public.projects p ON p.id = cl.project_id
     WHERE cl.editor_id = ANY($1::int[])
       AND cl.status = 'open'
     GROUP BY cl.project_id, p.name, cl.entity_type, cl.entity_id, cl.field_group
     HAVING count(*) > 1
     ORDER BY cl.project_id ASC, cl.entity_type ASC, cl.entity_id ASC`,
    [foundIds]
  );
  const duplicateSurveyResponsesRes = await run(
    `SELECT
       sr.survey_id,
       s.name AS survey_name,
       s.project_id,
       p.name AS project_name,
       s.limit_to_single_response,
       array_agg(DISTINCT sr.user_id ORDER BY sr.user_id) AS user_ids,
       count(*)::int AS response_count
     FROM public.survey_responses sr
     JOIN public.surveys s ON s.id = sr.survey_id
     JOIN public.projects p ON p.id = s.project_id
     WHERE sr.user_id = ANY($1::int[])
     GROUP BY sr.survey_id, s.name, s.project_id, p.name, s.limit_to_single_response
     HAVING count(DISTINCT sr.user_id) > 1
     ORDER BY s.project_id ASC, sr.survey_id ASC`,
    [foundIds]
  );

  const projectIds = new Set();
  const collectProjectIds = (res) => {
    for (const row of res.rows) {
      if (row.project_id != null) {
        projectIds.add(row.project_id);
      }
    }
  };
  for (const res of [
    participantsRes,
    groupsRes,
    createdProjectsRes,
    sketchesRes,
    sketchFoldersRes,
    surveyResponsesRes,
    surveyUpdatedByRes,
    topicsRes,
    postsRes,
    bookmarksRes,
    fileUploadsRes,
    changeLogsRes,
    dataSourcesCreatedRes,
    dataSourcesUploadedRes,
    overlayTablesRes,
    bgJobsRes,
    commentsAuthoredRes,
    commentsResolvedRes,
    apiKeysRes,
    invitesRes,
    pendingNotifsRes,
    unsubscribesRes,
    approvedOthersRes,
    deniedOthersRes,
  ]) {
    collectProjectIds(res);
  }

  const projectListIds = Array.from(projectIds);
  const projectMetaById = new Map();
  if (projectListIds.length > 0) {
    const { rows: projRows } = await client.query(
      `SELECT id, name, slug, access_control::text AS access_control
       FROM public.projects
       WHERE id = ANY($1::int[])
       ORDER BY name ASC, id ASC`,
      [projectListIds]
    );
    for (const row of projRows) {
      const byUser = {};
      for (const uid of foundIds) {
        byUser[uid] = emptyProjectUserMetrics();
      }
      projectMetaById.set(row.id, {
        id: row.id,
        name: row.name,
        slug: row.slug,
        accessControl: row.access_control,
        byUser,
      });
    }
  }

  const getMetrics = (projectId, userId) => {
    const proj = projectMetaById.get(projectId);
    if (!proj || !proj.byUser[userId]) {
      return null;
    }
    return proj.byUser[userId];
  };

  for (const row of participantsRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) {
      m.participation = {
        isAdmin: Boolean(row.is_admin),
        approved: Boolean(row.approved),
        shareProfile: Boolean(row.share_profile),
        isBannedFromForums: Boolean(row.is_banned_from_forums),
        requestedAt: row.requested_at,
        approvedBy: row.approved_by,
        deniedBy: row.denied_by,
        approvedOrDeniedOn: row.approved_or_denied_on,
      };
    }
  }

  for (const row of groupsRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) {
      m.groups.push({ id: row.group_id, name: row.group_name });
    }
  }

  const projectsCreatedByUser = {};
  for (const uid of foundIds) {
    projectsCreatedByUser[uid] = 0;
  }
  for (const row of createdProjectsRes.rows) {
    projectsCreatedByUser[row.user_id] =
      (projectsCreatedByUser[row.user_id] || 0) + 1;
    const m = getMetrics(row.project_id, row.user_id);
    if (m) {
      m.isProjectCreator = true;
    }
  }

  for (const row of sketchesRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) {
      m.sketchesTotal = row.total;
      m.sketchesPersonal = row.personal;
      m.sketchesForumShared = row.forum_shared;
      m.sketchesSurveyLinked = row.survey_linked;
    }
  }
  for (const row of sketchFoldersRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.sketchFolders = row.total;
  }
  for (const row of surveyResponsesRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.surveyResponses = row.total;
  }
  for (const row of surveyUpdatedByRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.surveyResponsesLastUpdatedBy = row.total;
  }
  for (const row of topicsRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.topics = row.total;
  }
  for (const row of postsRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.posts = row.total;
  }
  for (const row of bookmarksRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) {
      m.mapBookmarks = row.total;
      m.mapBookmarksForum = row.forum_count;
      m.mapBookmarksLayerLink = row.layer_link_count;
      m.mapBookmarksMapView = row.map_view_count;
    }
  }
  for (const row of fileUploadsRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.fileUploads = row.total;
  }
  for (const row of changeLogsRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) {
      m.changeLogs = row.total;
      m.changeLogsOpen = row.open_count;
    }
  }
  for (const row of dataSourcesCreatedRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.dataSourcesCreated = row.total;
  }
  for (const row of dataSourcesUploadedRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.dataSourcesUploaded = row.total;
  }
  for (const row of overlayTablesRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.overlayDataTables = row.total;
  }
  for (const row of bgJobsRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.projectBackgroundJobs = row.total;
  }
  for (const row of commentsAuthoredRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.resolvableLayerCommentsAuthored = row.total;
  }
  for (const row of commentsResolvedRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.resolvableLayerCommentsResolved = row.total;
  }
  for (const row of apiKeysRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) {
      m.apiKeys = row.total;
      m.apiKeysActive = row.active_count;
    }
  }
  for (const row of invitesRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.projectInvites = row.total;
  }
  for (const row of pendingNotifsRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.pendingTopicNotifications = row.total;
  }
  for (const row of unsubscribesRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.topicNotificationUnsubscribes = row.total;
  }
  for (const row of approvedOthersRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.participantsApprovedBy = row.total;
  }
  for (const row of deniedOthersRes.rows) {
    const m = getMetrics(row.project_id, row.user_id);
    if (m) m.participantsDeniedBy = row.total;
  }

  const unscopedMapBookmarksByUser = {};
  for (const uid of foundIds) {
    unscopedMapBookmarksByUser[uid] = 0;
  }
  for (const row of unscopedBookmarksRes.rows) {
    unscopedMapBookmarksByUser[row.user_id] = row.total;
  }

  const projects = Array.from(projectMetaById.values()).map((proj) => {
    let overlappingUsers = 0;
    let totalActivity = 0;
    for (const uid of foundIds) {
      const m = proj.byUser[uid];
      const act = countProjectUserActivity(m);
      totalActivity += act;
      if (m.participation || m.groups.length > 0 || act > 0 || m.isProjectCreator) {
        overlappingUsers += 1;
      }
    }
    return {
      ...proj,
      involvedUserCount: overlappingUsers,
      totalActivity,
    };
  });

  // Sort projects: overlapping multi-user projects first, then by total activity descending, then by name.
  projects.sort((a, b) => {
    if (b.involvedUserCount !== a.involvedUserCount) {
      return b.involvedUserCount - a.involvedUserCount;
    }
    if (b.totalActivity !== a.totalActivity) {
      return b.totalActivity - a.totalActivity;
    }
    return a.name.localeCompare(b.name);
  });

  const canonicalSet = new Set(canonicalEmails);
  const surveyEmailAccessConcerns = surveyEmailConcernsRes.rows.map((row) => {
    const listedEmails = Array.isArray(row.listed_emails)
      ? row.listed_emails
      : [];
    const matchedEmails = listedEmails.filter((e) =>
      canonicalSet.has(String(e || "").trim().toLowerCase())
    );
    return {
      surveyId: row.survey_id,
      surveyName: row.survey_name,
      projectId: row.project_id,
      projectName: row.project_name,
      projectSlug: row.project_slug,
      listedEmails,
      matchedEmails,
    };
  });

  const openChangelogCollisions = openChangelogCollisionsRes.rows.map((row) => ({
    projectId: row.project_id,
    projectName: row.project_name,
    entityType: row.entity_type,
    entityId: row.entity_id,
    fieldGroup: row.field_group,
    editorIds: row.editor_ids,
    openCount: row.open_count,
  }));

  const duplicateSurveyResponses = duplicateSurveyResponsesRes.rows.map(
    (row) => ({
      surveyId: row.survey_id,
      surveyName: row.survey_name,
      projectId: row.project_id,
      projectName: row.project_name,
      limitToSingleResponse: Boolean(row.limit_to_single_response),
      userIds: row.user_ids,
      responseCount: row.response_count,
    })
  );

  return {
    users,
    projects,
    unscopedMapBookmarksByUser,
    projectsCreatedByUser,
    surveyEmailAccessConcerns,
    openChangelogCollisions,
    duplicateSurveyResponses,
  };
}

/**
 * Filter survey response-access email list concerns down to genuine concerns:
 * - Before a target is selected: flag if multiple distinct canonical emails are
 *   involved (or any listed email belongs to one of the candidate users when
 *   not all candidates share that email).
 * - After a target is selected: flag if any consolidated user's email is listed
 *   on a survey that does NOT already include the target user's canonical email.
 */
function filterSurveyEmailConcerns(summary, { targetUserId = null, mergeUserIds = null } = {}) {
  if (!summary.surveyEmailAccessConcerns || summary.surveyEmailAccessConcerns.length === 0) {
    return [];
  }
  const userById = new Map(summary.users.map((u) => [u.id, u]));

  if (targetUserId != null) {
    const target = userById.get(targetUserId);
    if (!target) {
      return summary.surveyEmailAccessConcerns;
    }
    const targetEmail = target.canonicalEmail.trim().toLowerCase();
    const mergeIds = mergeUserIds || summary.users.filter((u) => u.id !== targetUserId).map((u) => u.id);
    const mergeEmails = new Set(
      mergeIds
        .map((id) => userById.get(id))
        .filter(Boolean)
        .map((u) => u.canonicalEmail.trim().toLowerCase())
    );

    return summary.surveyEmailAccessConcerns.filter((concern) => {
      const listedLower = new Set(
        concern.listedEmails.map((e) => String(e || "").trim().toLowerCase())
      );
      const hasMergedEmail = Array.from(mergeEmails).some((e) => listedLower.has(e));
      const targetAlreadyListed = listedLower.has(targetEmail);
      return hasMergedEmail && !targetAlreadyListed;
    });
  }

  // Before target is chosen: only a concern if the matched users don't all share the same canonical email
  // or if a survey lists an email that not every candidate user has.
  const distinctEmails = new Set(
    summary.users.map((u) => u.canonicalEmail.trim().toLowerCase())
  );
  if (distinctEmails.size <= 1) {
    return [];
  }
  return summary.surveyEmailAccessConcerns.filter((concern) => {
    const listedLower = new Set(
      concern.listedEmails.map((e) => String(e || "").trim().toLowerCase())
    );
    return Array.from(distinctEmails).some((e) => !listedLower.has(e));
  });
}

/**
 * Dynamically discover every FK referencing public.users(id) across all schemas
 * and assert zero rows remain referencing `mergeUserIds` before deleting users.
 */
async function assertNoRemainingForeignKeyReferences(client, mergeUserIds) {
  const { rows: fkRows } = await client.query(`
    SELECT
      ns.nspname AS table_schema,
      src.relname AS table_name,
      att.attname AS column_name,
      con.conname AS constraint_name
    FROM pg_constraint con
    JOIN pg_class src ON src.oid = con.conrelid
    JOIN pg_namespace ns ON ns.oid = src.relnamespace
    JOIN pg_class dst ON dst.oid = con.confrelid
    JOIN pg_namespace nd ON nd.oid = dst.relnamespace
    JOIN unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
    JOIN pg_attribute att ON att.attrelid = src.oid AND att.attnum = k.attnum
    WHERE con.contype = 'f'
      AND nd.nspname = 'public'
      AND dst.relname = 'users'
    ORDER BY ns.nspname, src.relname, att.attname
  `);

  const remaining = [];
  for (const fk of fkRows) {
    const fqTable = `${quoteIdent(fk.table_schema)}.${quoteIdent(fk.table_name)}`;
    const col = quoteIdent(fk.column_name);
    const { rows } = await client.query(
      `SELECT count(*)::int AS cnt FROM ${fqTable} WHERE ${col} = ANY($1::int[])`,
      [mergeUserIds]
    );
    if (rows[0].cnt > 0) {
      remaining.push({
        table: `${fk.table_schema}.${fk.table_name}`,
        column: fk.column_name,
        constraint: fk.constraint_name,
        count: rows[0].cnt,
      });
    }
  }

  if (remaining.length > 0) {
    const details = remaining
      .map((r) => `${r.table}.${r.column} (${r.count} row(s), constraint ${r.constraint})`)
      .join(", ");
    const err = new Error(
      `Aborting user deletion: unhandled foreign key references remain: ${details}`
    );
    err.code = "UNHANDLED_FK_REFERENCES";
    err.remainingReferences = remaining;
    throw err;
  }

  return fkRows.length;
}

/**
 * Atomically consolidate `mergeUserIds` into `targetUserId`.
 *
 * Accepts a `pg.Client` or `pg.Pool`. When given a `pg.Pool`, checks out a
 * dedicated client for the transaction and releases it in `finally`.
 */
async function consolidateUsers(clientOrPool, options) {
  const {
    targetUserId: rawTarget,
    mergeUserIds: rawMergeIds,
    deleteUsers = false,
    copyProfileFromUserId = null,
    dryRun = false,
    manageTransaction = true,
  } = options || {};

  const targetUserId = Number(rawTarget);
  if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0) {
    throw new Error(`Invalid targetUserId: ${rawTarget}`);
  }
  const mergeUserIds = normalizeIdList(rawMergeIds);
  if (mergeUserIds.length === 0) {
    throw new Error("mergeUserIds must contain at least one user ID");
  }
  if (mergeUserIds.includes(targetUserId)) {
    throw new Error(
      `targetUserId (${targetUserId}) cannot also appear in mergeUserIds`
    );
  }
  if (copyProfileFromUserId != null) {
    const copyId = Number(copyProfileFromUserId);
    if (!Number.isSafeInteger(copyId) || !mergeUserIds.includes(copyId)) {
      throw new Error(
        `copyProfileFromUserId (${copyProfileFromUserId}) must be one of mergeUserIds`
      );
    }
  }

  const allInvolvedIds = [targetUserId, ...mergeUserIds];

  const isPool =
    typeof clientOrPool.connect === "function" &&
    typeof clientOrPool.totalCount === "number";
  const client = isPool ? await clientOrPool.connect() : clientOrPool;
  let beganTransaction = false;

  try {
    if (manageTransaction) {
      await client.query("BEGIN");
      beganTransaction = true;
    }

    // Lock all involved user rows in deterministic order to avoid deadlocks.
    const { rows: lockedUsers } = await client.query(
      `SELECT id FROM public.users WHERE id = ANY($1::int[]) ORDER BY id ASC FOR UPDATE`,
      [allInvolvedIds]
    );
    const lockedSet = new Set(lockedUsers.map((r) => r.id));
    const missingIds = allInvolvedIds.filter((id) => !lockedSet.has(id));
    if (missingIds.length > 0) {
      throw new Error(`User ID(s) not found: ${missingIds.join(", ")}`);
    }

    // Validate optional profile copy strictly before any writes.
    let copiedProfileFromUserId = null;
    if (copyProfileFromUserId != null) {
      const copyId = Number(copyProfileFromUserId);
      const { rows: profileRows } = await client.query(
        `SELECT user_id FROM public.user_profiles WHERE user_id = ANY($1::int[])`,
        [[targetUserId, copyId]]
      );
      const hasTargetProfile = profileRows.some((r) => r.user_id === targetUserId);
      const hasSourceProfile = profileRows.some((r) => r.user_id === copyId);
      if (hasTargetProfile) {
        throw new Error(
          `Target user ${targetUserId} already has a user_profiles row; refusing to overwrite profile info`
        );
      }
      if (!hasSourceProfile) {
        throw new Error(
          `User ${copyId} does not have a user_profiles row to copy`
        );
      }
      copiedProfileFromUserId = copyId;
    }

    // Capture baseline safety invariants before any mutations.
    const otherParticipantsBaseRes = await client.query(
      `SELECT count(*)::int AS cnt
       FROM public.project_participants
       WHERE NOT (user_id = ANY($1::int[]))`,
      [allInvolvedIds]
    );
    const keptParticipantsBaseRes = await client.query(
      `SELECT count(*)::int AS cnt
       FROM public.project_participants
       WHERE user_id = ANY($1::int[])`,
      [mergeUserIds]
    );
    const apiKeysBaseRes = await client.query(
      `SELECT count(*)::int AS cnt FROM public.api_keys`
    );
    const baselineOtherParticipants = otherParticipantsBaseRes.rows[0].cnt;
    const baselineMergedParticipants = keptParticipantsBaseRes.rows[0].cnt;
    const baselineApiKeys = apiKeysBaseRes.rows[0].cnt;

    // Suppress user triggers (e.g. survey_responses "Cannot change userid",
    // last_updated_by_id overwrite, updated_at clobber, draft TOC dirty flags,
    // broken send_email_verification on DELETE) without taking DDL locks.
    try {
      await client.query("SET LOCAL session_replication_role = replica");
    } catch (err) {
      const wrapped = new Error(
        `Failed to set session_replication_role = replica (requires superuser/rds_superuser such as bastion admin): ${err.message}`
      );
      wrapped.cause = err;
      throw wrapped;
    }

    const counts = {};

    // 1. Optional profile copy when target has no user_profiles row (Decision #7).
    if (copiedProfileFromUserId != null) {
      const res = await client.query(
        `INSERT INTO public.user_profiles (
           user_id,
           fullname,
           nickname,
           picture,
           email,
           affiliations,
           enable_ai_data_analyst,
           ai_data_analyst_enabled_at,
           was_prompted_to_enable_ai_data_analyst_at
         )
         SELECT
           $1,
           fullname,
           nickname,
           picture,
           email,
           affiliations,
           enable_ai_data_analyst,
           ai_data_analyst_enabled_at,
           was_prompted_to_enable_ai_data_analyst_at
         FROM public.user_profiles
         WHERE user_id = $2`,
        [targetUserId, copiedProfileFromUserId]
      );
      counts.userProfilesCopied = res.rowCount;
    } else {
      counts.userProfilesCopied = 0;
    }

    // 2. Swap project_participants.approved_by and denied_by FIRST so no user's
    // participation row can ever hold a dangling or cascade-vulnerable reference.
    {
      const r1 = await client.query(
        `UPDATE public.project_participants
         SET approved_by = $1
         WHERE approved_by = ANY($2::int[])`,
        [targetUserId, mergeUserIds]
      );
      const r2 = await client.query(
        `UPDATE public.project_participants
         SET denied_by = $1
         WHERE denied_by = ANY($2::int[])`,
        [targetUserId, mergeUserIds]
      );
      counts.projectParticipantsApprovedBy = r1.rowCount;
      counts.projectParticipantsDeniedBy = r2.rowCount;
    }

    // 3. Merge project_participants per project individually onto targetUserId:
    //    - is_admin: bool_or
    //    - approved: bool_or (and true if is_admin)
    //    - share_profile: bool_or per project individually (Decision #3)
    //    - is_banned_from_forums: false (Decision #2)
    //    - requested_at: earliest (min)
    //    - approved_by / denied_by / approved_or_denied_on: reconciled cleanly
    {
      const mergedParticipantsRes = await client.query(
        `WITH involved AS (
           SELECT *
           FROM public.project_participants
           WHERE user_id = ANY($2::int[])
         ),
         agg AS (
           SELECT
             project_id,
             bool_or(COALESCE(is_admin, false)) AS is_admin,
             (bool_or(approved) OR bool_or(COALESCE(is_admin, false))) AS approved,
             bool_or(share_profile) AS share_profile,
             min(requested_at) AS requested_at
           FROM involved
           GROUP BY project_id
         ),
         best_approved AS (
           SELECT DISTINCT ON (project_id)
             project_id,
             approved_by,
             approved_or_denied_on
           FROM involved
           WHERE approved = true
           ORDER BY
             project_id,
             (user_id = $1) DESC,
             (approved_by IS NOT NULL) DESC,
             approved_or_denied_on DESC NULLS LAST,
             user_id ASC
         ),
         best_denied AS (
           SELECT DISTINCT ON (project_id)
             project_id,
             denied_by,
             approved_or_denied_on
           FROM involved
           WHERE approved = false AND denied_by IS NOT NULL
           ORDER BY
             project_id,
             (user_id = $1) DESC,
             approved_or_denied_on DESC NULLS LAST,
             user_id ASC
         )
         INSERT INTO public.project_participants (
           user_id,
           project_id,
           is_admin,
           approved,
           requested_at,
           share_profile,
           is_banned_from_forums,
           approved_by,
           denied_by,
           approved_or_denied_on
         )
         SELECT
           $1,
           a.project_id,
           a.is_admin,
           a.approved,
           COALESCE(a.requested_at, timezone('utc'::text, now())),
           a.share_profile,
           false,
           CASE WHEN a.approved THEN ba.approved_by ELSE NULL END,
           CASE WHEN a.approved THEN NULL ELSE bd.denied_by END,
           CASE WHEN a.approved THEN ba.approved_or_denied_on ELSE bd.approved_or_denied_on END
         FROM agg a
         LEFT JOIN best_approved ba ON ba.project_id = a.project_id
         LEFT JOIN best_denied bd ON bd.project_id = a.project_id
         ON CONFLICT (user_id, project_id) DO UPDATE SET
           is_admin = EXCLUDED.is_admin,
           approved = EXCLUDED.approved,
           requested_at = EXCLUDED.requested_at,
           share_profile = EXCLUDED.share_profile,
           is_banned_from_forums = false,
           approved_by = EXCLUDED.approved_by,
           denied_by = EXCLUDED.denied_by,
           approved_or_denied_on = EXCLUDED.approved_or_denied_on`,
        [targetUserId, allInvolvedIds]
      );
      counts.projectParticipantsMerged = mergedParticipantsRes.rowCount;
    }

    // 4. Union project_group_members onto targetUserId.
    {
      const r = await client.query(
        `INSERT INTO public.project_group_members (group_id, user_id)
         SELECT DISTINCT group_id, $1::int
         FROM public.project_group_members
         WHERE user_id = ANY($2::int[])
         ON CONFLICT (group_id, user_id) DO NOTHING`,
        [targetUserId, mergeUserIds]
      );
      counts.projectGroupMembersAdded = r.rowCount;
    }

    // 5. Resolve open change_logs collisions across ALL involved users
    //    (handles both target+source and sourceA+sourceB collisions), then reassign.
    {
      const closedRes = await client.query(
        `WITH ranked AS (
           SELECT
             id,
             row_number() OVER (
               PARTITION BY project_id, entity_type, entity_id, field_group
               ORDER BY (editor_id = $1) DESC, last_at DESC, id DESC
             ) AS rn
           FROM public.change_logs
           WHERE editor_id = ANY($2::int[])
             AND status = 'open'
         )
         UPDATE public.change_logs
         SET status = 'closed'
         WHERE id IN (SELECT id FROM ranked WHERE rn > 1)`,
        [targetUserId, allInvolvedIds]
      );
      counts.changeLogsClosedForConflict = closedRes.rowCount;

      const movedRes = await client.query(
        `UPDATE public.change_logs
         SET editor_id = $1
         WHERE editor_id = ANY($2::int[])`,
        [targetUserId, mergeUserIds]
      );
      counts.changeLogs = movedRes.rowCount;
    }

    // 6. Reassign all content, admin/spatial data, and audit columns.
    const updates = [
      ["sketches", "UPDATE public.sketches SET user_id = $1 WHERE user_id = ANY($2::int[])"],
      ["sketchFolders", "UPDATE public.sketch_folders SET user_id = $1 WHERE user_id = ANY($2::int[])"],
      ["surveyResponses", "UPDATE public.survey_responses SET user_id = $1 WHERE user_id = ANY($2::int[])"],
      ["surveyResponsesLastUpdatedBy", "UPDATE public.survey_responses SET last_updated_by_id = $1 WHERE last_updated_by_id = ANY($2::int[])"],
      ["topics", "UPDATE public.topics SET author_id = $1 WHERE author_id = ANY($2::int[])"],
      ["posts", "UPDATE public.posts SET author_id = $1 WHERE author_id = ANY($2::int[])"],
      ["mapBookmarks", "UPDATE public.map_bookmarks SET user_id = $1 WHERE user_id = ANY($2::int[])"],
      ["fileUploads", "UPDATE public.file_uploads SET user_id = $1 WHERE user_id = ANY($2::int[])"],
      ["dataSourcesCreatedBy", "UPDATE public.data_sources SET created_by = $1 WHERE created_by = ANY($2::int[])"],
      ["dataSourcesUploadedBy", "UPDATE public.data_sources SET uploaded_by = $1 WHERE uploaded_by = ANY($2::int[])"],
      ["overlayDataTables", "UPDATE public.overlay_data_tables SET created_by = $1 WHERE created_by = ANY($2::int[])"],
      ["projectBackgroundJobs", "UPDATE public.project_background_jobs SET user_id = $1 WHERE user_id = ANY($2::int[])"],
      ["resolvableLayerCommentsAuthor", "UPDATE public.resolvable_layer_comments SET author_id = $1 WHERE author_id = ANY($2::int[])"],
      ["resolvableLayerCommentsResolvedBy", "UPDATE public.resolvable_layer_comments SET resolved_by_id = $1 WHERE resolved_by_id = ANY($2::int[])"],
      ["apiKeys", "UPDATE public.api_keys SET created_by = $1 WHERE created_by = ANY($2::int[])"],
      ["projectsCreator", "UPDATE public.projects SET creator_id = $1 WHERE creator_id = ANY($2::int[])"],
      ["projectInvites", "UPDATE public.project_invites SET user_id = $1 WHERE user_id = ANY($2::int[])"],
    ];

    for (const [key, sqlText] of updates) {
      const r = await client.query(sqlText, [targetUserId, mergeUserIds]);
      counts[key] = r.rowCount;
    }

    // 7. Handle pending_topic_notifications safely (deduplicated across mergeUserIds
    //    and skipping topics target already has queued or unsubscribed from).
    {
      const movedNotifsRes = await client.query(
        `WITH winners AS (
           SELECT id
           FROM (
             SELECT
               ptn.id,
               row_number() OVER (
                 PARTITION BY ptn.topic_id
                 ORDER BY ptn.created_at ASC, ptn.id ASC
               ) AS rn
             FROM public.pending_topic_notifications ptn
             WHERE ptn.user_id = ANY($2::int[])
               AND NOT EXISTS (
                 SELECT 1 FROM public.pending_topic_notifications existing
                 WHERE existing.topic_id = ptn.topic_id
                   AND existing.user_id = $1
               )
               AND NOT EXISTS (
                 SELECT 1 FROM public.topic_notification_unsubscribes unsub
                 WHERE unsub.topic_id = ptn.topic_id
                   AND unsub.user_id = $1
               )
           ) sub
           WHERE rn = 1
         )
         UPDATE public.pending_topic_notifications
         SET user_id = $1
         WHERE id IN (SELECT id FROM winners)`,
        [targetUserId, mergeUserIds]
      );
      counts.pendingTopicNotificationsMoved = movedNotifsRes.rowCount;
    }

    // 8. Delete consolidated users and their account-local records only if requested.
    //    When keeping users (Decision #1 & #4), preserve their project_participants,
    //    project_group_members, user_profiles, email_notification_preferences, and
    //    topic_notification_unsubscribes untouched.
    let verifiedFkConstraintCount = 0;
    if (deleteUsers) {
      const delNotifs = await client.query(
        `DELETE FROM public.pending_topic_notifications WHERE user_id = ANY($1::int[])`,
        [mergeUserIds]
      );
      const delUnsubs = await client.query(
        `DELETE FROM public.topic_notification_unsubscribes WHERE user_id = ANY($1::int[])`,
        [mergeUserIds]
      );
      const delGroupMembers = await client.query(
        `DELETE FROM public.project_group_members WHERE user_id = ANY($1::int[])`,
        [mergeUserIds]
      );
      const delParticipants = await client.query(
        `DELETE FROM public.project_participants WHERE user_id = ANY($1::int[])`,
        [mergeUserIds]
      );
      const delProfiles = await client.query(
        `DELETE FROM public.user_profiles WHERE user_id = ANY($1::int[])`,
        [mergeUserIds]
      );
      const delEmailPrefs = await client.query(
        `DELETE FROM public.email_notification_preferences WHERE user_id = ANY($1::int[])`,
        [mergeUserIds]
      );

      counts.pendingTopicNotificationsDeleted = delNotifs.rowCount;
      counts.topicNotificationUnsubscribesDeleted = delUnsubs.rowCount;
      counts.projectGroupMembersDeleted = delGroupMembers.rowCount;
      counts.projectParticipantsDeleted = delParticipants.rowCount;
      counts.userProfilesDeleted = delProfiles.rowCount;
      counts.emailNotificationPreferencesDeleted = delEmailPrefs.rowCount;

      // Fail-closed dynamic FK verification before deleting from users.
      verifiedFkConstraintCount = await assertNoRemainingForeignKeyReferences(
        client,
        mergeUserIds
      );

      const delUsers = await client.query(
        `DELETE FROM public.users WHERE id = ANY($1::int[])`,
        [mergeUserIds]
      );
      counts.usersDeleted = delUsers.rowCount;
    } else {
      counts.pendingTopicNotificationsDeleted = 0;
      counts.topicNotificationUnsubscribesDeleted = 0;
      counts.projectGroupMembersDeleted = 0;
      counts.projectParticipantsDeleted = 0;
      counts.userProfilesDeleted = 0;
      counts.emailNotificationPreferencesDeleted = 0;
      counts.usersDeleted = 0;
    }

    // 9. Post-consolidation safety invariant assertions before COMMIT.
    const otherParticipantsAfterRes = await client.query(
      `SELECT count(*)::int AS cnt
       FROM public.project_participants
       WHERE NOT (user_id = ANY($1::int[]))`,
      [allInvolvedIds]
    );
    const apiKeysAfterRes = await client.query(
      `SELECT count(*)::int AS cnt FROM public.api_keys`
    );

    if (otherParticipantsAfterRes.rows[0].cnt !== baselineOtherParticipants) {
      throw new Error(
        `Safety invariant violated: other users' project_participants count changed from ${baselineOtherParticipants} to ${otherParticipantsAfterRes.rows[0].cnt}`
      );
    }
    if (apiKeysAfterRes.rows[0].cnt !== baselineApiKeys) {
      throw new Error(
        `Safety invariant violated: api_keys count changed from ${baselineApiKeys} to ${apiKeysAfterRes.rows[0].cnt}`
      );
    }
    if (!deleteUsers) {
      const keptAfterRes = await client.query(
        `SELECT count(*)::int AS cnt
         FROM public.project_participants
         WHERE user_id = ANY($1::int[])`,
        [mergeUserIds]
      );
      if (keptAfterRes.rows[0].cnt !== baselineMergedParticipants) {
        throw new Error(
          `Safety invariant violated: kept users' project_participants count changed from ${baselineMergedParticipants} to ${keptAfterRes.rows[0].cnt}`
        );
      }
    }

    if (manageTransaction) {
      if (dryRun) {
        await client.query("ROLLBACK");
      } else {
        await client.query("COMMIT");
      }
      beganTransaction = false;
    }

    return {
      targetUserId,
      mergeUserIds,
      deleteUsers,
      copyProfileFromUserId: copiedProfileFromUserId,
      dryRun,
      verifiedFkConstraintCount,
      counts,
    };
  } catch (err) {
    if (beganTransaction) {
      try {
        await client.query("ROLLBACK");
      } catch (_rollbackErr) {
        // Ignore rollback failure and rethrow original error.
      }
    }
    throw err;
  } finally {
    if (isPool) {
      client.release();
    }
  }
}

module.exports = {
  assertNoRemainingForeignKeyReferences,
  consolidateUsers,
  countProjectUserActivity,
  filterSurveyEmailConcerns,
  findUsersByCanonicalEmails,
  findUsersByIds,
  getUsersSummary,
};
