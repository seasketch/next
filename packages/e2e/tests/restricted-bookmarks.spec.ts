import fs from "fs";
import path from "path";
import { Client } from "pg";
import { expect, test, type Page } from "@playwright/test";
import { databaseURL, personas } from "../src/config";
import { graphql } from "../src/graphql";
import { signIn } from "../src/project";

type SeededBookmarks = {
  slug: string;
  restrictedLayerLinkId: string;
  draftLayerLinkId: string;
  partialMapViewId: string;
  vastLockedMapViewId: string;
  allLockedMapViewId: string;
  forumTopicUrl: string;
  forumBookmarkId: string;
};

async function seedRestrictedBookmarks(): Promise<SeededBookmarks> {
  const client = new Client({ connectionString: databaseURL });
  await client.connect();
  try {
    const proj = await client.query(
      `select id, slug from projects where slug = 'demo-samoa' limit 1`
    );
    const projectId = proj.rows[0].id as number;
    const slug = proj.rows[0].slug as string;

    const admin = await client.query(
      `select id from users where sub = 'e2e|admin' limit 1`
    );
    const adminId = admin.rows[0].id as number;

    await client.query(
      `update user_profiles set fullname = 'Stephen Finnis' where user_id = $1`,
      [adminId]
    );

    const basemap = await client.query(
      `select id, name from basemaps where project_id = $1 order by id limit 1`,
      [projectId]
    );
    const basemapId = basemap.rows[0].id as number;
    const basemapName = basemap.rows[0].name as string;

    const publicLayers = await client.query(
      `select stable_id, title
       from table_of_contents_items
       where project_id = $1 and is_draft = false and is_folder = false
       order by id limit 3`,
      [projectId]
    );
    const [pub1, pub2, pub3] = publicLayers.rows as {
      stable_id: string;
      title: string;
    }[];

    // Create 3 restricted published layers (admins_only) + 1 draft-only layer.
    const srcRes = await client.query(
      `insert into data_sources (project_id, type, url)
       values ($1, 'vector', 'https://example.com/restricted/{z}/{x}/{y}.pbf')
       returning id`,
      [projectId]
    );
    const sourceId = srcRes.rows[0].id as number;

    const createRestrictedPublished = async (stableId: string, title: string) => {
      const existing = await client.query(
        `select id from table_of_contents_items
         where project_id = $1 and stable_id = $2 and is_draft = false`,
        [projectId, stableId]
      );
      if (existing.rows.length > 0) {
        return;
      }
      const dl = await client.query(
        `insert into data_layers (project_id, data_source_id, source_layer, mapbox_gl_styles)
         values ($1, $2, $3, '[]'::jsonb)
         returning id`,
        [projectId, sourceId, stableId]
      );
      const toc = await client.query(
        `insert into table_of_contents_items (
           project_id, is_draft, is_folder, data_layer_id, title, stable_id, path, metadata
         ) values (
           $1, false, false, $2, $3, $4, text2ltree($4),
           '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Confidential ecological survey metadata."}]}]}'::jsonb
         ) returning id`,
        [projectId, dl.rows[0].id, title, stableId]
      );
      await client.query(
        `update access_control_lists
         set type = 'admins_only'
         where table_of_contents_item_id = $1`,
        [toc.rows[0].id]
      );
    };

    const sec1 = "e2e_sec_reef";
    const sec2 = "e2e_sec_fish";
    const sec3 = "e2e_sec_nest";
    await createRestrictedPublished(sec1, "Protected Sponge Reefs");
    await createRestrictedPublished(sec2, "Confidential Fishing Effort");
    await createRestrictedPublished(sec3, "Seabird Nesting Colonies");

    const draftStable = "e2e_draft_only";
    const existingDraft = await client.query(
      `select id from table_of_contents_items
       where project_id = $1 and stable_id = $2 and is_draft = true`,
      [projectId, draftStable]
    );
    if (existingDraft.rows.length === 0) {
      const dl = await client.query(
        `insert into data_layers (project_id, data_source_id, source_layer, mapbox_gl_styles)
         values ($1, $2, $3, '[]'::jsonb)
         returning id`,
        [projectId, sourceId, draftStable]
      );
      await client.query(
        `insert into table_of_contents_items (
           project_id, is_draft, is_folder, data_layer_id, title, stable_id, path
         ) values ($1, true, false, $2, 'Draft Zoning Proposal', $3, text2ltree($3))`,
        [projectId, dl.rows[0].id, draftStable]
      );
    }

    const camera = { center: [-170.7, -14.3], zoom: 9, bearing: 0, pitch: 0 };
    const style = { version: 8, sources: {}, layers: [] };

    const insertBookmark = async (params: {
      kind: "layer_link" | "map_view" | "forum";
      subjectStableId?: string | null;
      subjectIsDraft?: boolean;
      visibleDataLayers: string[];
      layerNames: Record<string, string>;
      imageId: string;
      thumbnail?: string | null;
    }) => {
      const res = await client.query(
        `insert into map_bookmarks (
           project_id, user_id, is_public, style, visible_data_layers,
           selected_basemap, basemap_optional_layer_states, camera_options,
           map_dimensions, visible_sketches, sidebar_state, basemap_name,
           layer_names, sketch_names, image_id, client_generated_thumbnail,
           screenshot_job_status, kind, subject_stable_id, subject_is_draft
         ) values (
           $1, $2, $3, $4::jsonb, $5::text[],
           $6, '{}'::jsonb, $7::jsonb,
           array[1200, 800], '{}'::int[],
           '{"open": false, "width": 0, "isSmall": false}'::jsonb, $8,
           $9::jsonb, '{}'::jsonb, $10, $11,
           'finished', $12::public.map_bookmark_kind, $13, $14
         )
         on conflict (project_id, subject_stable_id, subject_is_draft)
           where kind = 'layer_link'
         do update set image_id = excluded.image_id, layer_names = excluded.layer_names
         returning id`,
        [
          projectId,
          adminId,
          !params.subjectIsDraft,
          JSON.stringify(style),
          params.visibleDataLayers,
          basemapId,
          JSON.stringify(camera),
          basemapName,
          JSON.stringify(params.layerNames),
          params.imageId,
          params.thumbnail ?? null,
          params.kind,
          params.subjectStableId ?? null,
          Boolean(params.subjectIsDraft),
        ]
      );
      return res.rows[0].id as string;
    };

    const restrictedLayerLinkId = await insertBookmark({
      kind: "layer_link",
      subjectStableId: sec1,
      subjectIsDraft: false,
      visibleDataLayers: [sec1],
      layerNames: { [sec1]: "Protected Sponge Reefs" },
      imageId: "secret-layer-link-image",
    });

    const draftLayerLinkId = await insertBookmark({
      kind: "layer_link",
      subjectStableId: draftStable,
      subjectIsDraft: true,
      visibleDataLayers: [draftStable],
      layerNames: { [draftStable]: "Draft Zoning Proposal" },
      imageId: "secret-draft-link-image",
    });

    // Small subset restricted: 1 of 4 layers
    const partialMapViewId = await insertBookmark({
      kind: "map_view",
      visibleDataLayers: [pub1.stable_id, pub2.stable_id, pub3.stable_id, sec1],
      layerNames: {
        [pub1.stable_id]: pub1.title,
        [pub2.stable_id]: pub2.title,
        [pub3.stable_id]: pub3.title,
        [sec1]: "Protected Sponge Reefs",
      },
      imageId: "secret-partial-map-view-image",
      thumbnail: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    });

    // Vast proportion restricted: 3 of 4 layers (75%)
    const vastLockedMapViewId = await insertBookmark({
      kind: "map_view",
      visibleDataLayers: [pub1.stable_id, sec1, sec2, sec3],
      layerNames: {
        [pub1.stable_id]: pub1.title,
        [sec1]: "Protected Sponge Reefs",
        [sec2]: "Confidential Fishing Effort",
        [sec3]: "Seabird Nesting Colonies",
      },
      imageId: "secret-vast-map-view-image",
      thumbnail: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    });

    // All layers restricted: 2 of 2 (100%)
    const allLockedMapViewId = await insertBookmark({
      kind: "map_view",
      visibleDataLayers: [sec1, sec2],
      layerNames: {
        [sec1]: "Protected Sponge Reefs",
        [sec2]: "Confidential Fishing Effort",
      },
      imageId: "secret-all-map-view-image",
      thumbnail: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    });

    // Forum post with a restricted bookmark attached
    const forumBookmarkId = await insertBookmark({
      kind: "forum",
      visibleDataLayers: [sec1, sec2],
      layerNames: {
        [sec1]: "Protected Sponge Reefs",
        [sec2]: "Confidential Fishing Effort",
      },
      imageId: "secret-forum-bookmark-image",
      thumbnail: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    });

    const forumRes = await client.query(
      `select id from forums where project_id = $1 order by id limit 1`,
      [projectId]
    );
    const forumId = forumRes.rows[0].id as number;
    const topicRes = await client.query(
      `insert into topics (forum_id, author_id, title)
       values ($1, $2, 'Sensitive reef sightings')
       returning id`,
      [forumId, adminId]
    );
    const topicId = topicRes.rows[0].id as number;
    const postBody = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Attached a map bookmark referencing restricted ecological layers for team review.",
            },
          ],
        },
        {
          type: "attachments",
          content: [
            {
              type: "attachment",
              attrs: { type: "MapBookmark", id: forumBookmarkId },
            },
          ],
        },
      ],
    };
    const postRes = await client.query(
      `insert into posts (topic_id, author_id, message_contents, html)
       values ($1, $2, $3::jsonb, '<p>Attached a map bookmark referencing restricted ecological layers for team review.</p>')
       returning id`,
      [topicId, adminId, JSON.stringify(postBody)]
    );
    await client.query(
      `update map_bookmarks set post_id = $1 where id = $2`,
      [postRes.rows[0].id, forumBookmarkId]
    );

    return {
      slug,
      restrictedLayerLinkId,
      draftLayerLinkId,
      partialMapViewId,
      vastLockedMapViewId,
      allLockedMapViewId,
      forumTopicUrl: `/${slug}/app/forums/${forumId}/${topicId}`,
      forumBookmarkId,
    };
  } finally {
    await client.end();
  }
}

