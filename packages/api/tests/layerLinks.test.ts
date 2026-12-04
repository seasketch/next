import { sql } from "slonik";
import { createPool } from "./pool";
import {
  createSession,
  projectTransaction,
  createGroup,
  addGroupToAcl,
} from "./helpers";
// @ts-ignore
import nanoid from "nanoid";

const stable = nanoid.customAlphabet(
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz",
  12,
);

const pool = createPool("test");

const style = { version: 8, sources: {}, layers: [] };
const camera = { center: [0, 0], zoom: 4, bearing: 0, pitch: 0 };

async function createDraftLayer(
  conn: any,
  projectId: number,
  title: string,
  attribution: string | null,
  parentStableId: string | null,
) {
  const sourceId = await conn.oneFirst(
    sql`insert into data_sources (project_id, type, url, attribution)
      values (${projectId}, 'vector', 'https://example.com/{z}/{x}/{y}.pbf', ${attribution})
      returning id`,
  );
  const layerId = await conn.oneFirst(
    sql`insert into data_layers (project_id, data_source_id, source_layer, mapbox_gl_styles)
      values (${projectId}, ${sourceId}, 'rockfish', ${sql.json([
        { type: "fill", paint: { "fill-color": "#125" } },
      ])}) returning id`,
  );
  const stableId = stable();
  await conn.any(sql`
    insert into table_of_contents_items (
      project_id, title, is_folder, data_layer_id, stable_id, parent_stable_id
    ) values (
      ${projectId}, ${title}, false, ${layerId}, ${stableId}, ${parentStableId}
    )`);
  return stableId;
}

async function publish(conn: any, projectId: number, stableIds: string[]) {
  await conn.any(sql`
    select publish_table_of_contents_items(
      ${projectId},
      ${sql.array(stableIds, "text")}
    )`);
}

function callEnsure(
  conn: any,
  slug: string,
  stableId: string,
  nextCamera = camera,
  basemapId: number,
  draft = false,
  refresh = true,
) {
  return conn.one(sql`
    select id, kind::text, subject_stable_id, subject_is_draft, image_id,
      screenshot_job_status::text, visible_data_layers, is_public, camera_options,
      layer_names
    from ensure_layer_link(
      ${slug},
      ${stableId},
      ${sql.json(style)},
      ${basemapId},
      ${sql.json({})},
      ${sql.json(nextCamera)},
      ${sql.array([1200, 800], "int4")},
      'Ocean',
      ${sql.json({ [stableId]: "Rockfish" })},
      ${draft},
      ${refresh}
    )`);
}

