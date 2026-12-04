import { DownloadIcon, ReplyIcon } from "@heroicons/react/outline";
import * as Tooltip from "@radix-ui/react-tooltip";
import { useTranslation } from "react-i18next";
import { withHostedDownloadAuth } from "../../../dataLayers/tilesAuth";
import useCurrentProjectMetadata from "../../../useCurrentProjectMetadata";
import {
  parquetDownloadFilename,
  withDownloadParam,
} from "../../data/overlayDataTables/dataTableDownload";
import { useOriginalCsvAction } from "../../data/overlayDataTables/useOriginalCsvAction";
import { CHANGE_LOG_TOOLTIP_DELAY_MS } from "./FieldGroupListItemBase";

function openDownload(url: string, filename: string) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = "noopener noreferrer";
  anchor.target = "_blank";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
}

export default function DataTableReplacementVersionMenu({
  versionLabel,
  fromVersion,
  tableName,
  downloadUrl,
  sourceFilename,
  canRollback,
  onRollback,
  rollbackLoading,
}: {
  versionLabel: string;
  fromVersion: number;
  tableName: string;
  downloadUrl?: string;
  sourceFilename?: string;
  canRollback: boolean;
  onRollback: () => void;
  rollbackLoading: boolean;
}) {
  const { t } = useTranslation("admin:data");
  const { data: projectMeta, loading: projectLoading } =
    useCurrentProjectMetadata();
  const accessToken = projectMeta?.project?.mapAccessToken;

  const downloadFilename = parquetDownloadFilename(tableName, fromVersion);
  const csvAction = useOriginalCsvAction(
    downloadUrl,
    sourceFilename,
    accessToken,
    !projectLoading
  );
  const authedDownload = (url: string, filename: string) => {
    const withDownload = withDownloadParam(url, filename);
    return withHostedDownloadAuth(withDownload, accessToken) || withDownload;
  };

  return (
    <Tooltip.Root delayDuration={CHANGE_LOG_TOOLTIP_DELAY_MS}>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          className="inline-flex max-w-full cursor-help items-center gap-1 align-baseline text-sm font-medium leading-5 text-blue-600 underline decoration-blue-400 decoration-dotted underline-offset-4 hover:text-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 data-[state=open]:text-blue-700"
        >
          <span className="min-w-0 font-mono">{versionLabel}</span>
        </button>
      </Tooltip.Trigger>
      <Tooltip.Content
        align="start"
        side="top"
        sideOffset={6}
        collisionPadding={8}
        className="change-log-details-tooltip change-log-data-table-version-menu z-[999999]"
      >
        <div className="px-2.5 py-1.5 text-xs font-medium text-gray-500">
          {t("Version {{version}}", { version: fromVersion })}
        </div>
        <div className="my-0.5 h-px bg-gray-100" />
        {downloadUrl ? (
          csvAction.href ? (
            <button
              type="button"
              onClick={() => {
                if (csvAction.href && sourceFilename) {
                  openDownload(csvAction.href, sourceFilename);
                }
              }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-gray-700 transition hover:bg-gray-50"
            >
              <DownloadIcon
                className="h-4 w-4 shrink-0 text-gray-400"
                aria-hidden
              />
              <span>{t("Download CSV")}</span>
            </button>
          ) : (
            <button
              type="button"
              aria-disabled="true"
              onClick={() => csvAction.onUnavailable()}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-gray-400 transition hover:bg-gray-50"
            >
              <DownloadIcon
                className="h-4 w-4 shrink-0 text-gray-300"
                aria-hidden
              />
              <span>{t("Download CSV")}</span>
            </button>
          )
        ) : null}
        {downloadUrl ? (
          <button
            type="button"
            onClick={() => {
              openDownload(
                authedDownload(downloadUrl, downloadFilename),
                downloadFilename
              );
            }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-gray-700 transition hover:bg-gray-50"
          >
            <DownloadIcon
              className="h-4 w-4 shrink-0 text-gray-400"
              aria-hidden
            />
            <span>{t("Download parquet")}</span>
          </button>
        ) : null}
        {canRollback ? (
          <button
            type="button"
            disabled={rollbackLoading}
            onClick={onRollback}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-gray-700 transition hover:bg-indigo-50 hover:text-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <ReplyIcon
              className="h-4 w-4 shrink-0 text-indigo-500"
              aria-hidden
            />
            <span>{t("Rollback to previous version")}</span>
          </button>
        ) : null}
      </Tooltip.Content>
    </Tooltip.Root>
  );
}
