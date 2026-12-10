import bytes from "bytes";
import {
  DataSourceTypes,
  DataUploadOutputType,
  FullAdminSourceFragment,
  useLayerTotalQuotaUsedQuery,
} from "../../../generated/graphql";
import { SettingsDLListItem } from "../../SettingsDefinitionList";
import { InfoCircledIcon } from "@radix-ui/react-icons";
import * as Tooltip from "@radix-ui/react-tooltip";
import { useTranslation } from "react-i18next";
import "./TooltipContent.css";
import { humanizeOutputType } from "../QuotaUsageTreemap";
import { isRasterInfo } from "@seasketch/geostats-types";
import slugify from "slugify";
import useCurrentProjectMetadata from "../../../useCurrentProjectMetadata";
import { withHostedDownloadAuth } from "../../../dataLayers/tilesAuth";

function filenameFromUrl(url: string): string {
  try {
    const path = new URL(url).pathname;
    const segment = path.split("/").filter(Boolean).pop();
    return segment || "download";
  } catch {
    return "download";
  }
}

async function downloadWithFilename(url: string, filename: string) {
  try {
    const response = await fetch(url);
    const blob = await response.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    // Revoke after navigation so the download is not cut off in some browsers
    setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
  } catch {
    // CORS or network error: fall back to opening in new tab
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export default function HostedLayerInfo({
  source,
  readonly,
  layerId,
  version,
  layerName,
}: {
  source: Pick<
    FullAdminSourceFragment,
    | "type"
    | "url"
    | "originalSourceUrl"
    | "uploadedSourceFilename"
    | "hostingQuotaUsed"
    | "outputs"
    | "geostats"
  >;
  readonly?: boolean;
  layerId: number;
  version?: number;
  layerName: string;
}) {
  const { data } = useLayerTotalQuotaUsedQuery({
    variables: {
      id: layerId,
    },
  });
  const { t } = useTranslation("admin:data");
  const { data: projectMeta } = useCurrentProjectMetadata();
  const mapAccessToken = projectMeta?.project?.mapAccessToken;
  const authUrl = (url: string) =>
    withHostedDownloadAuth(url, mapAccessToken) || url;
  const original = (source.outputs || []).find((output) => output.isOriginal);
  const metadata = (source.outputs || []).find(
    (output) => output.type === DataUploadOutputType.Xmlmetadata
  );
  const metadataFormat =
    source.geostats &&
    !isRasterInfo(source.geostats) &&
    source.geostats.layers.length
      ? source.geostats.layers[0].metadata?.type
      : undefined;
  const metadataWasUpdated =
    metadata &&
    Math.abs(
      new Date(metadata.createdAt).getTime() -
        new Date(original?.createdAt || 0).getTime()
    ) > 1000;
  const isRasterLayer =
    source.geostats != null && isRasterInfo(source.geostats);

  return (
    <>
      {original && (
        <SettingsDLListItem
          term={"Uploaded File"}
          description={
            <div className="min-w-0 space-x-2 flex">
              <span className="truncate">
                <button
                  type="button"
                  className="text-primary-500 underline bg-transparent border-none p-0 cursor-pointer font-inherit text-left"
                  onClick={() =>
                    downloadWithFilename(
                      authUrl(original.url),
                      original.originalFilename || filenameFromUrl(original.url)
                    )
                  }
                >
                  {original.originalFilename || original.url}
                </button>
              </span>
              {original?.epsg && (
                <span className="text-sm text-gray-600 truncate">
                  {"EPSG:" + original.epsg}
                </span>
              )}
            </div>
          }
        />
      )}
      {!original &&
        !Boolean(source.outputs?.length) &&
        source.url &&
        source.type === DataSourceTypes.SeasketchVector && (
          <SettingsDLListItem
            term={"Legacy GeoJSON Source"}
            description={
              <div className="truncate">
                <button
                  type="button"
                  className="text-primary-500 underline bg-transparent border-none p-0 cursor-pointer font-inherit"
                  onClick={() =>
                    downloadWithFilename(
                      authUrl(source.url!),
                      slugify(layerName) + ".geojson.json"
                    )
                  }
                >
                  {slugify(layerName) + ".geojson.json"}
                </button>
              </div>
            }
          />
        )}

      {metadata && (
        <SettingsDLListItem
          term={"Metadata"}
          description={
            <div
              className={`truncate ${
                metadataWasUpdated ? "flex flex-col" : ""
              }`}
            >
              <span>
                <button
                  type="button"
                  className="text-primary-500 underline bg-transparent border-none p-0 cursor-pointer font-inherit text-left"
                  onClick={() =>
                    downloadWithFilename(
                      authUrl(metadata.url),
                      metadata.filename || filenameFromUrl(metadata.url)
                    )
                  }
                >
                  {metadata.filename || metadata.url}
                </button>{" "}
              </span>
              <span className="text-gray-500 w-full">
                {metadata.createdAt && metadataFormat
                  ? // eslint-disable-next-line i18next/no-literal-string
                    `${metadataFormat}${
                      metadataWasUpdated
                        ? ". Updated " +
                          new Date(metadata.createdAt).toLocaleString()
                        : ""
                    }`
                  : ""}
              </span>
            </div>
          }
        />
      )}
      <SettingsDLListItem
        term={"Quota Used"}
        description={
          <div className="flex items-center space-x-1">
            <span>{bytes(parseInt(source.hostingQuotaUsed || "0"))}</span>
            <Tooltip.Provider>
              <Tooltip.Root delayDuration={10}>
                <Tooltip.Trigger asChild>
                  <button className="IconButton">
                    <InfoCircledIcon />
                  </button>
                </Tooltip.Trigger>
                <Tooltip.Portal>
                  <Tooltip.Content
                    side="right"
                    className="TooltipContent"
                    sideOffset={5}
                  >
                    <div className="text-sm">
                      <h5 className="font-medium">{t("Assets")}</h5>
                      {(source.outputs || []).map((output) => {
                        const showEpsg =
                          isRasterLayer &&
                          output.epsg != null &&
                          Number.isFinite(output.epsg);
                        return (
                          <div
                            className="flex items-center justify-between gap-2"
                            key={output.id}
                          >
                            <span className="w-36 shrink-0">
                              {humanizeOutputType(output.type)}{" "}
                              {output.isOriginal
                                ? "(" + t("original") + ")"
                                : ""}
                              {output.isCustomUpload
                                ? "(" + t("custom") + ")"
                                : ""}
                            </span>
                            <span className="text-gray-500 text-right shrink-0">
                              {showEpsg ? (
                                <span className="mr-2 inline-flex items-center rounded-full border border-gray-200 bg-gray-100 px-2 py-0.5 text-[11px] font-medium tabular-nums leading-none text-gray-700">
                                  {
                                    // eslint-disable-next-line i18next/no-literal-string
                                    `EPSG:${output.epsg}`
                                  }
                                </span>
                              ) : null}
                              {bytes(parseInt(output.size), {
                                unitSeparator: " ",
                              })}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                    <Tooltip.Arrow className="TooltipArrow" />
                  </Tooltip.Content>
                </Tooltip.Portal>
              </Tooltip.Root>
            </Tooltip.Provider>
            {version &&
              version > 1 &&
              data?.dataLayer?.totalQuotaUsed &&
              data?.dataLayer?.totalQuotaUsed >
                (source.hostingQuotaUsed || 0) && (
                <span>
                  {" "}
                  /{" "}
                  {bytes(parseInt(data.dataLayer.totalQuotaUsed), {
                    unitSeparator: " ",
                  })}
                  {t(" for all versions")}
                </span>
              )}
          </div>
        }
      />
    </>
  );
}

export function humanizeSourceType(type: DataUploadOutputType) {
  switch (type) {
    case DataUploadOutputType.FlatGeobuf:
      return "FlatGeobuf";
    case DataUploadOutputType.GeoJson:
      return "GeoJSON";
    case DataUploadOutputType.GeoTiff:
      return "GeoTIFF";
    case DataUploadOutputType.Pmtiles:
      return "Map Tiles";
    case DataUploadOutputType.Png:
      return "PNG";
    case DataUploadOutputType.ZippedShapefile:
      return "Shapefile";
    case DataUploadOutputType.Csv:
      return "CSV";
    case DataUploadOutputType.GeoParquet:
      return "GeoParquet";
    case DataUploadOutputType.EsriJson:
      return "Esri JSON";
    default:
      return type;
  }
}