describe("layer links", () => {
  test("admins get one stable bookmark per published layer", async () => {
    await projectTransaction(
      pool,
      "public",
      async (conn, projectId, adminId) => {
        await createSession(conn, adminId, true, false, projectId);
        const slug = (await conn.oneFirst(
          sql`select slug from projects where id = ${projectId}`,
        )) as string;
        const basemapId = Number(
          await conn.oneFirst(sql`
            insert into basemaps (project_id, name, type, url, thumbnail)
            values (
              ${projectId}, 'Ocean', 'MAPBOX',
              'mapbox://my-map/id', 'https://thumbnail.org/1.png'
            ) returning id`),
        );
        const stableId = await createDraftLayer(
          conn,
          projectId,
          "Rockfish",
          "Fisheries and Oceans Canada",
          null,
        );
        await publish(conn, projectId, [stableId]);

        const created = await callEnsure(conn, slug, stableId, camera, basemapId);
        expect(created.kind).toBe("layer_link");
        expect(created.subject_stable_id).toBe(stableId);
        expect(created.subject_is_draft).toBe(false);
        expect(created.visible_data_layers).toEqual([stableId]);
        expect(created.is_public).toBe(true);
        expect(created.screenshot_job_status).toBe("queued");

        await conn.any(sql`set role postgres`);
        await conn.any(sql`
          update map_bookmarks
          set image_id = 'img_123', screenshot_job_status = 'finished'
          where id = ${created.id}`);
        const count = await conn.oneFirst(sql`
          select count(*) from map_bookmarks
          where project_id = ${projectId} and kind = 'layer_link'`);
        await createSession(conn, adminId, true, false, projectId);

        const again = await callEnsure(conn, slug, stableId, camera, basemapId);
        expect(again.id).toBe(created.id);
        expect(again.image_id).toBe("img_123");
        expect(again.screenshot_job_status).toBe("finished");

        expect(Number(count)).toBe(1);

        const refreshed = await callEnsure(
          conn,
          slug,
          stableId,
          { center: [1, 2], zoom: 5, bearing: 0, pitch: 0 },
          basemapId,
        );
        expect(refreshed.id).toBe(created.id);
        expect(refreshed.image_id).toBeNull();
        expect(refreshed.screenshot_job_status).toBe("queued");
        expect(refreshed.camera_options).toEqual({
          center: [1, 2],
          zoom: 5,
          bearing: 0,
          pitch: 0,
        });
      },
    );
  });

  test("forum bookmarks stay kind forum and non-admins can create published layer links when authorized", async () => {
    await projectTransaction(
      pool,
      "invite_only",
      async (conn, projectId, adminId, [member, outsider]) => {
        await createSession(conn, adminId, true, false, projectId);
        const slug = (await conn.oneFirst(
          sql`select slug from projects where id = ${projectId}`,
        )) as string;
        const basemapId = Number(
          await conn.oneFirst(sql`
            insert into basemaps (project_id, name, type, url, thumbnail)
            values (
              ${projectId}, 'Ocean', 'MAPBOX',
              'mapbox://my-map/id', 'https://thumbnail.org/1.png'
            ) returning id`),
        );
        const forum = await conn.one(sql`
          select kind::text
          from create_map_bookmark(
            ${slug},
            false,
            ${sql.json({})},
            ${sql.array([], "text")},
            ${basemapId},
            ${sql.json({})},
            ${sql.json(camera)},
            ${sql.array([800, 600], "int4")},
            ${sql.array([], "int4")},
            null,
            'Ocean',
            ${sql.json({})},
            ${sql.json({})},
            'data:image/jpeg;base64,abc'
          )`);
        expect(forum.kind).toBe("forum");

        const stableId = await createDraftLayer(
          conn,
          projectId,
          "Rockfish",
          "Fisheries and Oceans Canada",
          null,
        );
        const unpublishedStableId = await createDraftLayer(
          conn,
          projectId,
          "Unpublished Kelp",
          null,
          null,
        );
        await publish(conn, projectId, [stableId]);

        // Approved participant in an invite-only project can create a published layer link.
        await conn.any(sql`set role postgres`);
        await conn.any(sql`
          update project_participants
          set approved = true
          where project_id = ${projectId} and user_id = ${member}
        `);
        await conn.any(sql`
          delete from project_participants
          where project_id = ${projectId} and user_id = ${outsider}
        `);

        // Signed-out caller is refused.
        await conn.any(sql`reset role`);
        await conn.any(sql`set role anon`);
        await conn.any(sql`select set_config('session.user_id', '', true)`);
        await conn.any(sql`savepoint before_anon_ensure`);
        await expect(
          callEnsure(conn, slug, stableId, camera, basemapId),
        ).rejects.toThrow(/permission denied/i);
        await conn.any(sql`rollback to savepoint before_anon_ensure`);

        // Non-member of invite-only project is refused.
        await createSession(conn, outsider, true, false, projectId);
        await conn.any(sql`savepoint before_outsider_ensure`);
        await expect(
          callEnsure(conn, slug, stableId, camera, basemapId),
        ).rejects.toThrow(/Permission denied/);
        await conn.any(sql`rollback to savepoint before_outsider_ensure`);

        // Approved non-admin member cannot create a draft link or see unpublished drafts.
        await createSession(conn, member, true, false, projectId);
        await conn.any(sql`savepoint before_member_draft`);
        await expect(
          callEnsure(conn, slug, stableId, camera, basemapId, true),
        ).rejects.toThrow(/Permission denied/);
        await conn.any(sql`rollback to savepoint before_member_draft`);

        await conn.any(sql`savepoint before_member_unpublished`);
        await expect(
          callEnsure(conn, slug, unpublishedStableId, camera, basemapId, false),
        ).rejects.toThrow(/Layer not found/);
        await conn.any(sql`rollback to savepoint before_member_unpublished`);

        // Approved non-admin member can create a published link; ephemeral sketch layers are stripped.
        const memberCreated = await conn.one(sql`
          select id, kind::text, subject_stable_id, subject_is_draft, is_public, style
          from ensure_layer_link(
            ${slug},
            ${stableId},
            ${sql.json({
              version: 8,
              sources: {
                "sketch-1": { type: "geojson", data: { type: "FeatureCollection", features: [] } },
                overlay: { type: "vector" },
              },
              layers: [
                { id: "sketch-1-fill", type: "fill", source: "sketch-1" },
                { id: "overlay-fill", type: "fill", source: "overlay" },
              ],
            })},
            ${basemapId},
            ${sql.json({})},
            ${sql.json(camera)},
            ${sql.array([1200, 800], "int4")},
            'Ocean',
            ${sql.json({ [stableId]: "Rockfish" })},
            false,
            false
          )`);
        expect(memberCreated.kind).toBe("layer_link");
        expect(memberCreated.subject_stable_id).toBe(stableId);
        expect(memberCreated.subject_is_draft).toBe(false);
        expect(memberCreated.is_public).toBe(true);
        expect(memberCreated.style).toEqual({
          version: 8,
          sources: { overlay: { type: "vector" } },
          layers: [{ id: "overlay-fill", type: "fill", source: "overlay" }],
        });

        // Mark screenshot finished, then confirm a non-admin calling with refresh=true
        // reuses the existing canonical bookmark without overwriting it.
        await conn.any(sql`set role postgres`);
        await conn.any(sql`
          update map_bookmarks
          set image_id = 'img_member', screenshot_job_status = 'finished'
          where id = ${memberCreated.id}
        `);
        await createSession(conn, member, true, false, projectId);
        const reused = await callEnsure(
          conn,
          slug,
          stableId,
          { center: [9, 9], zoom: 2, bearing: 0, pitch: 0 },
          basemapId,
          false,
          true,
        );
        expect(reused.id).toBe(memberCreated.id);
        expect(reused.image_id).toBe("img_member");
        expect(reused.screenshot_job_status).toBe("finished");
        expect(reused.camera_options).toEqual(camera);
      },
    );
  });

  test("non-admin layer link creation enforces layer and ancestor folder ACLs and rejects signed-out users on public projects", async () => {
    await projectTransaction(
      pool,
      "public",
      async (conn, projectId, adminId, [groupMember, outsider]) => {
        await createSession(conn, adminId, true, false, projectId);
        const slug = (await conn.oneFirst(
          sql`select slug from projects where id = ${projectId}`,
        )) as string;
        const basemapId = Number(
          await conn.oneFirst(sql`
            insert into basemaps (project_id, name, type, url, thumbnail)
            values (
              ${projectId}, 'Ocean', 'MAPBOX',
              'mapbox://my-map/id', 'https://thumbnail.org/1.png'
            ) returning id`),
        );
        const folderStable = stable();
        await conn.any(sql`
          insert into table_of_contents_items (
            project_id, title, is_folder, stable_id
          ) values (
            ${projectId}, 'Restricted Folder', true, ${folderStable}
          )`);
        const groupLayerStable = await createDraftLayer(
          conn,
          projectId,
          "Group Reefs",
          null,
          folderStable,
        );
        const adminOnlyLayerStable = await createDraftLayer(
          conn,
          projectId,
          "Admin Only Layer",
          null,
          null,
        );
        const publicLayerStable = await createDraftLayer(
          conn,
          projectId,
          "Public Layer",
          null,
          null,
        );
        await publish(conn, projectId, [
          folderStable,
          groupLayerStable,
          adminOnlyLayerStable,
          publicLayerStable,
        ]);

        const folderId = await conn.oneFirst(sql`
          select id from table_of_contents_items
          where project_id = ${projectId}
            and stable_id = ${folderStable}
            and not is_draft`);
        const adminOnlyId = await conn.oneFirst(sql`
          select id from table_of_contents_items
          where project_id = ${projectId}
            and stable_id = ${adminOnlyLayerStable}
            and not is_draft`);
        await conn.any(sql`set role postgres`);
        const folderAclId = await conn.oneFirst(sql`
          select id from access_control_lists
          where table_of_contents_item_id = ${folderId}`);
        await conn.any(sql`
          update access_control_lists set type = 'group' where id = ${folderAclId}`);
        await conn.any(sql`
          update access_control_lists set type = 'admins_only'
          where table_of_contents_item_id = ${adminOnlyId}`);
        await createSession(conn, adminId, true, false, projectId);
        const groupId = await createGroup(conn, projectId, "Scientists");
        await addGroupToAcl(conn, Number(folderAclId), groupId);
        await conn.any(sql`set role postgres`);
        await conn.any(sql`
          insert into project_group_members (group_id, user_id)
          values (${groupId}, ${groupMember})`);

        // Signed-out caller is refused even for a public layer on a public project.
        await conn.any(sql`reset role`);
        await conn.any(sql`set role anon`);
        await conn.any(sql`select set_config('session.user_id', '', true)`);
        await conn.any(sql`savepoint before_public_anon`);
        await expect(
          callEnsure(conn, slug, publicLayerStable, camera, basemapId),
        ).rejects.toThrow(/permission denied/i);
        await conn.any(sql`rollback to savepoint before_public_anon`);

        // Signed-in outsider can link to the public layer, but not group or admins_only layers.
        await createSession(conn, outsider, true, false, projectId);
        const publicLink = await callEnsure(
          conn,
          slug,
          publicLayerStable,
          camera,
          basemapId,
          false,
          false,
        );
        expect(publicLink.subject_stable_id).toBe(publicLayerStable);

        await conn.any(sql`savepoint before_outsider_group`);
        await expect(
          callEnsure(conn, slug, groupLayerStable, camera, basemapId),
        ).rejects.toThrow(/Permission denied/);
        await conn.any(sql`rollback to savepoint before_outsider_group`);

        await conn.any(sql`savepoint before_outsider_admin_only`);
        await expect(
          callEnsure(conn, slug, adminOnlyLayerStable, camera, basemapId),
        ).rejects.toThrow(/Permission denied/);
        await conn.any(sql`rollback to savepoint before_outsider_admin_only`);

        // Group member can link to the layer inside the group-restricted folder,
        // but still not to the admins_only layer.
        await createSession(conn, groupMember, true, false, projectId);
        const groupLink = await callEnsure(
          conn,
          slug,
          groupLayerStable,
          camera,
          basemapId,
          false,
          false,
        );
        expect(groupLink.subject_stable_id).toBe(groupLayerStable);

        await conn.any(sql`savepoint before_member_admin_only`);
        await expect(
          callEnsure(conn, slug, adminOnlyLayerStable, camera, basemapId),
        ).rejects.toThrow(/Permission denied/);
        await conn.any(sql`rollback to savepoint before_member_admin_only`);
      },
    );
  });

  test("unpublished layers are refused", async () => {
    await projectTransaction(
      pool,
      "public",
      async (conn, projectId, adminId) => {
        await createSession(conn, adminId, true, false, projectId);
        const slug = (await conn.oneFirst(
          sql`select slug from projects where id = ${projectId}`,
        )) as string;
        const basemapId = Number(
          await conn.oneFirst(sql`
            insert into basemaps (project_id, name, type, url, thumbnail)
            values (
              ${projectId}, 'Ocean', 'MAPBOX',
              'mapbox://my-map/id', 'https://thumbnail.org/1.png'
            ) returning id`),
        );
        const stableId = stable();
        const sourceId = await conn.oneFirst(
          sql`insert into data_sources (project_id, type, url)
            values (${projectId}, 'vector', 'https://example.com/{z}/{x}/{y}.pbf')
            returning id`,
        );
        const layerId = await conn.oneFirst(
          sql`insert into data_layers (project_id, data_source_id, source_layer, mapbox_gl_styles)
            values (${projectId}, ${sourceId}, 'draft', ${sql.json([
              { type: "fill", paint: { "fill-color": "#125" } },
            ])}) returning id`,
        );
        await conn.any(sql`
          insert into table_of_contents_items (
            project_id, title, is_folder, data_layer_id, stable_id
          ) values (
            ${projectId}, 'Draft rockfish', false, ${layerId}, ${stableId}
          )`);
        await expect(
          callEnsure(conn, slug, stableId, camera, basemapId),
        ).rejects.toThrow(/Publish this layer/);
      },
    );
  });

  test("sharing summary includes project access and inherited folder groups", async () => {
    await projectTransaction(
      pool,
      "invite_only",
      async (conn, projectId, adminId) => {
        await createSession(conn, adminId, true, false, projectId);
        const slug = (await conn.oneFirst(
          sql`select slug from projects where id = ${projectId}`,
        )) as string;
        const folderStable = stable();
        await conn.any(sql`
          insert into table_of_contents_items (
            project_id, title, is_folder, stable_id
          ) values (
            ${projectId}, 'Species', true, ${folderStable}
          )`);
        const layerStable = await createDraftLayer(
          conn,
          projectId,
          "Rockfish",
          "DFO",
          folderStable,
        );
        await publish(conn, projectId, [folderStable, layerStable]);
        const folderId = await conn.oneFirst(sql`
          select id from table_of_contents_items
          where project_id = ${projectId}
            and stable_id = ${folderStable}
            and not is_draft`);
        await conn.any(sql`set role postgres`);
        const aclId = await conn.oneFirst(sql`
          select id from access_control_lists
          where table_of_contents_item_id = ${folderId}`);
        await conn.any(sql`
          update access_control_lists set type = 'group' where id = ${aclId}`);
        await createSession(conn, adminId, true, false, projectId);
        const groupId = await createGroup(conn, projectId, "Planners");
        await addGroupToAcl(conn, Number(aclId), groupId);

        const summary = await conn.oneFirst(sql`
          select layer_link_sharing(${slug}, ${layerStable})`);
        expect(summary).toEqual({
          projectName: slug,
          projectAccess: "invite_only",
          title: "Rockfish",
          attribution: "DFO",
          folderTitles: ["Species"],
          restrictions: [
            {
              title: "Species",
              isFolder: true,
              type: "group",
              groups: ["Planners"],
            },
          ],
        });
      },
    );
  });

  test("admin links are a second bookmark and stay hidden from other people", async () => {
    await projectTransaction(
      pool,
      "public",
      async (conn, projectId, adminId, [member]) => {
        await createSession(conn, adminId, true, false, projectId);
        const slug = (await conn.oneFirst(
          sql`select slug from projects where id = ${projectId}`,
        )) as string;
        const basemapId = Number(
          await conn.oneFirst(sql`
            insert into basemaps (project_id, name, type, url, thumbnail)
            values (
              ${projectId}, 'Ocean', 'MAPBOX',
              'mapbox://my-map/id', 'https://thumbnail.org/1.png'
            ) returning id`),
        );
        const stableId = await createDraftLayer(
          conn,
          projectId,
          "Rockfish",
          null,
          null,
        );
        const draftLink = await callEnsure(
          conn,
          slug,
          stableId,
          camera,
          basemapId,
          true,
        );
        expect(draftLink.subject_is_draft).toBe(true);
        expect(draftLink.is_public).toBe(false);

        await conn.any(sql`savepoint before_published_link`);
        await expect(
          callEnsure(conn, slug, stableId, camera, basemapId, false),
        ).rejects.toThrow(/Publish this layer/);
        await conn.any(sql`rollback to savepoint before_published_link`);

        await publish(conn, projectId, [stableId]);
        const published = await callEnsure(
          conn,
          slug,
          stableId,
          camera,
          basemapId,
          false,
        );
        expect(published.id).not.toBe(draftLink.id);
        expect(published.subject_is_draft).toBe(false);

        await conn.any(sql`set role postgres`);
        await conn.any(sql`
          update map_bookmarks
          set image_id = 'img_published', screenshot_job_status = 'finished'
          where id = ${published.id}`);
        await createSession(conn, adminId, true, false, projectId);
        const untouched = await callEnsure(
          conn,
          slug,
          stableId,
          { center: [9, 9], zoom: 2, bearing: 0, pitch: 0 },
          basemapId,
          false,
          false,
        );
        expect(untouched.id).toBe(published.id);
        expect(untouched.image_id).toBe("img_published");
        expect(untouched.camera_options).toEqual(camera);

        await createSession(conn, member, true, false, projectId);
        const hidden = await conn.oneFirst(sql`
          select (bookmark_by_id(${draftLink.id})).id`);
        expect(hidden).toBeNull();
        expect(
          await conn.oneFirst(sql`select layer_link_access(${draftLink.id})`),
        ).toBe("admins_only");

        await createSession(conn, adminId, true, false, projectId);
        const visible = await conn.oneFirst(sql`
          select (bookmark_by_id(${draftLink.id})).id`);
        expect(visible).toBe(draftLink.id);
        expect(
          await conn.oneFirst(sql`select layer_link_access(${draftLink.id})`),
        ).toBe("ok");
      },
    );
  });

  test("link previews describe a published layer and mark a draft link as private", async () => {
    await projectTransaction(pool, "public", async (conn, projectId, adminId) => {
      await createSession(conn, adminId, true, false, projectId);
      const slug = (await conn.oneFirst(
        sql`select slug from projects where id = ${projectId}`,
      )) as string;
      await conn.any(
        sql`update projects set name = ${"American Samoa"} where id = ${projectId}`,
      );
      const basemapId = Number(
        await conn.oneFirst(sql`
          insert into basemaps (project_id, name, type, url, thumbnail)
          values (
            ${projectId}, 'Ocean', 'MAPBOX',
            'mapbox://my-map/id', 'https://thumbnail.org/1.png'
          ) returning id`),
      );
      const stableId = await createDraftLayer(conn, projectId, "Rockfish", null, null);
      const draftLink = await callEnsure(conn, slug, stableId, camera, basemapId, true);
      await publish(conn, projectId, [stableId]);
      const published = await callEnsure(conn, slug, stableId, camera, basemapId, false);
      await conn.any(sql`set role postgres`);
      await conn.any(sql`
        update map_bookmarks
        set image_id = 'img_published'
        where id = ${published.id}`);
      await conn.any(sql`set role anon`);

      const preview = await conn.oneFirst(sql`
        select bookmark_link_preview(${slug}, ${published.id})`);
      expect(preview).toMatchObject({
        title: "Rockfish",
        description: "Rockfish on the American Samoa map.",
        imageId: "img_published",
        width: 1200,
        height: 800,
      });
      await conn.any(sql`set role postgres`);
      await conn.any(sql`
        update projects
        set logo_url = ${"https://cdn.example/logo.png"}
        where id = ${projectId}`);
      await conn.any(sql`
        update map_bookmarks
        set image_id = 'img_draft'
        where id = ${draftLink.id}`);
      await conn.any(sql`set role anon`);
      const draftPreview = await conn.oneFirst(sql`
        select bookmark_link_preview(${slug}, ${draftLink.id})`);
      expect(draftPreview).toEqual({
        title: "Rockfish",
        description: "Bookmark requires authentication to access",
        imageUrl: "https://cdn.example/logo.png",
      });

      await conn.any(sql`set role postgres`);
      await conn.any(sql`
        update projects
        set logo_url = ${"javascript:alert(1)"}
        where id = ${projectId}`);
      await conn.any(sql`set role anon`);
      expect(
        await conn.oneFirst(sql`
          select bookmark_link_preview(${slug}, ${draftLink.id})`),
      ).toMatchObject({
        title: "Rockfish",
        description: "Bookmark requires authentication to access",
        imageUrl: "https://www.seasketch.org/logo512.png",
      });
      expect(
        await conn.oneFirst(sql`
          select bookmark_link_preview(${"other-project"}, ${published.id})`),
      ).toBeNull();
    });
  });

  test("link previews describe a saved map view", async () => {
    await projectTransaction(pool, "public", async (conn, projectId, adminId) => {
      await createSession(conn, adminId, true, false, projectId);
      const slug = (await conn.oneFirst(
        sql`select slug from projects where id = ${projectId}`,
      )) as string;
      await conn.any(
        sql`update projects set name = ${"American Samoa"} where id = ${projectId}`,
      );
      const basemapId = Number(
        await conn.oneFirst(sql`
          insert into basemaps (project_id, name, type, url, thumbnail)
          values (
            ${projectId}, 'Ocean', 'MAPBOX',
            'mapbox://my-map/id', 'https://thumbnail.org/1.png'
          ) returning id`),
      );
      await conn.any(sql`set role postgres`);
      const bookmarkId = await conn.oneFirst(sql`
        insert into map_bookmarks (
          project_id, user_id, style, selected_basemap, camera_options,
          map_dimensions, basemap_name, layer_names, image_id, kind
        ) values (
          ${projectId},
          ${adminId},
          ${sql.json(style)},
          ${basemapId},
          ${sql.json(camera)},
          ${sql.array([800, 500], "int4")},
          'Light',
          ${sql.json({ a: "Territorial Seas", b: "Land" })},
          'img_view',
          'forum'
        ) returning id`);
      await conn.any(sql`set role anon`);
      const preview = await conn.oneFirst(sql`
        select bookmark_link_preview(${slug}, ${bookmarkId})`);
      expect(preview).toMatchObject({
        title: "Map bookmark",
        description: "Land, Territorial Seas on the American Samoa map.",
        imageId: "img_view",
        width: 800,
        height: 500,
      });
    });
  });

  test("published restricted layer links withhold image and style while keeping layer name and reporting restricted access", async () => {
    await projectTransaction(
      pool,
      "public",
      async (conn, projectId, adminId, [groupMember, outsider]) => {
        await createSession(conn, adminId, true, false, projectId);
        const slug = (await conn.oneFirst(
          sql`select slug from projects where id = ${projectId}`,
        )) as string;
        await conn.any(
          sql`update projects set name = ${"MPA Network"}, logo_url = ${"https://cdn.example/mpa.png"} where id = ${projectId}`,
        );
        const basemapId = Number(
          await conn.oneFirst(sql`
            insert into basemaps (project_id, name, type, url, thumbnail)
            values (
              ${projectId}, 'Ocean', 'MAPBOX',
              'mapbox://my-map/id', 'https://thumbnail.org/1.png'
            ) returning id`),
        );
        const folderStable = stable();
        await conn.any(sql`
          insert into table_of_contents_items (
            project_id, title, is_folder, stable_id
          ) values (
            ${projectId}, 'Sensitive Areas', true, ${folderStable}
          )`);
        const layerStable = await createDraftLayer(
          conn,
          projectId,
          "Protected Sponge Reefs",
          null,
          folderStable,
        );
        await publish(conn, projectId, [folderStable, layerStable]);

        // Restrict via parent folder group ACL.
        const folderId = await conn.oneFirst(sql`
          select id from table_of_contents_items
          where project_id = ${projectId}
            and stable_id = ${folderStable}
            and not is_draft`);
        await conn.any(sql`set role postgres`);
        const aclId = await conn.oneFirst(sql`
          select id from access_control_lists
          where table_of_contents_item_id = ${folderId}`);
        await conn.any(sql`
          update access_control_lists set type = 'group' where id = ${aclId}`);
        await createSession(conn, adminId, true, false, projectId);
        const groupId = await createGroup(conn, projectId, "Biologists");
        await addGroupToAcl(conn, Number(aclId), groupId);
        await conn.any(sql`set role postgres`);
        await conn.any(sql`
          insert into project_group_members (group_id, user_id)
          values (${groupId}, ${groupMember})`);

        await createSession(conn, adminId, true, false, projectId);
        const link = await conn.one(sql`
          select id
          from ensure_layer_link(
            ${slug},
            ${layerStable},
            ${sql.json({ version: 8, sources: { s: { type: "vector" } }, layers: [] })},
            ${basemapId},
            ${sql.json({})},
            ${sql.json(camera)},
            ${sql.array([1200, 800], "int4")},
            'Ocean',
            ${sql.json({ [layerStable]: "Protected Sponge Reefs" })},
            false,
            true
          )`);
        await conn.any(sql`set role postgres`);
        await conn.any(sql`
          update map_bookmarks
          set image_id = 'img_secret_reef',
              client_generated_thumbnail = 'data:image/png;base64,secret',
              screenshot_job_status = 'finished'
          where id = ${link.id}`);

        // Signed-out caller: no image/thumbnail/style, layer name preserved, access = restricted.
        await conn.any(sql`reset role`);
        await conn.any(sql`set role anon`);
        await conn.any(sql`select set_config('session.user_id', '', true)`);
        const anonRow = await conn.one(sql`
          select
            b.id,
            b.image_id,
            b.client_generated_thumbnail,
            b.style,
            b.layer_names,
            b.subject_stable_id,
            b.visible_data_layers,
            map_bookmarks_restricted_layer_ids(b) as restricted_layer_ids,
            map_bookmarks_image_restricted(b) as image_restricted,
            layer_link_access(${link.id}) as access
          from bookmark_by_id(${link.id}) b`);
        expect(anonRow.id).toBe(link.id);
        expect(anonRow.image_id).toBeNull();
        expect(anonRow.client_generated_thumbnail).toBeNull();
        expect(anonRow.style).toEqual({});
        expect(anonRow.layer_names).toEqual({
          [layerStable]: "Protected Sponge Reefs",
        });
        expect(anonRow.subject_stable_id).toBe(layerStable);
        expect(anonRow.visible_data_layers).toEqual([layerStable]);
        expect(anonRow.restricted_layer_ids).toEqual([layerStable]);
        expect(anonRow.image_restricted).toBe(true);
        expect(anonRow.access).toBe("restricted");

        // OpenGraph link preview omits imageId and behaves like draft link preview.
        const ogPreview = await conn.oneFirst(sql`
          select bookmark_link_preview(${slug}, ${link.id})`);
        expect(ogPreview).toEqual({
          title: "Protected Sponge Reefs",
          description: "Bookmark requires authentication to access",
          imageUrl: "https://cdn.example/mpa.png",
        });

        // Signed-in outsider (not in Biologists group): still redacted.
        await createSession(conn, outsider, true, false, projectId);
        const outsiderRow = await conn.one(sql`
          select
            b.image_id,
            b.client_generated_thumbnail,
            b.layer_names,
            map_bookmarks_restricted_layer_ids(b) as restricted_layer_ids,
            map_bookmarks_image_restricted(b) as image_restricted,
            layer_link_access(${link.id}) as access
          from bookmark_by_id(${link.id}) b`);
        expect(outsiderRow.image_id).toBeNull();
        expect(outsiderRow.client_generated_thumbnail).toBeNull();
        expect(outsiderRow.layer_names).toEqual({
          [layerStable]: "Protected Sponge Reefs",
        });
        expect(outsiderRow.restricted_layer_ids).toEqual([layerStable]);
        expect(outsiderRow.image_restricted).toBe(true);
        expect(outsiderRow.access).toBe("restricted");

        // Group member: full access with image intact.
        await createSession(conn, groupMember, true, false, projectId);
        const memberRow = await conn.one(sql`
          select
            b.image_id,
            b.client_generated_thumbnail,
            map_bookmarks_restricted_layer_ids(b) as restricted_layer_ids,
            map_bookmarks_image_restricted(b) as image_restricted,
            layer_link_access(${link.id}) as access
          from bookmark_by_id(${link.id}) b`);
        expect(memberRow.image_id).toBe("img_secret_reef");
        expect(memberRow.client_generated_thumbnail).toBe(
          "data:image/png;base64,secret",
        );
        expect(memberRow.restricted_layer_ids).toEqual([]);
        expect(memberRow.image_restricted).toBe(false);
        expect(memberRow.access).toBe("ok");

        // Admin: full access with image intact.
        await createSession(conn, adminId, true, false, projectId);
        const adminRow = await conn.one(sql`
          select
            b.image_id,
            map_bookmarks_restricted_layer_ids(b) as restricted_layer_ids,
            map_bookmarks_image_restricted(b) as image_restricted,
            layer_link_access(${link.id}) as access
          from bookmark_by_id(${link.id}) b`);
        expect(adminRow.image_id).toBe("img_secret_reef");
        expect(adminRow.restricted_layer_ids).toEqual([]);
        expect(adminRow.image_restricted).toBe(false);
        expect(adminRow.access).toBe("ok");
      },
    );
  });

  test("link previews omit map screenshot for map_view and forum bookmarks when any layer requires authentication", async () => {
    await projectTransaction(
      pool,
      "public",
      async (conn, projectId, adminId) => {
        await createSession(conn, adminId, true, false, projectId);
        const slug = (await conn.oneFirst(
          sql`select slug from projects where id = ${projectId}`,
        )) as string;
        await conn.any(
          sql`update projects set name = ${"American Samoa"}, logo_url = ${"https://cdn.example/logo.png"} where id = ${projectId}`,
        );
        const basemapId = Number(
          await conn.oneFirst(sql`
            insert into basemaps (project_id, name, type, url, thumbnail)
            values (
              ${projectId}, 'Ocean', 'MAPBOX',
              'mapbox://my-map/id', 'https://thumbnail.org/1.png'
            ) returning id`),
        );
        const pub1 = await createDraftLayer(conn, projectId, "Bathymetry", null, null);
        const pub2 = await createDraftLayer(conn, projectId, "Coastline", null, null);
        const pub3 = await createDraftLayer(conn, projectId, "Ports", null, null);
        const restricted = await createDraftLayer(
          conn,
          projectId,
          "Protected Nesting Sites",
          null,
          null,
        );
        await publish(conn, projectId, [pub1, pub2, pub3, restricted]);

        const restrictedTocId = await conn.oneFirst(sql`
          select id from table_of_contents_items
          where project_id = ${projectId}
            and stable_id = ${restricted}
            and not is_draft`);
        await conn.any(sql`set role postgres`);
        await conn.any(sql`
          update access_control_lists
          set type = 'admins_only'
          where table_of_contents_item_id = ${restrictedTocId}`);

        const mapViewId = await conn.oneFirst(sql`
          insert into map_bookmarks (
            project_id, user_id, style, visible_data_layers, selected_basemap,
            camera_options, map_dimensions, basemap_name, layer_names, image_id, kind
          ) values (
            ${projectId},
            ${adminId},
            ${sql.json(style)},
            ${sql.array([pub1, pub2, pub3, restricted], "text")},
            ${basemapId},
            ${sql.json(camera)},
            ${sql.array([1200, 800], "int4")},
            'Ocean',
            ${sql.json({
              [pub1]: "Bathymetry",
              [pub2]: "Coastline",
              [pub3]: "Ports",
              [restricted]: "Protected Nesting Sites",
            })},
            'img_mixed_view',
            'map_view'
          ) returning id`);

        const forumId = await conn.oneFirst(sql`
          insert into map_bookmarks (
            project_id, user_id, style, visible_data_layers, selected_basemap,
            camera_options, map_dimensions, basemap_name, layer_names, image_id, kind
          ) values (
            ${projectId},
            ${adminId},
            ${sql.json(style)},
            ${sql.array([pub1, restricted], "text")},
            ${basemapId},
            ${sql.json(camera)},
            ${sql.array([1200, 800], "int4")},
            'Ocean',
            ${sql.json({
              [pub1]: "Bathymetry",
              [restricted]: "Protected Nesting Sites",
            })},
            'img_mixed_forum',
            'forum'
          ) returning id`);

        await conn.any(sql`set role anon`);
        const mapViewPreview = await conn.oneFirst(sql`
          select bookmark_link_preview(${slug}, ${mapViewId})`);
        expect(mapViewPreview).toEqual({
          title: "Map bookmark",
          description: "Bookmark requires authentication to access",
          imageUrl: "https://cdn.example/logo.png",
        });

        const forumPreview = await conn.oneFirst(sql`
          select bookmark_link_preview(${slug}, ${forumId})`);
        expect(forumPreview).toEqual({
          title: "Map bookmark",
          description: "Bookmark requires authentication to access",
          imageUrl: "https://cdn.example/logo.png",
        });
      },
    );
  });
});
