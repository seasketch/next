import type {
  AuthoringCoverageRequest,
  ExcludedSourceRowsRequest,
  ReplicateSpotChecksRequest,
} from "@seasketch/data-tables";

export interface DataTableUploadProcessingOptions {
  delimiter?: "," | "\t" | ";" | "|";
  hasHeaderRow?: boolean;
  joinColumn?: string;
  overlayJoinColumn?: string;
  forceNotNull?: string[];
  name?: string;
  /** Reindex only: rewrite parquet clustering, do not change values. */
  clusterOnly?: boolean;
  replicateColumns?: string[];
  subjectColumn?: string | null;
  /**
   * Non-CSV or v2 job kinds:
   * - `"coverage"`: legacy v1 coverage JSON upload.
   * - `"compile_v2"`: v2 DuckDB compilation job staged by `saveOverlayDataTableV2Config`.
   * - `"taxon_source"`: v2 Taxonomic Table CSV upload + standalone taxonomy classification staged by `uploadOverlayDataTableTaxonSource`.
   * - `"classify_taxa"`: standalone taxonomy classification job staged by `classifyOverlayDataTableTaxa` (without recompiling observations).
   */
  kind?: "coverage" | "compile_v2" | "taxon_source" | "classify_taxa";
  detailColumns?: string[];
  visualizationColumns?: string[];
  /** Explicit `0` when uploading under the v2-default admin flow (`derived_product_version = 0`). */
  initialDerivedProductVersion?: 0 | 1 | "0" | "1";
  /** Target table ID for `compile_v2` / `taxon_source` / `classify_taxa`. */
  tableId?: number;
  /** Table `stable_id` UUID for `compile_v2` / `taxon_source` / `classify_taxa` / versioned source layout. */
  stableId?: string;
  /** Monotonic target revision number (`derived_product_revision + 1`) for `compile_v2`. */
  targetRevision?: number;
  /** Monotonic target revision number (`taxon_product_revision + 1`) for `taxon_source` / `classify_taxa`. */
  targetTaxonRevision?: number;
  /** Whether `classify_taxa` should reuse an existing attached Taxonomic Table CSV (default true; false removes it). */
  keepExistingTaxonSource?: boolean;
  /** Staged v2 configuration JSON validated by `saveOverlayDataTableV2Config`. */
  pendingConfig?: Record<string, unknown>;
}

export interface DataTablesHandlerRequest {
  taskId: string;
  uploadId: string;
  objectKey: string;
  /** Project slug; first path segment of the R2 key. */
  slug: string;
  /** Parent layer hosted-tiles UUID (`data_sources.url`); used for R2 key prefix. */
  sourceUuid: string;
  skipLoggingProgress?: boolean;
}

/** Synchronous, read-only authoring coverage request invoked directly via Lambda RequestResponse. */
export interface AuthoringCoverageLambdaEvent extends AuthoringCoverageRequest {
  action: "authoringCoverage";
  tableId?: number;
  stableId?: string;
}

/** Synchronous, read-only paged multi-row replicate spot-checks request. */
export interface ReplicateSpotChecksLambdaEvent
  extends ReplicateSpotChecksRequest {
  action: "replicateSpotChecks";
  tableId?: number;
  stableId?: string;
}

/**
 * Synchronous, read-only paged lookup of source rows matched by exclusion rules.
 * Row ordinals are returned to the caller and are not written to diagnostics.
 */
export interface ExcludedSourceRowsLambdaEvent extends ExcludedSourceRowsRequest {
  action: "excludedSourceRows";
  tableId?: number;
  stableId?: string;
}

export type DataTablesLambdaEvent =
  | DataTablesHandlerRequest
  | AuthoringCoverageLambdaEvent
  | ReplicateSpotChecksLambdaEvent
  | ExcludedSourceRowsLambdaEvent;

export interface DataTablesHandlerSuccess {
  uploadId: string;
  name?: string;
  joinColumn?: string;
  overlayJoinColumn?: string;
  rowCount?: number;
  parquetRemote?: string;
  columnStatsRemote?: string;
  sourceParquetRemote?: string;
  temporal?: unknown;
  organism?: unknown;
  coverageRemote?: string;
  derivedProductRevision?: number;
  derivedProductRemote?: string;
  taxonSourceRemote?: string;
}

export interface DataTablesHandlerResponse {
  success?: DataTablesHandlerSuccess;
  error?: string;
  errorDetails?: Record<string, unknown>;
}
