import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import useDialog from "../../../components/useDialog";
import { withHostedDownloadAuth } from "../../../dataLayers/tilesAuth";
import {
  sourceCsvUrlFromParquetUrl,
  withDownloadParam,
} from "./dataTableDownload";

export type OriginalCsvAvailability =
  | "checking"
  | "available"
  | "missing"
  | "unknown";

/**
 * HEAD the stored original CSV. `undefined` means the caller is not ready
 * (project auth is still loading) and the action stays inert. `null` means
 * there is no original-file URL. 404 means the upload predates keeping that
 * file. Other failures stay unknown so we do not claim the file is gone.
 */
export function useOriginalCsvAvailability(
  url: string | null | undefined
): OriginalCsvAvailability {
  const [status, setStatus] = useState<OriginalCsvAvailability>(
    url ? "checking" : url === undefined ? "checking" : "missing"
  );

  useEffect(() => {
    if (url === undefined) {
      setStatus("checking");
      return;
    }
    if (!url) {
      setStatus("missing");
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    setStatus("checking");
    fetch(url, { method: "HEAD", signal: controller.signal })
      .then((response) => {
        if (cancelled) return;
        if (response.ok) {
          setStatus("available");
        } else if (response.status === 404) {
          setStatus("missing");
        } else {
          setStatus("unknown");
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setStatus("unknown");
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [url]);

  return status;
}

export function useOriginalCsvAction(
  parquetUrl: string | null | undefined,
  filename: string | null | undefined,
  accessToken: string | null | undefined,
  ready: boolean
) {
  const { t } = useTranslation("admin:data");
  const { alert } = useDialog();
  const sourceUrl =
    parquetUrl && filename
      ? sourceCsvUrlFromParquetUrl(parquetUrl, filename)
      : null;
  const checkUrl = !ready
    ? undefined
    : sourceUrl
      ? withHostedDownloadAuth(sourceUrl, accessToken) || sourceUrl
      : null;
  const status = useOriginalCsvAvailability(checkUrl);
  const href =
    status === "available" && sourceUrl && filename
      ? withHostedDownloadAuth(
          withDownloadParam(sourceUrl, filename),
          accessToken
        ) || withDownloadParam(sourceUrl, filename)
      : null;

  const onUnavailable = () => {
    if (status === "checking") return;
    if (status === "unknown") {
      void alert(t("Original CSV could not be checked"), {
        description: t(
          "SeaSketch could not tell whether the original CSV is stored. Try again in a moment."
        ),
      });
      return;
    }
    void alert(t("Original CSV is not available"), {
      description: t(
        "This table was uploaded before SeaSketch started keeping the original CSV. There is no file to download. The parquet file is still available."
      ),
    });
  };

  return { status, href, onUnavailable };
}
