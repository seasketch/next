import { CatalogOutput } from "./columns";

export type CatalogUser = {
  kind: "user";
  id: number;
  superuser: boolean;
  emailVerified: boolean;
};

export type CatalogApiKey = {
  kind: "apiKey";
  projectId: number;
  createdBy: number;
  label: string;
};

export type CatalogInvalidAuth = {
  kind: "invalid";
};

export type CatalogAuth = CatalogUser | CatalogApiKey | CatalogInvalidAuth;

export type RawTocItem = {
  stableId: string;
  parentStableId: string | null;
  title: string;
  isFolder: boolean;
  sortIndex: number;
  accessType: string | null;
  accessGroupNames: string[];
  sourceType: string | null;
  sublayerType: string | null;
  spatialType: string | null;
  sublayer: string | null;
  sourceUrl: string | null;
  sourceLayer: string | null;
  createdAt: Date | string | null;
  authorName: string | null;
  authorEmail: string | null;
  geostats: unknown;
  attribution: string | null;
  enableDownload: boolean;
  metadata: unknown;
  uploadedSourceFilename: string | null;
  outputs: CatalogOutput[];
  quotaUsedBytes: number;
};

export type LayerResourceRecord = {
  stableId: string;
  path: string;
  metadata: unknown;
  sublayer: string | null;
  style: unknown;
  geostats: unknown;
  sourceType: string | null;
  sourceUrl: string | null;
};

export type AccessListRecord = {
  id: number;
  type: string;
};

export interface LayerCatalogStore {
  projectBySlug(
    slug: string
  ): Promise<{ id: number; accessControl: string } | null>;
  draftItems(projectId: number): Promise<RawTocItem[]>;
  layerResource(
    projectId: number,
    stableId: string,
    isDraft: boolean
  ): Promise<LayerResourceRecord | null>;
  accessLists(
    projectId: number,
    isDraft: boolean,
    path: string
  ): Promise<AccessListRecord[]>;
  isProjectAdmin(projectId: number, userId: number): Promise<boolean>;
  memberAclIds(aclIds: number[], userId: number): Promise<number[]>;
}
