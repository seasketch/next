import { Request, Response, Router } from "express";
import { layerIsOpenToAnyone, passesLayerAccess } from "./access";
import { extractQueryApiKey } from "./authenticate";
import {
  CatalogLayer,
  catalogCsv,
  catalogRecords,
  layerResourceUrl,
} from "./columns";
import { parseMetadataFormat, renderMetadata } from "./metadataDocument";
import { layersInOverlayOrder } from "./order";
import { CatalogAuth, LayerCatalogStore, RawTocItem } from "./types";

export type Authenticate = (
  req: Request,
  res: Response
) => Promise<CatalogAuth | null>;

export function registerLayerCatalog(
  router: Router,
  options: {
    store: LayerCatalogStore;
    authenticate: Authenticate;
  }
) {
  router.get("/:slug.csv", (req, res, next) => {
    sendCatalog(req, res, options.store, options.authenticate, "csv").catch(next);
  });
  router.get("/:slug.json", (req, res, next) => {
    sendCatalog(req, res, options.store, options.authenticate, "json").catch(next);
  });
  router.get("/:slug/:stableId/style", (req, res, next) => {
    sendResource(req, res, options.store, options.authenticate, "style").catch(next);
  });
  router.get("/:slug/:stableId/geostats", (req, res, next) => {
    sendResource(req, res, options.store, options.authenticate, "geostats").catch(next);
  });
  router.get("/:slug/:stableId/metadata", (req, res, next) => {
    sendResource(req, res, options.store, options.authenticate, "metadata").catch(next);
  });
}

async function sendCatalog(
  req: Request,
  res: Response,
  store: LayerCatalogStore,
  authenticate: Authenticate,
  format: "csv" | "json"
) {
  const slug = catalogSlug(req);
  if (!slug) {
    res.status(404).send("Not found");
    return;
  }
  const project = await store.projectBySlug(slug);
  if (!project) {
    res.status(404).send("Not found");
    return;
  }
  const auth = await authenticate(req, res);
  if (res.headersSent) {
    return;
  }
  if (auth?.kind === "invalid") {
    res.status(401).send("Unauthorized");
    return;
  }
  if (auth?.kind === "apiKey" && auth.projectId !== project.id) {
    res.status(403).send("Forbidden");
    return;
  }
  const isAdmin = await callerIsAdmin(store, project.id, auth);
  if (!isAdmin) {
    res.status(auth ? 403 : 401).send(auth ? "Forbidden" : "Unauthorized");
    return;
  }
  const items = await store.draftItems(project.id);
  const layers = catalogLayers(items, requestOrigin(req), slug);
  setResponseSecurityHeaders(req, res, auth);
  if (format === "csv") {
    res.set("Content-Type", "text/csv; charset=utf-8");
    res.set(
      "Content-Disposition",
      `attachment; filename="${slug}-layers.csv"`
    );
    res.send(catalogCsv(layers));
    return;
  }
  res.json(catalogRecords(layers));
}