async function capture(page: Page, filename: string) {
  const dir = process.env.CAPTURE_BOOKMARK_SCREENSHOTS;
  if (!dir) {
    return;
  }
  fs.mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(dir, filename) });
}

test.describe("restricted bookmarks UI and server redaction @enduser @map", () => {
  test("verifies all unauthorized and unauthenticated bookmark states", async ({
    browser,
    request,
  }) => {
    test.setTimeout(180_000);
    const seeded = await seedRestrictedBookmarks();

    // Verify server-side GraphQL redaction directly for signed-in non-admin member.
    const memberToken = await signIn(
      await browser.newPage(),
      request,
      personas.member
    );
    const memberRestrictedLink = await graphql<{
      bookmarkById: {
        imageId: string | null;
        clientGeneratedThumbnail: string | null;
        imageRestricted: boolean;
        restrictedLayerIds: string[];
        layerNames: Record<string, string>;
      };
      layerLinkAccess: string;
    }>(
      request,
      memberToken.accessToken,
      `query($id: UUID!) {
        bookmarkById(id: $id) {
          imageId
          clientGeneratedThumbnail
          imageRestricted
          restrictedLayerIds
          layerNames
        }
        layerLinkAccess(id: $id)
      }`,
      { id: seeded.restrictedLayerLinkId }
    );
    expect(memberRestrictedLink.bookmarkById.imageId).toBeNull();
    expect(memberRestrictedLink.bookmarkById.clientGeneratedThumbnail).toBeNull();
    expect(memberRestrictedLink.bookmarkById.imageRestricted).toBe(true);
    expect(memberRestrictedLink.bookmarkById.restrictedLayerIds).toEqual([
      "e2e_sec_reef",
    ]);
    expect(memberRestrictedLink.bookmarkById.layerNames).toEqual({
      e2e_sec_reef: "Protected Sponge Reefs",
    });
    expect(memberRestrictedLink.layerLinkAccess).toBe("restricted");

    // 1. Unauthenticated (signed out) context
    const anonContext = await browser.newContext({
      viewport: { width: 1280, height: 820 },
    });
    const anonPage = await anonContext.newPage();

    // 1a. Published restricted layer link (signed out)
    await anonPage.goto(`/${seeded.slug}/layers/${seeded.restrictedLayerLinkId}`);
    const dialog1 = anonPage.getByRole("dialog");
    await expect(dialog1.getByText("Restricted layer")).toBeVisible({ timeout: 30_000 });
    await expect(
      dialog1.getByRole("heading", { name: "Protected Sponge Reefs" })
    ).toBeVisible();
    await expect(dialog1.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect(
      dialog1.getByRole("link", { name: /Contact admin@example\.test/i })
    ).toBeVisible();
    await expect(dialog1.locator("img")).toHaveCount(0);
    await expect(dialog1.getByText("Metadata")).toHaveCount(0);
    await expect(
      dialog1.getByRole("button", { name: /Display on the map/i })
    ).toHaveCount(0);
    await capture(anonPage, "bookmark_01_layer_link_restricted_signed_out.png");

    // 1b. Draft admin-only layer link opened via /layers/:id (signed out)
    await anonPage.goto(`/${seeded.slug}/layers/${seeded.draftLayerLinkId}`);
    const dialog2 = anonPage.getByRole("dialog");
    await expect(dialog2.getByText("Admins only")).toBeVisible({ timeout: 30_000 });
    await expect(dialog2.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect(
      dialog2.getByRole("link", { name: /Contact admin@example\.test/i })
    ).toBeVisible();
    await expect(dialog2.getByText("Rendering map image…")).toHaveCount(0);
    await expect(dialog2.locator("img")).toHaveCount(0);
    await capture(anonPage, "bookmark_02_layer_link_draft_admins_only_signed_out.png");

    // 1c. Draft admin-only layer link via /admin/data?layerLink=:id (signed out)
    await anonPage.goto(
      `/${seeded.slug}/admin/data?layerLink=${seeded.draftLayerLinkId}`
    );
    await expect(
      anonPage.getByRole("heading", { name: "Admins Only" })
    ).toBeVisible({ timeout: 30_000 });
    await capture(anonPage, "bookmark_03_admin_layer_link_gate_signed_out.png");

    // 1d. Map view bookmark — small subset restricted (1 of 4), signed out
    await anonPage.goto(`/${seeded.slug}/bookmarks/${seeded.partialMapViewId}`);
    const dialog3 = anonPage.getByRole("dialog");
    await expect(dialog3.getByText("Preview image hidden")).toBeVisible({ timeout: 30_000 });
    await expect(
      dialog3.getByRole("button", { name: /Display on the map/i })
    ).toBeVisible();
    await expect(dialog3.getByText("Protected Sponge Reefs")).toBeVisible();
    await expect(dialog3.getByText("Restricted")).toBeVisible();
    await expect(dialog3.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect(dialog3.locator("img")).toHaveCount(0);
    await capture(anonPage, "bookmark_04_map_view_partial_restricted_signed_out.png");

    // 1e. Map view bookmark — vast proportion restricted (3 of 4), signed out
    await anonPage.goto(`/${seeded.slug}/bookmarks/${seeded.vastLockedMapViewId}`);
    const dialog4 = anonPage.getByRole("dialog");
    await expect(dialog4.getByText("Restricted map bookmark")).toBeVisible({
      timeout: 30_000,
    });
    await expect(dialog4.getByText("Protected Sponge Reefs")).toBeVisible();
    await expect(dialog4.getByText("Confidential Fishing Effort")).toBeVisible();
    await expect(dialog4.getByText("Seabird Nesting Colonies")).toBeVisible();
    await expect(dialog4.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect(
      dialog4.getByRole("button", { name: "Display on the map" })
    ).toHaveCount(0);
    await expect(dialog4.locator("img")).toHaveCount(0);
    await capture(anonPage, "bookmark_05_map_view_vast_locked_signed_out.png");

    await anonContext.close();

    // 2. Signed-in non-admin member context (without access to restricted layers)
    const memberContext = await browser.newContext({
      viewport: { width: 1280, height: 820 },
    });
    const memberPage = await memberContext.newPage();
    await signIn(memberPage, request, personas.member);

    // 2a. Published restricted layer link (signed in without access)
    await memberPage.goto(
      `/${seeded.slug}/layers/${seeded.restrictedLayerLinkId}`
    );
    const mDialog1 = memberPage.getByRole("dialog");
    await expect(mDialog1.getByText("Restricted layer")).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      mDialog1.getByRole("heading", { name: "Protected Sponge Reefs" })
    ).toBeVisible();
    await expect(
      mDialog1.getByRole("button", { name: "Sign in" })
    ).toHaveCount(0);
    await expect(
      mDialog1.getByRole("link", { name: /Contact admin@example\.test/i })
    ).toBeVisible();
    await expect(mDialog1.locator("img")).toHaveCount(0);
    await expect(mDialog1.getByText("Metadata")).toHaveCount(0);
    await capture(
      memberPage,
      "bookmark_06_layer_link_restricted_signed_in_no_access.png"
    );

    // 2a-bis. Draft admin-only layer link opened via /layers/:id (signed in as non-admin)
    await memberPage.goto(`/${seeded.slug}/layers/${seeded.draftLayerLinkId}`);
    const mDialogDraft = memberPage.getByRole("dialog");
    await expect(mDialogDraft.getByText("Admins only")).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      mDialogDraft.getByRole("button", { name: "Sign in" })
    ).toHaveCount(0);
    await expect(
      mDialogDraft.getByRole("link", { name: /Contact admin@example\.test/i })
    ).toBeVisible();
    await expect(mDialogDraft.locator("img")).toHaveCount(0);
    await capture(
      memberPage,
      "bookmark_06b_layer_link_draft_admins_only_signed_in.png"
    );

    // 2b. Map view bookmark — small subset restricted (1 of 4), signed in without access
    await memberPage.goto(`/${seeded.slug}/bookmarks/${seeded.partialMapViewId}`);
    const mDialog2 = memberPage.getByRole("dialog");
    await expect(mDialog2.getByText("Preview image hidden")).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      mDialog2.getByRole("button", { name: /Display on the map/i })
    ).toBeVisible();
    await expect(
      mDialog2.getByRole("button", { name: "Sign in" })
    ).toHaveCount(0);
    await expect(
      mDialog2.getByRole("link", { name: /Contact admin@example\.test/i })
    ).toBeVisible();
    await expect(mDialog2.locator("img")).toHaveCount(0);
    await capture(
      memberPage,
      "bookmark_07_map_view_partial_restricted_signed_in.png"
    );

    // 2c. Map view bookmark — ALL layers restricted (2 of 2), signed in without access
    await memberPage.goto(`/${seeded.slug}/bookmarks/${seeded.allLockedMapViewId}`);
    const mDialog3 = memberPage.getByRole("dialog");
    await expect(mDialog3.getByText("Restricted map bookmark")).toBeVisible({
      timeout: 30_000,
    });
    await expect(mDialog3.getByText("Protected Sponge Reefs")).toBeVisible();
    await expect(mDialog3.getByText("Confidential Fishing Effort")).toBeVisible();
    await expect(
      mDialog3.getByRole("button", { name: "Sign in" })
    ).toHaveCount(0);
    await expect(
      mDialog3.getByRole("link", { name: /Contact admin@example\.test/i })
    ).toBeVisible();
    await expect(
      mDialog3.getByRole("button", { name: /Display/i })
    ).toHaveCount(0);
    await expect(mDialog3.locator("img")).toHaveCount(0);
    await capture(
      memberPage,
      "bookmark_08_map_view_all_locked_signed_in_no_access.png"
    );

    // 2d. Forum post inline restricted BookmarkItem tile + opened overlay
    await memberPage.goto(seeded.forumTopicUrl);
    const post = memberPage
      .locator("[id^='post-']")
      .filter({ hasText: "restricted ecological layers" });
    await expect(post).toBeVisible({ timeout: 30_000 });
    await expect(post.getByText("Restricted", { exact: true })).toBeVisible();
    await expect(
      post.getByRole("img", { name: "Bookmark preview thumbnail" })
    ).toHaveCount(0);
    await capture(memberPage, "bookmark_09_forum_post_restricted_tile.png");

    await post.locator("button[aria-label='Map bookmark']").click();
    const forumDialog = memberPage.getByRole("dialog");
    await expect(forumDialog.getByText("Restricted map bookmark")).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      forumDialog.getByRole("link", { name: "Sensitive reef sightings" })
    ).toBeVisible();
    await expect(forumDialog.locator("img")).toHaveCount(0);
    await capture(memberPage, "bookmark_10_forum_bookmark_locked_overlay.png");

    await memberContext.close();
  });
});
