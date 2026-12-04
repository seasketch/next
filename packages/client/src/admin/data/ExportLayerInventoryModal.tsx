import { useState } from "react";
import { useAuth0 } from "@auth0/auth0-react";
import { Trans, useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import Modal from "../../components/Modal";
import { useGlobalErrorHandler } from "../../components/GlobalErrorHandler";
import getSlug from "../../getSlug";
import { downloadLayerSpreadsheet } from "./downloadLayerSpreadsheet";

export default function ExportLayerInventoryModal({
  onRequestClose,
}: {
  onRequestClose: () => void;
}) {
  const { t } = useTranslation("admin:data");
  const { getAccessTokenSilently } = useAuth0();
  const onError = useGlobalErrorHandler();
  const [exporting, setExporting] = useState(false);
  const slug = getSlug();

  const onDownload = async () => {
    if (exporting) {
      return;
    }
    setExporting(true);
    try {
      const token = await getAccessTokenSilently({
        authorizationParams: {
          audience: process.env.REACT_APP_AUTH0_AUDIENCE,
          scope: process.env.REACT_APP_AUTH0_SCOPE,
        },
      });
      if (!token) {
        throw new Error("missing-token");
      }
      await downloadLayerSpreadsheet(slug, token);
    } catch (error) {
      onError(
        new Error(
          error instanceof Error && error.message
            ? `${t("Could not export the layer inventory")} (${error.message})`
            : t("Could not export the layer inventory")
        )
      );
    } finally {
      setExporting(false);
    }
  };

  return (
    <Modal
      title={t("Export layer inventory CSV")}
      onRequestClose={onRequestClose}
      bodyClassName="px-6 pt-0 pb-2"
      footer={[
        {
          label: t("Close"),
          variant: "secondary",
          disabled: exporting,
          onClick: onRequestClose,
        },
        {
          label: t("Download"),
          variant: "primary",
          loading: exporting,
          disabled: exporting,
          onClick: () => {
            void onDownload();
          },
        },
      ]}
    >
      <div className="space-y-3 text-sm text-gray-700">
        <p>
          <Trans ns="admin:data">
            The layer inventory contains information about all layers in the
            Draft overlay list, including layer IDs, metadata, data types, and
            links to further information on each layer.
          </Trans>
        </p>
        <p>
          <Trans ns="admin:data">
            Linked resources may require an API key to access. These keys can be
            created from the{" "}
            <Link
              className="text-primary-500 underline"
              to={`/${slug}/admin#api-keys`}
              onClick={onRequestClose}
            >
              project settings screen
            </Link>
            , and added to each URL by appending{" "}
            <code className="px-1 py-0.5 rounded bg-gray-100 text-gray-900 font-mono text-xs">
              ?api_key=abc123
            </code>
            .
          </Trans>
        </p>
      </div>
    </Modal>
  );
}