async function sendResource(
  req: Request,
  res: Response,
  store: LayerCatalogStore,
  authenticate: Authenticate,
  resource: "style" | "geostats" | "metadata"
) {
  const slug = req.params.slug;
  const stableId = req.params.stableId;
  const project = await store.projectBySlug(slug);
  if (!project) {
    res.status(404).send("Not found");
    return;
  }
  const auth = await authenticate(req, res);
  if (res.headersSent) {
    return;
  }
  if (auth?.kind === "invalid") {
    res.status(401).send("Unauthorized");
    return;
  }
  if (auth?.kind === "apiKey" && auth.projectId !== project.id) {
    res.status(403).send("Forbidden");
    return;
  }
  const isAdmin = await callerIsAdmin(store, project.id, auth);
  const record = await store.layerResource(project.id, stableId, isAdmin);
  if (!record) {
    res.status(404).send("Not found");
    return;
  }
  if (!isAdmin) {
    const lists = await store.accessLists(project.id, false, record.path);
    const user = auth?.kind === "user" ? auth : null;
    if (!user && !layerIsOpenToAnyone({ projectAccess: project.accessControl, lists })) {
      res.status(401).send("Unauthorized");
      return;
    }
    const memberIds = new Set(
      user ? await store.memberAclIds(lists.map((list) => list.id), user.id) : []
    );
    const allowed = passesLayerAccess({
      isProjectAdmin: false,
      lists: lists.map((list) => ({
        type: list.type,
        member: memberIds.has(list.id),
      })),
    });
    if (!allowed) {
      res.status(user ? 403 : 401).send(user ? "Forbidden" : "Unauthorized");
      return;
    }
  }
  setResponseSecurityHeaders(req, res, auth);
  if (resource === "style") {
    res.json(record.style ?? null);
    return;
  }
  if (resource === "geostats") {
    res.json(record.geostats ?? null);
    return;
  }
  if (record.metadata == null) {
    res.status(204).end();
    return;
  }
  const format = parseMetadataFormat(req.query.format);
  if (!format) {
    res.status(400).send("format must be json, html, txt, or md");
    return;
  }
  const document = record.metadata;
  if (format === "json") {
    res.json(document);
    return;
  }
  const body = renderMetadata(document, format);
  if (format === "html") {
    const filename = `${safeDownloadName(record.stableId)}.html`;
    res.set("Content-Disposition", `attachment; filename="${filename}"`);
    res.set("X-Content-Type-Options", "nosniff");
    res.type("html").send(body);
    return;
  }
  if (format === "md") {
    res.type("text/markdown; charset=utf-8").send(body);
    return;
  }
  res.type("text/plain; charset=utf-8").send(body);
}

function setResponseSecurityHeaders(
  req: Request,
  res: Response,
  auth: CatalogAuth | null
) {
  res.set(
    "Cache-Control",
    auth?.kind === "apiKey" ? "private, no-store" : "private"
  );
  res.set("Vary", "Authorization");
  if (extractQueryApiKey(req).present) {
    res.set("Referrer-Policy", "no-referrer");
  }
}

function catalogLayers(
  items: RawTocItem[],
  origin: string,
  slug: string
): CatalogLayer[] {
  return layersInOverlayOrder(items).map((item) => ({
    title: item.title,
    folder: item.folder,
    stableId: item.stableId,
    accessType: item.accessType || "public",
    accessGroupNames: item.accessGroupNames,
    sourceType: item.sourceType,
    sublayerType: item.sublayerType,
    spatialType: item.spatialType,
    sublayer: item.sublayer,
    sourceUrl: item.sourceUrl,
    sourceLayer: item.sourceLayer,
    createdAt: item.createdAt,
    authorName: item.authorName,
    authorEmail: item.authorEmail,
    geostats: item.geostats,
    attribution: item.attribution,
    enableDownload: item.enableDownload,
    metadata: item.metadata,
    uploadedSourceFilename: item.uploadedSourceFilename,
    outputs: item.outputs,
    quotaUsedBytes: item.quotaUsedBytes,
    styleUrl: layerResourceUrl(origin, slug, item.stableId, "style"),
    geostatsUrl: layerResourceUrl(origin, slug, item.stableId, "geostats"),
    metadataUrl: layerResourceUrl(origin, slug, item.stableId, "metadata"),
  }));
}

async function callerIsAdmin(
  store: LayerCatalogStore,
  projectId: number,
  auth: CatalogAuth | null
): Promise<boolean> {
  if (!auth || auth.kind === "invalid") {
    return false;
  }
  if (auth.kind === "apiKey") {
    return auth.projectId === projectId;
  }
  if (auth.superuser) {
    return true;
  }
  return store.isProjectAdmin(projectId, auth.id);
}

function safeDownloadName(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "");
  return cleaned || "layer";
}

function catalogSlug(req: Request): string | null {
  const slug = req.params.slug;
  if (!slug || slug.includes("/")) {
    return null;
  }
  return slug;
}

export function requestOrigin(req: Request): string {
  const forwardedProto = headerValue(req.headers["x-forwarded-proto"]);
  const forwardedHost = headerValue(req.headers["x-forwarded-host"]);
  const proto = forwardedProto || req.protocol || "https";
  const host = forwardedHost || req.get("host") || "";
  return `${proto}://${host}`;
}

function headerValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) {
    return value[0] || "";
  }
  return value?.split(",")[0]?.trim() || "";
}
