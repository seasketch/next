import crypto from "crypto";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { Pool, PoolClient } from "pg";
import { createPgPool, DATABASE_URL } from "./pool";

const execFileAsync = promisify(execFile);

const {
  formatMissingDepsMessage,
  loadDependencies,
} = require("../scripts/consolidate-users/deps");
const {
  parseAuthProvider,
  parseEmails,
  parseUserIds,
} = require("../scripts/consolidate-users/parse");
const {
  assertNoRemainingForeignKeyReferences,
  consolidateUsers,
  filterSurveyEmailConcerns,
  findUsersByCanonicalEmails,
  getUsersSummary,
} = require("../scripts/consolidate-users/engine");
const {
  renderAccountsTable,
  renderExecutionPlan,
  renderProjectSummaries,
  renderResult,
  renderWarnings,
} = require("../scripts/consolidate-users/format");
const Table = require("cli-table3");
const pc = require("picocolors");

const CLI_PATH = path.resolve(__dirname, "../scripts/consolidate-users.js");
const TEST_DB_URL = `${DATABASE_URL}test`;

function uid() {
  return crypto.randomBytes(5).toString("hex");
}

describe("User Consolidation CLI & Engine", () => {
  let pool: Pool;
  const createdUserIds: number[] = [];
  const createdProjectIds: number[] = [];

  beforeAll(() => {
    pool = createPgPool("test");
  });

  afterAll(async () => {
    // Clean up all test fixtures created across committed tests.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role = replica");
      if (createdProjectIds.length > 0) {
        await client.query(
          `DELETE FROM public.pending_topic_notifications WHERE topic_id IN (
             SELECT t.id FROM public.topics t JOIN public.forums f ON f.id = t.forum_id WHERE f.project_id = ANY($1::int[])
           )`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.topic_notification_unsubscribes WHERE topic_id IN (
             SELECT t.id FROM public.topics t JOIN public.forums f ON f.id = t.forum_id WHERE f.project_id = ANY($1::int[])
           )`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.sketches WHERE sketch_class_id IN (
             SELECT id FROM public.sketch_classes WHERE project_id = ANY($1::int[])
           )`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.sketch_folders WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.sketch_classes WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.survey_responses WHERE survey_id IN (
             SELECT id FROM public.surveys WHERE project_id = ANY($1::int[])
           )`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.surveys WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.posts WHERE topic_id IN (
             SELECT t.id FROM public.topics t JOIN public.forums f ON f.id = t.forum_id WHERE f.project_id = ANY($1::int[])
           )`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.topics WHERE forum_id IN (
             SELECT id FROM public.forums WHERE project_id = ANY($1::int[])
           )`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.forums WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.map_bookmarks WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.file_uploads WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.change_logs WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.overlay_data_tables WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.resolvable_layer_comments WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.table_of_contents_items WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.data_sources WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.project_background_jobs WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.api_keys WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.invite_emails WHERE project_invite_id IN (
             SELECT id FROM public.project_invites WHERE project_id = ANY($1::int[])
           )`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.project_invite_groups WHERE invite_id IN (
             SELECT id FROM public.project_invites WHERE project_id = ANY($1::int[])
           )`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.project_invites WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.project_group_members WHERE group_id IN (
             SELECT id FROM public.project_groups WHERE project_id = ANY($1::int[])
           )`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.project_groups WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.project_participants WHERE project_id = ANY($1::int[])`,
          [createdProjectIds]
        );
        await client.query(
          `DELETE FROM public.projects WHERE id = ANY($1::int[])`,
          [createdProjectIds]
        );
      }
      if (createdUserIds.length > 0) {
        await client.query(
          `DELETE FROM public.map_bookmarks WHERE user_id = ANY($1::int[])`,
          [createdUserIds]
        );
        await client.query(
          `DELETE FROM public.user_profiles WHERE user_id = ANY($1::int[])`,
          [createdUserIds]
        );
        await client.query(
          `DELETE FROM public.email_notification_preferences WHERE user_id = ANY($1::int[])`,
          [createdUserIds]
        );
        await client.query(
          `DELETE FROM public.users WHERE id = ANY($1::int[])`,
          [createdUserIds]
        );
      }
      await client.query("COMMIT");
    } finally {
      client.release();
      await pool.end();
    }
  });

  async function seedUser(
    client: PoolClient,
    opts: {
      sub: string;
      canonicalEmail: string;
      fullname?: string;
      nickname?: string;
      profileEmail?: string;
      affiliations?: string;
      dropProfile?: boolean;
      emailPrefs?: {
        unsubscribeAll?: boolean;
        frequency?: string;
        notifyOnReply?: boolean;
      };
    }
  ): Promise<number> {
    const { rows } = await client.query(
      `INSERT INTO public.users (sub, canonical_email)
       VALUES ($1, $2)
       RETURNING id`,
      [opts.sub, opts.canonicalEmail]
    );
    const userId = rows[0].id;
    createdUserIds.push(userId);

    if (opts.dropProfile) {
      await client.query(`DELETE FROM public.user_profiles WHERE user_id = $1`, [
        userId,
      ]);
    } else if (
      opts.fullname ||
      opts.nickname ||
      opts.profileEmail ||
      opts.affiliations
    ) {
      await client.query(
        `UPDATE public.user_profiles
         SET fullname = COALESCE($2, fullname),
             nickname = COALESCE($3, nickname),
             email = COALESCE($4::email, email),
             affiliations = COALESCE($5, affiliations)
         WHERE user_id = $1`,
        [
          userId,
          opts.fullname || null,
          opts.nickname || null,
          opts.profileEmail || null,
          opts.affiliations || null,
        ]
      );
    }

    if (opts.emailPrefs) {
      await client.query(
        `UPDATE public.email_notification_preferences
         SET unsubscribe_all = COALESCE($2, unsubscribe_all),
             frequency = COALESCE($3::email_summary_frequency, frequency),
             notify_on_reply = COALESCE($4, notify_on_reply)
         WHERE user_id = $1`,
        [
          userId,
          opts.emailPrefs.unsubscribeAll ?? null,
          opts.emailPrefs.frequency ?? null,
          opts.emailPrefs.notifyOnReply ?? null,
        ]
      );
    }

    return userId;
  }

  async function seedProject(
    client: PoolClient,
    creatorId: number,
    nameSuffix: string
  ): Promise<{ projectId: number; slug: string }> {
    const tag = uid();
    const slug = `uc-${nameSuffix}-${tag}`.toLowerCase();
    const { rows } = await client.query(
      `INSERT INTO public.projects (name, slug, support_email, creator_id, access_control, is_listed, draft_table_of_contents_has_changes)
       VALUES ($1, $2, 'support@example.com', $3, 'invite_only', false, false)
       RETURNING id`,
      [`Consolidate Test ${nameSuffix} ${tag}`, slug, creatorId]
    );
    const projectId = rows[0].id;
    createdProjectIds.push(projectId);
    return { projectId, slug };
  }

  // ---------------------------------------------------------------------------
  // 1. Parser & Dependency loader unit tests
  // ---------------------------------------------------------------------------
  describe("parse.js and deps.js", () => {
    test("parseEmails handles relaxed separators, angle brackets, quotes, and deduplication", () => {
      const result = parseEmails([
        'Alice Smith <Alice@Example.com>,  "bob@example.com"\tbob@example.com',
        "carol@example.org; dave@test.co.uk | eve@domain.io\nALICE@example.com",
      ]);
      expect(result.invalid).toEqual([]);
      expect(result.emails).toEqual([
        "alice@example.com",
        "bob@example.com",
        "carol@example.org",
        "dave@test.co.uk",
        "eve@domain.io",
      ]);
    });

    test("parseEmails reports invalid tokens without crashing", () => {
      const result = parseEmails("good@example.com not-an-email @bad.com");
      expect(result.emails).toEqual(["good@example.com"]);
      expect(result.invalid).toEqual(["not-an-email", "@bad.com"]);
    });

    test("parseUserIds handles mixed separators and rejects invalid values", () => {
      const result = parseUserIds(["10, 20\t30;10", "0 -5 abc 42"]);
      expect(result.ids).toEqual([10, 20, 30, 42]);
      expect(result.invalid).toEqual(["0", "-5", "abc"]);
    });

    test("parseAuthProvider extracts friendly provider labels", () => {
      expect(parseAuthProvider("google-oauth2|12345")).toEqual({
        raw: "google-oauth2",
        label: "google",
      });
      expect(parseAuthProvider("auth0|abcdef")).toEqual({
        raw: "auth0",
        label: "email/password",
      });
      expect(parseAuthProvider("github|999")).toEqual({
        raw: "github",
        label: "github",
      });
      expect(parseAuthProvider(null)).toEqual({
        raw: null,
        label: "unknown",
      });
    });

    test("loadDependencies succeeds when all deps are present", () => {
      // Jest 26 uses a CJS VM that cannot require ESM-only @clack/prompts directly,
      // while Node 24 CLI subprocess tests exercise real @clack/prompts loading.
      const customRequire: any = (name: string) =>
        name === "@clack/prompts" ? { select: () => {} } : require(name);
      customRequire.resolve = require.resolve;
      const deps = loadDependencies({ requireFn: customRequire });
      expect(deps.commander).toBeDefined();
      expect(deps["@clack/prompts"]).toBeDefined();
      expect(deps["cli-table3"]).toBeDefined();
      expect(deps.picocolors).toBeDefined();
      expect(deps.pg).toBeDefined();
    });

    test("loadDependencies reports missing packages with clear npm install -g command", () => {
      const fakeRequire: any = (name: string) => {
        if (name === "commander" || name === "cli-table3") {
          const e: any = new Error(`Cannot find module '${name}'`);
          e.code = "MODULE_NOT_FOUND";
          throw e;
        }
        return {};
      };
      fakeRequire.resolve = () => {
        const e: any = new Error("not found");
        e.code = "MODULE_NOT_FOUND";
        throw e;
      };

      expect(() => loadDependencies({ requireFn: fakeRequire })).toThrow(
        /npm install -g commander cli-table3/
      );
      expect(formatMissingDepsMessage(["commander", "@clack/prompts"])).toContain(
        "npm install -g commander @clack/prompts"
      );
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Canonical-email-only search
  // ---------------------------------------------------------------------------
  describe("findUsersByCanonicalEmails", () => {
    test("matches multiple accounts by canonical_email (case-insensitive) and ignores user_profiles.email", async () => {
      const client = await pool.connect();
      try {
        const tag = uid();
        const sharedEmail = `Dual.${tag}@Example.COM`;
        const decoyCanonical = `decoy.${tag}@example.com`;

        const u1 = await seedUser(client, {
          sub: `google-oauth2|${tag}-1`,
          canonicalEmail: sharedEmail,
          fullname: "Alice Google",
        });
        const u2 = await seedUser(client, {
          sub: `auth0|${tag}-2`,
          canonicalEmail: sharedEmail.toLowerCase(),
          fullname: "Alice Password",
        });
        // Decoy user has sharedEmail ONLY in user_profiles.email, NOT canonical_email.
        const decoy = await seedUser(client, {
          sub: `github|${tag}-3`,
          canonicalEmail: decoyCanonical,
          profileEmail: sharedEmail.toLowerCase(),
          fullname: "Decoy User",
        });

        const found = await findUsersByCanonicalEmails(client, [
          `  ${sharedEmail.toLowerCase()}  `,
        ]);
        const foundIds = found.map((u: any) => u.id);
        expect(foundIds).toEqual([u1, u2]);
        expect(foundIds).not.toContain(decoy);
        expect(found[0].authProvider).toBe("google");
        expect(found[1].authProvider).toBe("email/password");
      } finally {
        client.release();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Exhaustive all-22-tables consolidation with deleteUsers = true
  // ---------------------------------------------------------------------------
  describe("Full-spectrum atomic consolidation (deleteUsers = true)", () => {
    test("moves all data across all 22 tables, resolves conflicts, bypasses trigger hazards, preserves bystanders & API keys, and deletes merged users cleanly", async () => {
      const client = await pool.connect();
      const tag = uid();
      const targetEmail = `target.${tag}@example.com`;
      const mergeAEmail = `mergea.${tag}@example.com`;
      const mergeBEmail = `mergeb.${tag}@example.com`;

      let targetId!: number;
      let mergeAId!: number;
      let mergeBId!: number;
      let bystanderApprovedId!: number;
      let bystanderDeniedId!: number;
      let p1!: number;
      let p2!: number;
      let p3!: number;
      let oldSketchUpdatedAt!: Date;
      let surveyResponseUpdatedByAId!: number;
      let surveyResponseOwnedByAId!: number;
      let apiKeyAId!: string;
      let apiKeyBId!: string;
      let inviteAId!: number;
      let group1Id!: number;
      let group2Id!: number;
      let group3Id!: number;
      let topic1Id!: number;
      let topic2Id!: number;
      let topic3Id!: number;
      let topic4Id!: number;
      let tocItemId!: number;
      let surveySingleId!: number;
      let jobsBeforeCount!: number;

      try {
        targetId = await seedUser(client, {
          sub: `google-oauth2|${tag}-target`,
          canonicalEmail: targetEmail,
          fullname: "Primary Target",
          nickname: "primary",
          affiliations: "Primary Org",
          emailPrefs: {
            unsubscribeAll: false,
            frequency: "DAILY",
            notifyOnReply: false,
          },
        });
        mergeAId = await seedUser(client, {
          sub: `auth0|${tag}-mergeA`,
          canonicalEmail: mergeAEmail,
          fullname: "Merged A",
          affiliations: "Old Org A",
          emailPrefs: {
            unsubscribeAll: true,
            frequency: "WEEKLY",
            notifyOnReply: true,
          },
        });
        mergeBId = await seedUser(client, {
          sub: `github|${tag}-mergeB`,
          canonicalEmail: mergeBEmail,
          fullname: "Merged B",
          affiliations: "Old Org B",
        });
        bystanderApprovedId = await seedUser(client, {
          sub: `auth0|${tag}-bystander1`,
          canonicalEmail: `bystander1.${tag}@example.com`,
          fullname: "Bystander Approved",
        });
        bystanderDeniedId = await seedUser(client, {
          sub: `auth0|${tag}-bystander2`,
          canonicalEmail: `bystander2.${tag}@example.com`,
          fullname: "Bystander Denied",
        });

        // Create 3 projects (p2 created by mergeA to test projects.creator_id swap)
        p1 = (await seedProject(client, targetId, "p1")).projectId;
        p2 = (await seedProject(client, mergeAId, "p2")).projectId;
        p3 = (await seedProject(client, targetId, "p3")).projectId;

        // Project 1 participations:
        // - target: approved=false, denied_by=bystanderApprovedId, is_admin=false, share_profile=false, is_banned_from_forums=true
        // - mergeA: approved=true, approved_by=bystanderApprovedId, is_admin=true, share_profile=true, is_banned_from_forums=true, earlier requested_at
        // - bystanderApproved: approved_by = mergeAId (ON DELETE CASCADE landmine!)
        // - bystanderDenied: denied_by = mergeBId (ON DELETE CASCADE landmine!)
        await client.query(
          `INSERT INTO public.project_participants
             (user_id, project_id, is_admin, approved, requested_at, share_profile, is_banned_from_forums, denied_by, approved_or_denied_on)
           VALUES ($1, $2, false, false, '2025-05-01T00:00:00Z', false, true, $3, '2025-05-02T00:00:00Z')`,
          [targetId, p1, bystanderApprovedId]
        );
        await client.query(
          `INSERT INTO public.project_participants
             (user_id, project_id, is_admin, approved, requested_at, share_profile, is_banned_from_forums, approved_by, approved_or_denied_on)
           VALUES ($1, $2, true, true, '2024-01-15T00:00:00Z', true, true, $3, '2024-01-16T00:00:00Z')`,
          [mergeAId, p1, bystanderApprovedId]
        );
        await client.query(
          `INSERT INTO public.project_participants
             (user_id, project_id, is_admin, approved, share_profile, approved_by, approved_or_denied_on)
           VALUES ($1, $2, false, true, true, $3, '2024-03-01T00:00:00Z')`,
          [bystanderApprovedId, p1, mergeAId]
        );
        await client.query(
          `INSERT INTO public.project_participants
             (user_id, project_id, is_admin, approved, share_profile, denied_by, approved_or_denied_on)
           VALUES ($1, $2, false, false, false, $3, '2024-03-02T00:00:00Z')`,
          [bystanderDeniedId, p1, mergeBId]
        );

        // Project 2 participations:
        // - target is NOT in p2 yet; mergeA and mergeB are in p2 with share_profile=false
        await client.query(
          `INSERT INTO public.project_participants
             (user_id, project_id, is_admin, approved, share_profile, is_banned_from_forums, approved_by)
           VALUES ($1, $2, false, true, false, true, $3)`,
          [mergeAId, p2, mergeBId]
        );
        await client.query(
          `INSERT INTO public.project_participants
             (user_id, project_id, is_admin, approved, share_profile, is_banned_from_forums)
           VALUES ($1, $2, true, false, false, false)`,
          [mergeBId, p2]
        );

        // Project 3 participations: target=false, mergeA=false -> share_profile stays false in p3!
        await client.query(
          `INSERT INTO public.project_participants
             (user_id, project_id, is_admin, approved, share_profile, is_banned_from_forums)
           VALUES ($1, $2, false, true, false, true)`,
          [targetId, p3]
        );
        await client.query(
          `INSERT INTO public.project_participants
             (user_id, project_id, is_admin, approved, share_profile, is_banned_from_forums)
           VALUES ($1, $2, false, true, false, false)`,
          [mergeAId, p3]
        );

        // Groups & group memberships (overlapping + disjoint)
        group1Id = (
          await client.query(
            `INSERT INTO public.project_groups (project_id, name) VALUES ($1, 'Planners') RETURNING id`,
            [p1]
          )
        ).rows[0].id;
        group2Id = (
          await client.query(
            `INSERT INTO public.project_groups (project_id, name) VALUES ($1, 'Scientists') RETURNING id`,
            [p1]
          )
        ).rows[0].id;
        group3Id = (
          await client.query(
            `INSERT INTO public.project_groups (project_id, name) VALUES ($1, 'Reviewers') RETURNING id`,
            [p2]
          )
        ).rows[0].id;
        await client.query(
          `INSERT INTO public.project_group_members (group_id, user_id) VALUES ($1, $2), ($1, $3), ($4, $3), ($5, $6)`,
          [group1Id, targetId, mergeAId, group2Id, group3Id, mergeBId]
        );

        // Forum, topics, posts, pending_topic_notifications, topic_notification_unsubscribes
        const forumId = (
          await client.query(
            `INSERT INTO public.forums (project_id, name) VALUES ($1, 'General') RETURNING id`,
            [p1]
          )
        ).rows[0].id;
        topic1Id = (
          await client.query(
            `INSERT INTO public.topics (title, forum_id, author_id) VALUES ('Topic by A', $1, $2) RETURNING id`,
            [forumId, mergeAId]
          )
        ).rows[0].id;
        topic2Id = (
          await client.query(
            `INSERT INTO public.topics (title, forum_id, author_id) VALUES ('Topic by B', $1, $2) RETURNING id`,
            [forumId, mergeBId]
          )
        ).rows[0].id;
        topic3Id = (
          await client.query(
            `INSERT INTO public.topics (title, forum_id, author_id) VALUES ('Topic by Target', $1, $2) RETURNING id`,
            [forumId, targetId]
          )
        ).rows[0].id;
        topic4Id = (
          await client.query(
            `INSERT INTO public.topics (title, forum_id, author_id) VALUES ('Topic unsub by Target', $1, $2) RETURNING id`,
            [forumId, bystanderApprovedId]
          )
        ).rows[0].id;

        const postAId = (
          await client.query(
            `INSERT INTO public.posts (topic_id, author_id, html)
             VALUES ($1, $2, '<p>Hello from A</p>') RETURNING id`,
            [topic1Id, mergeAId]
          )
        ).rows[0].id;
        await client.query(
          `INSERT INTO public.posts (topic_id, author_id, html)
           VALUES ($1, $2, '<p>Reply from B</p>')`,
          [topic1Id, mergeBId]
        );

        // topic_notification_unsubscribes:
        // - target unsubscribed from topic4
        // - mergeA unsubscribed from topic1 (must NOT be copied onto target, and deleted with mergeA)
        await client.query(
          `INSERT INTO public.topic_notification_unsubscribes (topic_id, user_id) VALUES ($1, $2), ($3, $4)`,
          [topic4Id, targetId, topic1Id, mergeAId]
        );

        // pending_topic_notifications:
        // - topic1: target already has one, mergeA also has one (duplicate -> drop mergeA's on delete)
        // - topic2: mergeA AND mergeB both have one, target does not (dedupe -> move 1 to target, drop other)
        // - topic3: only mergeA has one -> move to target
        // - topic4: target unsubscribed, mergeA has one -> do NOT move to target, delete on deleteUsers
        await client.query(
          `INSERT INTO public.pending_topic_notifications (topic_id, user_id)
           VALUES ($1, $5), ($1, $6), ($2, $6), ($2, $7), ($3, $6), ($4, $6)
           ON CONFLICT (topic_id, user_id) DO NOTHING`,
          [topic1Id, topic2Id, topic3Id, topic4Id, targetId, mergeAId, mergeBId]
        );

        // Sketches & sketch_folders (seed an old updated_at to verify set_timestamp is bypassed)
        const sketchClassId = (
          await client.query(
            `INSERT INTO public.sketch_classes (project_id, name, geometry_type, mapbox_gl_style)
             VALUES ($1, 'MPA', 'POLYGON', '[]'::jsonb) RETURNING id`,
            [p1]
          )
        ).rows[0].id;
        const folderId = (
          await client.query(
            `INSERT INTO public.sketch_folders (name, user_id, project_id)
             VALUES ('Folder A', $1, $2) RETURNING id`,
            [mergeAId, p1]
          )
        ).rows[0].id;

        oldSketchUpdatedAt = new Date("2022-06-15T12:00:00.000Z");
        await client.query(
          `BEGIN;
           SET LOCAL session_replication_role = replica;
           INSERT INTO public.sketches (name, sketch_class_id, user_id, folder_id, updated_at)
           VALUES ('Personal Sketch A', ${sketchClassId}, ${mergeAId}, ${folderId}, '${oldSketchUpdatedAt.toISOString()}');
           INSERT INTO public.sketches (name, sketch_class_id, user_id, post_id, shared_in_forum)
           VALUES ('Forum Sketch B', ${sketchClassId}, ${mergeBId}, ${postAId}, true);
           COMMIT;`
        );

        // Surveys & survey_responses (including limit_response_access_to_listed_users & duplicate responses)
        surveySingleId = (
          await client.query(
            `INSERT INTO public.surveys (project_id, name, limit_to_single_response, limit_response_access_to_listed_users)
             VALUES ($1, 'Restricted Survey', true, ARRAY[$2])
             RETURNING id`,
            [p1, mergeAEmail]
          )
        ).rows[0].id;

        await client.query(
          `INSERT INTO public.survey_responses (survey_id, user_id, data)
           VALUES ($1, $2, '{"q1": "target"}'::jsonb)`,
          [surveySingleId, targetId]
        );
        surveyResponseOwnedByAId = (
          await client.query(
            `INSERT INTO public.survey_responses (survey_id, user_id, data, last_updated_by_id)
             VALUES ($1, $2, '{"q1": "mergeA"}'::jsonb, $3) RETURNING id`,
            [surveySingleId, mergeAId, mergeBId]
          )
        ).rows[0].id;
        surveyResponseUpdatedByAId = (
          await client.query(
            `INSERT INTO public.survey_responses (survey_id, user_id, data, last_updated_by_id)
             VALUES ($1, $2, '{"q1": "bystander"}'::jsonb, $3) RETURNING id`,
            [surveySingleId, bystanderApprovedId, mergeAId]
          )
        ).rows[0].id;

        // Survey-linked sketch
        await client.query(
          `INSERT INTO public.sketches (name, sketch_class_id, user_id, response_id, user_geom)
           VALUES ('Survey Sketch A', $1, $2, $3, ST_GeomFromText('POLYGON((0 0, 1 0, 1 1, 0 1, 0 0))', 4326))`,
          [sketchClassId, mergeAId, surveyResponseOwnedByAId]
        );

        // Map bookmarks (forum, layer_link, map_view, AND project_id IS NULL)
        const bmStyle = JSON.stringify({ version: 8, sources: {}, layers: [] });
        const bmCam = JSON.stringify({ center: [0, 0], zoom: 4 });
        await client.query(
          `INSERT INTO public.map_bookmarks (user_id, project_id, kind, post_id, style, selected_basemap, camera_options, map_dimensions)
           VALUES
             ($1, $3, 'forum', $4, $5::jsonb, 1, $6::jsonb, ARRAY[800, 600]),
             ($1, $3, 'layer_link', NULL, $5::jsonb, 1, $6::jsonb, ARRAY[800, 600]),
             ($2, $3, 'map_view', NULL, $5::jsonb, 1, $6::jsonb, ARRAY[800, 600]),
             ($2, NULL, 'map_view', NULL, $5::jsonb, 1, $6::jsonb, ARRAY[800, 600])`,
          [mergeAId, mergeBId, p1, postAId, bmStyle, bmCam]
        );

        // File uploads
        await client.query(
          `INSERT INTO public.file_uploads (filename, file_size_bytes, content_type, user_id, usage, project_id, post_id)
           VALUES ('doc.pdf', 1024, 'application/pdf', $1, 'forum_attachment', $2, $3)`,
          [mergeAId, p1, postAId]
        );

        // Data sources (created_by + uploaded_by), TOC item, overlay_data_tables, resolvable_layer_comments
        await client.query(
          `INSERT INTO public.data_sources (project_id, type, created_by, uploaded_by)
           VALUES ($1, 'vector', $2, $3)`,
          [p1, mergeAId, mergeBId]
        );
        tocItemId = (
          await client.query(
            `INSERT INTO public.table_of_contents_items (path, stable_id, project_id, title, sort_index, is_draft)
             VALUES ($1::ltree, $2, $3, 'Draft Layer', 0, true) RETURNING id`,
            [`l_${tag}`, `stable_${tag}`, p1]
          )
        ).rows[0].id;
        await client.query(
          `INSERT INTO public.overlay_data_tables
             (table_of_contents_item_id, project_id, name, join_column, overlay_join_column, row_count, created_by, parquet_remote, column_stats_remote, parquet_url)
           VALUES ($1, $2, 'Species', 'id', 'id', 10, $3, 'r1', 'r2', 'https://example.com/a.parquet')`,
          [tocItemId, p1, mergeAId]
        );
        await client.query(
          `INSERT INTO public.project_background_jobs (project_id, title, user_id)
           VALUES ($1, 'Upload Job A', $2)`,
          [p1, mergeAId]
        );
        await client.query(
          `INSERT INTO public.resolvable_layer_comments
             (project_id, table_of_contents_item_id, comment, author_id, resolved_by_id, resolved_at)
           VALUES ($1, $2, '{"text": "looks good"}'::jsonb, $3, $4, now())`,
          [p1, tocItemId, mergeAId, mergeBId]
        );

        // Reset draft_table_of_contents_has_changes = false so we can assert triggers do NOT dirty it
        await client.query(
          `UPDATE public.projects SET draft_table_of_contents_has_changes = false WHERE id = $1`,
          [p1]
        );

        // Change logs with TWO collision types:
        // 1) target + mergeA both open on (p1, 'toc', tocItemId, 'layer:title')
        // 2) mergeA + mergeB both open on (p1, 'toc', tocItemId, 'layer:metadata') where target has NONE!
        // 3) closed changelog by mergeB
        await client.query(
          `INSERT INTO public.change_logs (project_id, editor_id, entity_type, entity_id, field_group, status, last_at)
           VALUES
             ($1, $2, 'toc', $5, 'layer:title', 'open', '2025-01-01T00:00:00Z'),
             ($1, $3, 'toc', $5, 'layer:title', 'open', '2025-02-01T00:00:00Z'),
             ($1, $3, 'toc', $5, 'layer:metadata', 'open', '2025-01-10T00:00:00Z'),
             ($1, $4, 'toc', $5, 'layer:metadata', 'open', '2025-02-10T00:00:00Z'),
             ($1, $4, 'toc', $5, 'layer:attribution', 'closed', '2025-02-11T00:00:00Z')`,
          [p1, targetId, mergeAId, mergeBId, tocItemId]
        );

        // API keys created by mergeA (active) and mergeB (revoked) — bypass require_admin_on_api_key via replica
        await client.query("BEGIN");
        await client.query("SET LOCAL session_replication_role = replica");
        apiKeyAId = (
          await client.query(
            `INSERT INTO public.api_keys (label, project_id, created_by, is_revoked)
             VALUES ('Active Key A', $1, $2, false) RETURNING id`,
            [p1, mergeAId]
          )
        ).rows[0].id;
        apiKeyBId = (
          await client.query(
            `INSERT INTO public.api_keys (label, project_id, created_by, is_revoked)
             VALUES ('Revoked Key B', $1, $2, true) RETURNING id`,
            [p2, mergeBId]
          )
        ).rows[0].id;
        await client.query("COMMIT");

        // Project invite + transitive children (invite_emails, project_invite_groups)
        inviteAId = (
          await client.query(
            `INSERT INTO public.project_invites (project_id, email, user_id)
             VALUES ($1, $2::email, $3) RETURNING id`,
            [p1, mergeAEmail, mergeAId]
          )
        ).rows[0].id;
        await client.query(
          `INSERT INTO public.invite_emails (to_address, project_invite_id)
           VALUES ($1::email, $2)`,
          [mergeAEmail, inviteAId]
        );
        await client.query(
          `INSERT INTO public.project_invite_groups (invite_id, group_id)
           VALUES ($1, $2)`,
          [inviteAId, group1Id]
        );

        // Verify summary before consolidation
        const summary = await getUsersSummary(client, [
          targetId,
          mergeAId,
          mergeBId,
        ]);
        expect(summary.users).toHaveLength(3);
        expect(summary.projects).toHaveLength(3);
        expect(summary.unscopedMapBookmarksByUser[mergeBId]).toBe(1);
        expect(summary.openChangelogCollisions).toHaveLength(2);
        expect(summary.duplicateSurveyResponses).toHaveLength(1);
        expect(summary.duplicateSurveyResponses[0].limitToSingleResponse).toBe(
          true
        );

        const concerns = filterSurveyEmailConcerns(summary, {
          targetUserId: targetId,
          mergeUserIds: [mergeAId, mergeBId],
        });
        expect(concerns).toHaveLength(1);
        expect(concerns[0].surveyId).toBe(surveySingleId);

        const p1Summary = summary.projects.find((p: any) => p.id === p1);
        expect(p1Summary.byUser[mergeAId].sketchesTotal).toBe(2);
        expect(p1Summary.byUser[mergeAId].sketchesPersonal).toBe(1);
        expect(p1Summary.byUser[mergeAId].sketchesSurveyLinked).toBe(1);
        expect(p1Summary.byUser[mergeBId].sketchesForumShared).toBe(1);
        expect(p1Summary.byUser[mergeAId].apiKeys).toBe(1);
        expect(p1Summary.byUser[mergeAId].apiKeysActive).toBe(1);
        expect(p1Summary.byUser[mergeAId].participantsApprovedBy).toBe(1);
        expect(p1Summary.byUser[mergeBId].participantsDeniedBy).toBe(1);

        // Verify formatter outputs cleanly for multi-project case & warnings
        const renderedAccounts = renderAccountsTable(summary, { Table, pc });
        expect(renderedAccounts).toContain(targetEmail);
        const renderedProjects = renderProjectSummaries(summary, { Table, pc });
        expect(renderedProjects).toContain("Cross-Project Overview");
        const renderedWarnings = renderWarnings(summary, {
          pc,
          targetUserId: targetId,
          mergeUserIds: [mergeAId, mergeBId],
        });
        expect(renderedWarnings).toContain(
          "surveys.limit_response_access_to_listed_users"
        );
        expect(renderedWarnings).toContain("API key(s)");

        // Snapshot graphile_worker jobs count before deletion
        jobsBeforeCount = (
          await client.query(
            `SELECT count(*)::int AS cnt FROM graphile_worker.jobs WHERE task_identifier = 'sendEmailVerification'`
          )
        ).rows[0].cnt;

        // Execute atomic consolidation with deleteUsers = true
        const result = await consolidateUsers(pool, {
          targetUserId: targetId,
          mergeUserIds: [mergeAId, mergeBId],
          deleteUsers: true,
        });

        expect(result.dryRun).toBe(false);
        expect(result.counts.usersDeleted).toBe(2);
        expect(result.verifiedFkConstraintCount).toBeGreaterThanOrEqual(26);
        expect(result.counts.changeLogsClosedForConflict).toBe(2);
        expect(result.counts.apiKeys).toBe(2);

        // Assert session_replication_role returned to origin after transaction
        const { rows: roleRows } = await client.query(
          `SHOW session_replication_role`
        );
        expect(roleRows[0].session_replication_role).toBe("origin");

        // Assert merged users are deleted and target remains
        const { rows: remainingUsers } = await client.query(
          `SELECT id FROM public.users WHERE id = ANY($1::int[]) ORDER BY id`,
          [[targetId, mergeAId, mergeBId]]
        );
        expect(remainingUsers.map((r) => r.id)).toEqual([targetId]);

        // Assert NO broken sendEmailVerification job was enqueued on user deletion
        const jobsAfterCount = (
          await client.query(
            `SELECT count(*)::int AS cnt FROM graphile_worker.jobs WHERE task_identifier = 'sendEmailVerification'`
          )
        ).rows[0].cnt;
        expect(jobsAfterCount).toBe(jobsBeforeCount);

        // Assert target profile and email_notification_preferences were NOT touched
        const { rows: profRows } = await client.query(
          `SELECT fullname, nickname, affiliations FROM public.user_profiles WHERE user_id = $1`,
          [targetId]
        );
        expect(profRows[0]).toEqual({
          fullname: "Primary Target",
          nickname: "primary",
          affiliations: "Primary Org",
        });
        const { rows: prefRows } = await client.query(
          `SELECT unsubscribe_all, frequency::text, notify_on_reply FROM public.email_notification_preferences WHERE user_id = $1`,
          [targetId]
        );
        expect(prefRows[0]).toEqual({
          unsubscribe_all: false,
          frequency: "DAILY",
          notify_on_reply: false,
        });

        // Assert project_participants max escalation, share_profile OR per project,
        // is_banned_from_forums = false, earliest requested_at, cleared denied_by
        const { rows: targetPartRows } = await client.query(
          `SELECT project_id, is_admin, approved, share_profile, is_banned_from_forums,
                  approved_by, denied_by, requested_at
           FROM public.project_participants
           WHERE user_id = $1
           ORDER BY project_id`,
          [targetId]
        );
        const byProj = new Map(targetPartRows.map((r) => [r.project_id, r]));
        expect(byProj.get(p1)).toMatchObject({
          is_admin: true,
          approved: true,
          share_profile: true,
          is_banned_from_forums: false,
          approved_by: bystanderApprovedId,
          denied_by: null,
        });
        expect(byProj.get(p1).requested_at.toISOString()).toBe(
          "2024-01-15T00:00:00.000Z"
        );
        expect(byProj.get(p2)).toMatchObject({
          is_admin: true,
          approved: true,
          share_profile: false,
          is_banned_from_forums: false,
          approved_by: targetId, // was mergeBId, swapped to targetId!
          denied_by: null,
        });
        expect(byProj.get(p3)).toMatchObject({
          is_admin: false,
          approved: true,
          share_profile: false,
          is_banned_from_forums: false,
        });

        // Assert bystanders were NOT revoked/deleted and their approved_by/denied_by were swapped to targetId!
        const { rows: bystanderRows } = await client.query(
          `SELECT user_id, approved, approved_by, denied_by
           FROM public.project_participants
           WHERE project_id = $1 AND user_id = ANY($2::int[])
           ORDER BY user_id`,
          [p1, [bystanderApprovedId, bystanderDeniedId]]
        );
        expect(bystanderRows).toHaveLength(2);
        expect(
          bystanderRows.find((r) => r.user_id === bystanderApprovedId)
        ).toMatchObject({
          approved: true,
          approved_by: targetId,
        });
        expect(
          bystanderRows.find((r) => r.user_id === bystanderDeniedId)
        ).toMatchObject({
          approved: false,
          denied_by: targetId,
        });

        // Assert union of groups on target
        const { rows: groupRows } = await client.query(
          `SELECT group_id FROM public.project_group_members WHERE user_id = $1 ORDER BY group_id`,
          [targetId]
        );
        expect(groupRows.map((r) => r.group_id)).toEqual(
          [group1Id, group2Id, group3Id].sort((a, b) => a - b)
        );

        // Assert sketches moved AND old updated_at was NOT clobbered
        const { rows: sketchRows } = await client.query(
          `SELECT name, user_id, updated_at FROM public.sketches WHERE sketch_class_id = $1 ORDER BY name`,
          [sketchClassId]
        );
        expect(sketchRows).toHaveLength(3);
        expect(sketchRows.every((r) => r.user_id === targetId)).toBe(true);
        const personalSketch = sketchRows.find(
          (r) => r.name === "Personal Sketch A"
        );
        expect(personalSketch.updated_at.toISOString()).toBe(
          oldSketchUpdatedAt.toISOString()
        );

        // Assert survey_responses moved AND last_updated_by_id swapped (not wiped to NULL!)
        const { rows: srRows } = await client.query(
          `SELECT id, user_id, last_updated_by_id FROM public.survey_responses WHERE survey_id = $1 ORDER BY id`,
          [surveySingleId]
        );
        expect(
          srRows.find((r) => r.id === surveyResponseOwnedByAId)
        ).toMatchObject({
          user_id: targetId,
          last_updated_by_id: targetId,
        });
        expect(
          srRows.find((r) => r.id === surveyResponseUpdatedByAId)
        ).toMatchObject({
          user_id: bystanderApprovedId,
          last_updated_by_id: targetId,
        });

        // Assert surveys.limit_response_access_to_listed_users was NOT modified (Decision #6)
        const { rows: surveyRows } = await client.query(
          `SELECT limit_response_access_to_listed_users FROM public.surveys WHERE id = $1`,
          [surveySingleId]
        );
        expect(surveyRows[0].limit_response_access_to_listed_users).toEqual([
          mergeAEmail,
        ]);

        // Assert all 4 bookmarks (including unscoped) reassigned to target
        const { rows: bmRows } = await client.query(
          `SELECT count(*)::int AS cnt FROM public.map_bookmarks WHERE user_id = $1`,
          [targetId]
        );
        expect(bmRows[0].cnt).toBe(4);

        // Assert API keys preserved and reassigned (Decision #5)
        const { rows: keyRows } = await client.query(
          `SELECT id, created_by FROM public.api_keys WHERE id = ANY($1::uuid[])`,
          [[apiKeyAId, apiKeyBId]]
        );
        expect(keyRows).toHaveLength(2);
        expect(keyRows.every((r) => r.created_by === targetId)).toBe(true);

        // Assert change_logs all reassigned, with exactly 1 open per colliding tuple
        const { rows: clRows } = await client.query(
          `SELECT field_group::text, status::text, editor_id
           FROM public.change_logs
           WHERE project_id = $1 AND entity_id = $2`,
          [p1, tocItemId]
        );
        expect(clRows).toHaveLength(5);
        expect(clRows.every((r) => r.editor_id === targetId)).toBe(true);
        expect(
          clRows.filter(
            (r) => r.field_group === "layer:title" && r.status === "open"
          )
        ).toHaveLength(1);
        expect(
          clRows.filter(
            (r) => r.field_group === "layer:metadata" && r.status === "open"
          )
        ).toHaveLength(1);

        // Assert draft_table_of_contents_has_changes was NOT dirtied by triggers
        const { rows: projDirtyRows } = await client.query(
          `SELECT draft_table_of_contents_has_changes FROM public.projects WHERE id = $1`,
          [p1]
        );
        expect(projDirtyRows[0].draft_table_of_contents_has_changes).toBe(false);

        // Assert projects.creator_id swapped on p2
        const { rows: p2Rows } = await client.query(
          `SELECT creator_id FROM public.projects WHERE id = $1`,
          [p2]
        );
        expect(p2Rows[0].creator_id).toBe(targetId);

        // Assert project_invites + transitive children preserved
        const { rows: invRows } = await client.query(
          `SELECT user_id, email::text FROM public.project_invites WHERE id = $1`,
          [inviteAId]
        );
        expect(invRows[0]).toEqual({ user_id: targetId, email: mergeAEmail });
        const { rows: invEmailRows } = await client.query(
          `SELECT count(*)::int AS cnt FROM public.invite_emails WHERE project_invite_id = $1`,
          [inviteAId]
        );
        expect(invEmailRows[0].cnt).toBe(1);
        const { rows: invGrpRows } = await client.query(
          `SELECT count(*)::int AS cnt FROM public.project_invite_groups WHERE invite_id = $1`,
          [inviteAId]
        );
        expect(invGrpRows[0].cnt).toBe(1);

        // Assert topic_notification_unsubscribes kept target's ONLY (Decision #4)
        const { rows: unsubRows } = await client.query(
          `SELECT topic_id, user_id FROM public.topic_notification_unsubscribes
           WHERE user_id = ANY($1::int[])`,
          [[targetId, mergeAId, mergeBId]]
        );
        expect(unsubRows).toEqual([{ topic_id: topic4Id, user_id: targetId }]);

        // Assert pending_topic_notifications deduplicated and respected target's unsubscribe on topic4
        const { rows: notifRows } = await client.query(
          `SELECT topic_id FROM public.pending_topic_notifications
           WHERE user_id = $1 ORDER BY topic_id`,
          [targetId]
        );
        expect(notifRows.map((r) => r.topic_id)).toEqual(
          [topic1Id, topic2Id, topic3Id].sort((a, b) => a - b)
        );
      } finally {
        client.release();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 4. Keep-users mode (Decision #1 & #4)
  // ---------------------------------------------------------------------------
  describe("Keep-users mode (deleteUsers = false)", () => {
    test("moves data and escalates target while keeping consolidated users, their project_participants, groups, profiles, and unsubscribes intact", async () => {
      const client = await pool.connect();
      const tag = uid();
      try {
        const targetId = await seedUser(client, {
          sub: `google-oauth2|${tag}-t`,
          canonicalEmail: `keep.${tag}@example.com`,
          fullname: "Keep Target",
        });
        const mergeId = await seedUser(client, {
          sub: `auth0|${tag}-m`,
          canonicalEmail: `keep.${tag}@example.com`,
          fullname: "Keep Merged",
        });
        const { projectId } = await seedProject(client, targetId, "keep");
        const groupId = (
          await client.query(
            `INSERT INTO public.project_groups (project_id, name) VALUES ($1, 'Editors') RETURNING id`,
            [projectId]
          )
        ).rows[0].id;
        await client.query(
          `INSERT INTO public.project_participants (user_id, project_id, is_admin, approved, share_profile)
           VALUES ($1, $3, false, true, false), ($2, $3, true, true, true)`,
          [targetId, mergeId, projectId]
        );
        await client.query(
          `INSERT INTO public.project_group_members (group_id, user_id) VALUES ($1, $2)`,
          [groupId, mergeId]
        );

        const forumId = (
          await client.query(
            `INSERT INTO public.forums (project_id, name) VALUES ($1, 'Forum') RETURNING id`,
            [projectId]
          )
        ).rows[0].id;
        const topicId = (
          await client.query(
            `INSERT INTO public.topics (title, forum_id, author_id) VALUES ('T1', $1, $2) RETURNING id`,
            [forumId, mergeId]
          )
        ).rows[0].id;
        await client.query(
          `INSERT INTO public.topic_notification_unsubscribes (topic_id, user_id) VALUES ($1, $2)`,
          [topicId, mergeId]
        );

        const result = await consolidateUsers(pool, {
          targetUserId: targetId,
          mergeUserIds: [mergeId],
          deleteUsers: false,
        });
        expect(result.counts.usersDeleted).toBe(0);
        expect(result.counts.projectParticipantsDeleted).toBe(0);
        expect(result.counts.topics).toBe(1);

        // Target escalated to admin + share_profile + group member
        const { rows: targetPart } = await client.query(
          `SELECT is_admin, share_profile FROM public.project_participants WHERE user_id = $1 AND project_id = $2`,
          [targetId, projectId]
        );
        expect(targetPart[0]).toEqual({ is_admin: true, share_profile: true });

        // Kept user STILL exists and STILL has participation, group membership, profile, and unsubscribes!
        const { rows: keptUser } = await client.query(
          `SELECT id FROM public.users WHERE id = $1`,
          [mergeId]
        );
        expect(keptUser).toHaveLength(1);
        const { rows: keptPart } = await client.query(
          `SELECT user_id FROM public.project_participants WHERE user_id = $1 AND project_id = $2`,
          [mergeId, projectId]
        );
        expect(keptPart).toHaveLength(1);
        const { rows: keptGrp } = await client.query(
          `SELECT user_id FROM public.project_group_members WHERE user_id = $1 AND group_id = $2`,
          [mergeId, groupId]
        );
        expect(keptGrp).toHaveLength(1);
        const { rows: keptUnsub } = await client.query(
          `SELECT topic_id FROM public.topic_notification_unsubscribes WHERE user_id = $1`,
          [mergeId]
        );
        expect(keptUnsub).toHaveLength(1);
        // Target still has 0 unsubscribes (Decision #4)
        const { rows: targetUnsub } = await client.query(
          `SELECT topic_id FROM public.topic_notification_unsubscribes WHERE user_id = $1`,
          [targetId]
        );
        expect(targetUnsub).toHaveLength(0);
      } finally {
        client.release();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 5. Missing target user_profiles handling (Decision #7)
  // ---------------------------------------------------------------------------
  describe("Missing target user_profiles row (Decision #7)", () => {
    test("leaves target without profile by default, copies profile when copyProfileFromUserId is explicitly supplied, and refuses to overwrite existing target profile", async () => {
      const client = await pool.connect();
      const tag = uid();
      try {
        // Case A: target has no profile, copyProfileFromUserId not passed -> remains without profile
        const t1 = await seedUser(client, {
          sub: `google-oauth2|${tag}-np1`,
          canonicalEmail: `np1.${tag}@example.com`,
          dropProfile: true,
        });
        const m1 = await seedUser(client, {
          sub: `auth0|${tag}-np2`,
          canonicalEmail: `np1.${tag}@example.com`,
          fullname: "Source Profile 1",
        });

        await consolidateUsers(pool, {
          targetUserId: t1,
          mergeUserIds: [m1],
          deleteUsers: false,
        });
        const { rows: t1Prof } = await client.query(
          `SELECT * FROM public.user_profiles WHERE user_id = $1`,
          [t1]
        );
        expect(t1Prof).toHaveLength(0);

        // Case B: copyProfileFromUserId IS passed -> copies profile cleanly
        const resCopy = await consolidateUsers(pool, {
          targetUserId: t1,
          mergeUserIds: [m1],
          copyProfileFromUserId: m1,
          deleteUsers: true,
        });
        expect(resCopy.counts.userProfilesCopied).toBe(1);
        const { rows: t1ProfAfter } = await client.query(
          `SELECT fullname FROM public.user_profiles WHERE user_id = $1`,
          [t1]
        );
        expect(t1ProfAfter).toEqual([{ fullname: "Source Profile 1" }]);

        // Case C: target ALREADY has a profile -> copyProfileFromUserId throws and refuses to overwrite
        const m2 = await seedUser(client, {
          sub: `github|${tag}-np3`,
          canonicalEmail: `np1.${tag}@example.com`,
          fullname: "Should Not Overwrite",
        });
        await expect(
          consolidateUsers(pool, {
            targetUserId: t1,
            mergeUserIds: [m2],
            copyProfileFromUserId: m2,
            deleteUsers: false,
          })
        ).rejects.toThrow(/already has a user_profiles row/);

        const { rows: t1ProfUnchanged } = await client.query(
          `SELECT fullname FROM public.user_profiles WHERE user_id = $1`,
          [t1]
        );
        expect(t1ProfUnchanged).toEqual([{ fullname: "Source Profile 1" }]);
      } finally {
        client.release();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 6. Dry-run & fail-closed atomic rollback
  // ---------------------------------------------------------------------------
  describe("Dry-run and fail-closed atomicity", () => {
    test("dryRun executes full plan, returns exact counts, and rolls back all writes", async () => {
      const client = await pool.connect();
      const tag = uid();
      try {
        const t = await seedUser(client, {
          sub: `google-oauth2|${tag}-dry1`,
          canonicalEmail: `dry.${tag}@example.com`,
        });
        const m = await seedUser(client, {
          sub: `auth0|${tag}-dry2`,
          canonicalEmail: `dry.${tag}@example.com`,
        });
        const { projectId } = await seedProject(client, t, "dry");
        const scId = (
          await client.query(
            `INSERT INTO public.sketch_classes (project_id, name, geometry_type, mapbox_gl_style) VALUES ($1, 'Zone', 'POLYGON', '[]'::jsonb) RETURNING id`,
            [projectId]
          )
        ).rows[0].id;
        await client.query(
          `INSERT INTO public.sketches (name, sketch_class_id, user_id, user_geom)
           VALUES ('Dry Sketch', $1, $2, ST_GeomFromText('POLYGON((0 0, 1 0, 1 1, 0 1, 0 0))', 4326))`,
          [scId, m]
        );

        const dryRes = await consolidateUsers(pool, {
          targetUserId: t,
          mergeUserIds: [m],
          deleteUsers: true,
          dryRun: true,
        });
        expect(dryRes.dryRun).toBe(true);
        expect(dryRes.counts.sketches).toBe(1);
        expect(dryRes.counts.usersDeleted).toBe(1);

        // Database must be completely untouched!
        const { rows: stillUsers } = await client.query(
          `SELECT id FROM public.users WHERE id = $1`,
          [m]
        );
        expect(stillUsers).toHaveLength(1);
        const { rows: stillSketches } = await client.query(
          `SELECT user_id FROM public.sketches WHERE sketch_class_id = $1`,
          [scId]
        );
        expect(stillSketches[0].user_id).toBe(m);
      } finally {
        client.release();
      }
    });

    test("fails closed and rolls back ALL changes if an unknown future FK table still references a user being deleted", async () => {
      const client = await pool.connect();
      const tag = uid();
      const tempTableName = `zz_future_fk_test_${tag}`;
      try {
        const t = await seedUser(client, {
          sub: `google-oauth2|${tag}-fk1`,
          canonicalEmail: `fk.${tag}@example.com`,
        });
        const m = await seedUser(client, {
          sub: `auth0|${tag}-fk2`,
          canonicalEmail: `fk.${tag}@example.com`,
        });
        const { projectId } = await seedProject(client, t, "fk");
        const scId = (
          await client.query(
            `INSERT INTO public.sketch_classes (project_id, name, geometry_type, mapbox_gl_style) VALUES ($1, 'Zone', 'POLYGON', '[]'::jsonb) RETURNING id`,
            [projectId]
          )
        ).rows[0].id;
        await client.query(
          `INSERT INTO public.sketches (name, sketch_class_id, user_id, user_geom)
           VALUES ('Rollback Sketch', $1, $2, ST_GeomFromText('POLYGON((0 0, 1 0, 1 1, 0 1, 0 0))', 4326))`,
          [scId, m]
        );

        // Simulate a future migration adding a new FK to public.users(id)
        await client.query(
          `CREATE TABLE public.${tempTableName} (
             id serial PRIMARY KEY,
             owner_id integer NOT NULL REFERENCES public.users(id)
           )`
        );
        await client.query(
          `INSERT INTO public.${tempTableName} (owner_id) VALUES ($1)`,
          [m]
        );

        await expect(
          consolidateUsers(pool, {
            targetUserId: t,
            mergeUserIds: [m],
            deleteUsers: true,
          })
        ).rejects.toThrow(new RegExp(tempTableName));

        // Verify FULL atomic rollback: sketch is still owned by m AND user m still exists!
        const { rows: sketchRows } = await client.query(
          `SELECT user_id FROM public.sketches WHERE sketch_class_id = $1`,
          [scId]
        );
        expect(sketchRows[0].user_id).toBe(m);
        const { rows: userRows } = await client.query(
          `SELECT id FROM public.users WHERE id = $1`,
          [m]
        );
        expect(userRows).toHaveLength(1);
      } finally {
        await client.query(`DROP TABLE IF EXISTS public.${tempTableName}`);
        client.release();
      }
    });

    test("validates bad inputs cleanly before mutating", async () => {
      await expect(
        consolidateUsers(pool, { targetUserId: 1, mergeUserIds: [1] })
      ).rejects.toThrow(/cannot also appear/);
      await expect(
        consolidateUsers(pool, { targetUserId: 1, mergeUserIds: [] })
      ).rejects.toThrow(/at least one/);
      await expect(
        consolidateUsers(pool, { targetUserId: 999999991, mergeUserIds: [999999992] })
      ).rejects.toThrow(/not found/);
    });
  });

  // ---------------------------------------------------------------------------
  // 7. Survey email allowlist warning filtering (Decision #6)
  // ---------------------------------------------------------------------------
  describe("Survey response-access email concern filtering", () => {
    test("only flags when a consolidated user's email is listed and primary user's email is not", async () => {
      const client = await pool.connect();
      const tag = uid();
      try {
        const emailA = `same.${tag}@example.com`;
        const emailB = `other.${tag}@example.com`;
        const u1 = await seedUser(client, {
          sub: `google-oauth2|${tag}-s1`,
          canonicalEmail: emailA,
        });
        const u2 = await seedUser(client, {
          sub: `auth0|${tag}-s2`,
          canonicalEmail: emailA,
        });
        const u3 = await seedUser(client, {
          sub: `github|${tag}-s3`,
          canonicalEmail: emailB,
        });
        const { projectId } = await seedProject(client, u1, "surv");
        await client.query(
          `INSERT INTO public.surveys (project_id, name, limit_response_access_to_listed_users)
           VALUES ($1, 'Allowlisted', ARRAY[$2])`,
          [projectId, emailB]
        );

        // Same canonical email (u1 + u2) -> no concern
        const summarySame = await getUsersSummary(client, [u1, u2]);
        expect(
          filterSurveyEmailConcerns(summarySame, {
            targetUserId: u1,
            mergeUserIds: [u2],
          })
        ).toEqual([]);
        expect(
          renderWarnings(summarySame, { pc, targetUserId: u1, mergeUserIds: [u2] })
        ).not.toContain("limit_response_access_to_listed_users");

        // Different emails (u1 primary, u3 merged; survey lists u3's email only) -> flagged!
        const summaryDiff = await getUsersSummary(client, [u1, u3]);
        expect(
          filterSurveyEmailConcerns(summaryDiff, {
            targetUserId: u1,
            mergeUserIds: [u3],
          })
        ).toHaveLength(1);

        // Reversed (u3 primary already listed, u1 merged) -> no concern!
        expect(
          filterSurveyEmailConcerns(summaryDiff, {
            targetUserId: u3,
            mergeUserIds: [u1],
          })
        ).toEqual([]);
      } finally {
        client.release();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 8. End-to-end CLI subprocess tests (non-interactive flags)
  // ---------------------------------------------------------------------------
  describe("CLI subprocess execution", () => {
    test("--help documents --delete-users / --keep-users and omits --delete-sources", async () => {
      const { stdout } = await execFileAsync(process.execPath, [
        CLI_PATH,
        "--help",
      ]);
      expect(stdout).toContain("--delete-users");
      expect(stdout).toContain("--keep-users");
      expect(stdout).toContain("--emails");
      expect(stdout).not.toContain("--delete-sources");
      expect(stdout).not.toContain("--keep-sources");
    });

    test("runs non-interactive --dry-run and live --keep-users consolidation with --json", async () => {
      const client = await pool.connect();
      const tag = uid();
      try {
        const email = `cli.${tag}@example.com`;
        const u1 = await seedUser(client, {
          sub: `google-oauth2|${tag}-cli1`,
          canonicalEmail: email,
          fullname: "CLI Primary",
        });
        const u2 = await seedUser(client, {
          sub: `auth0|${tag}-cli2`,
          canonicalEmail: email,
          fullname: "CLI Duplicate",
        });
        const { projectId } = await seedProject(client, u1, "cli");
        await client.query(
          `INSERT INTO public.project_participants (user_id, project_id, is_admin, approved, share_profile)
           VALUES ($1, $3, false, true, false), ($2, $3, true, true, true)`,
          [u1, u2, projectId]
        );

        // 1) Dry run with --delete-users --dry-run --yes --json
        const dryOut = await execFileAsync(process.execPath, [
          CLI_PATH,
          "--database-url",
          TEST_DB_URL,
          "--emails",
          `  ${email.toUpperCase()}  `,
          "--target",
          String(u1),
          "--delete-users",
          "--dry-run",
          "--yes",
          "--json",
        ]);
        const dryPayload = JSON.parse(dryOut.stdout);
        expect(dryPayload.ok).toBe(true);
        expect(dryPayload.result.dryRun).toBe(true);
        expect(dryPayload.result.counts.usersDeleted).toBe(1);

        // User u2 still exists after dry run
        const { rows: afterDry } = await client.query(
          `SELECT id FROM public.users WHERE id = $1`,
          [u2]
        );
        expect(afterDry).toHaveLength(1);

        // 2) Live run with --keep-users --yes --json
        const liveOut = await execFileAsync(process.execPath, [
          CLI_PATH,
          "--database-url",
          TEST_DB_URL,
          "--target",
          String(u1),
          "--merge-users",
          String(u2),
          "--keep-users",
          "--yes",
          "--json",
        ]);
        const livePayload = JSON.parse(liveOut.stdout);
        expect(livePayload.ok).toBe(true);
        expect(livePayload.result.dryRun).toBe(false);
        expect(livePayload.result.counts.usersDeleted).toBe(0);

        // u1 is now admin, u2 still exists with participation
        const { rows: partRows } = await client.query(
          `SELECT user_id, is_admin FROM public.project_participants WHERE project_id = $1 ORDER BY user_id`,
          [projectId]
        );
        expect(partRows).toEqual([
          { user_id: u1, is_admin: true },
          { user_id: u2, is_admin: true },
        ]);

        // 3) Conflicting flags rejected
        await expect(
          execFileAsync(process.execPath, [
            CLI_PATH,
            "--delete-users",
            "--keep-users",
          ])
        ).rejects.toThrow();

        // 4) Non-interactive live run WITHOUT --yes is refused (no mutation)
        await expect(
          execFileAsync(process.execPath, [
            CLI_PATH,
            "--database-url",
            TEST_DB_URL,
            "--target",
            String(u1),
            "--merge-users",
            String(u2),
            "--delete-users",
          ])
        ).rejects.toThrow();
        const { rows: stillPresent } = await client.query(
          `SELECT id FROM public.users WHERE id = $1`,
          [u2]
        );
        expect(stillPresent).toHaveLength(1);
      } finally {
        client.release();
      }
    });

    test("handles relaxed 'Name <email>' --emails, --copy-profile-from, and single-project human-readable output via CLI", async () => {
      const client = await pool.connect();
      const tag = uid();
      try {
        const email1 = `relax1.${tag}@example.com`;
        const email2 = `relax2.${tag}@example.com`;
        const t = await seedUser(client, {
          sub: `google-oauth2|${tag}-r1`,
          canonicalEmail: email1,
          dropProfile: true,
        });
        const m = await seedUser(client, {
          sub: `auth0|${tag}-r2`,
          canonicalEmail: email2,
          fullname: "Relaxed Profile",
        });
        const { projectId } = await seedProject(client, t, "relax");
        await client.query(
          `INSERT INTO public.project_participants (user_id, project_id, is_admin, approved, share_profile)
           VALUES ($1, $3, false, false, false), ($2, $3, false, false, false)`,
          [t, m, projectId]
        );
        // Set denied_by on m while t has denied_by = NULL (denied-by-both reconciliation)
        const bystander = await seedUser(client, {
          sub: `auth0|${tag}-rb`,
          canonicalEmail: `rb.${tag}@example.com`,
        });
        await client.query(
          `UPDATE public.project_participants SET denied_by = $1, approved_or_denied_on = '2025-01-01T00:00:00Z'
           WHERE user_id = $2 AND project_id = $3`,
          [bystander, m, projectId]
        );

        const out = await execFileAsync(process.execPath, [
          CLI_PATH,
          "--database-url",
          TEST_DB_URL,
          "--emails",
          `Alice <${email1}>;\t"${email2}"`,
          "--target",
          String(t),
          "--copy-profile-from",
          String(m),
          "--delete-users",
          "--yes",
        ]);
        // Single-project human output should NOT include Cross-Project Overview
        expect(out.stdout).toContain("Matched User Accounts");
        expect(out.stdout).toContain("Consolidation Plan");
        expect(out.stdout).toContain("Consolidation committed atomically");
        expect(out.stdout).not.toContain("Cross-Project Overview");

        // Profile copied onto target and denied_by preserved
        const { rows: prof } = await client.query(
          `SELECT fullname FROM public.user_profiles WHERE user_id = $1`,
          [t]
        );
        expect(prof).toEqual([{ fullname: "Relaxed Profile" }]);
        const { rows: part } = await client.query(
          `SELECT approved, denied_by FROM public.project_participants WHERE user_id = $1 AND project_id = $2`,
          [t, projectId]
        );
        expect(part[0]).toEqual({ approved: false, denied_by: bystander });
      } finally {
        client.release();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 9. Additional edge cases: mutual approval cycle & formatter snapshots
  // ---------------------------------------------------------------------------
  describe("Mutual approval cycles and formatter modes", () => {
    test("safely resolves mutual approved_by cycle between target and merged user when deleting", async () => {
      const client = await pool.connect();
      const tag = uid();
      try {
        const t = await seedUser(client, {
          sub: `google-oauth2|${tag}-cyc1`,
          canonicalEmail: `cyc.${tag}@example.com`,
        });
        const m = await seedUser(client, {
          sub: `auth0|${tag}-cyc2`,
          canonicalEmail: `cyc.${tag}@example.com`,
        });
        const { projectId } = await seedProject(client, t, "cyc");
        await client.query(
          `INSERT INTO public.project_participants (user_id, project_id, is_admin, approved, approved_by)
           VALUES ($1, $3, true, true, $2), ($2, $3, true, true, $1)`,
          [t, m, projectId]
        );

        const res = await consolidateUsers(pool, {
          targetUserId: t,
          mergeUserIds: [m],
          deleteUsers: true,
        });
        expect(res.counts.usersDeleted).toBe(1);
        const { rows } = await client.query(
          `SELECT approved, approved_by FROM public.project_participants WHERE user_id = $1 AND project_id = $2`,
          [t, projectId]
        );
        expect(rows[0]).toEqual({ approved: true, approved_by: t });
      } finally {
        client.release();
      }
    });

    test("formatter renders single-project matrix, missing-profile warning, execution plan, and dry-run result", async () => {
      const client = await pool.connect();
      const tag = uid();
      try {
        const t = await seedUser(client, {
          sub: `google-oauth2|${tag}-fmt1`,
          canonicalEmail: `fmt1.${tag}@example.com`,
          dropProfile: true,
        });
        const m = await seedUser(client, {
          sub: `auth0|${tag}-fmt2`,
          canonicalEmail: `fmt2.${tag}@example.com`,
          fullname: "Fmt Two",
        });
        const { projectId } = await seedProject(client, t, "fmt");
        await client.query(
          `INSERT INTO public.project_participants (user_id, project_id, is_admin, approved, share_profile)
           VALUES ($1, $3, false, true, false), ($2, $3, true, true, true)`,
          [t, m, projectId]
        );

        const summary = await getUsersSummary(client, [t, m]);
        const projectsOut = renderProjectSummaries(summary, {
          Table,
          pc,
          verbose: false,
        });
        expect(projectsOut).not.toContain("Cross-Project Overview");
        expect(projectsOut).toContain("Participant");

        const warningsOut = renderWarnings(summary, {
          pc,
          targetUserId: t,
          mergeUserIds: [m],
        });
        expect(warningsOut).toContain("has NO user_profiles row");

        const planOut = renderExecutionPlan(
          summary,
          {
            targetUserId: t,
            mergeUserIds: [m],
            deleteUsers: false,
            copyProfileFromUserId: m,
            dryRun: true,
          },
          { pc }
        );
        expect(planOut).toContain("DRY RUN");
        expect(planOut).toContain(`Copy user_profiles from #${m}`);

        const dryRes = await consolidateUsers(pool, {
          targetUserId: t,
          mergeUserIds: [m],
          deleteUsers: false,
          copyProfileFromUserId: m,
          dryRun: true,
        });
        const resOut = renderResult(dryRes, { Table, pc });
        expect(resOut).toContain("DRY RUN complete");
        expect(resOut).toContain("User profile copied onto primary");
      } finally {
        client.release();
      }
    });
  });
});
