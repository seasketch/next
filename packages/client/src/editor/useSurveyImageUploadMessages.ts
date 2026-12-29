import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";

export type SurveyImageUploadMessages = {
  uploading: (filename: string) => string;
  cancelUpload: string;
  tryAgain: string;
  remove: string;
  keepOriginal: string;
  tooLarge: (megabytes: string) => string;
  unsupportedFormat: string;
  offline: string;
  failed: string;
};

/**
 * Returns a getter with a stable identity, so that translations loading or
 * changing does not recreate the editor and drop uploads in progress.
 */
export default function useSurveyImageUploadMessages() {
  const { t } = useTranslation("admin:surveys");
  const messages: SurveyImageUploadMessages = {
    uploading: (filename) => t("Uploading {{filename}}", { filename }),
    cancelUpload: t("Cancel upload"),
    tryAgain: t("Try again"),
    remove: t("Remove"),
    keepOriginal: t("Keep original image"),
    tooLarge: (megabytes) =>
      t(
        "This image is {{megabytes}} MB. Choose one that is smaller than 10 MB.",
        { megabytes }
      ),
    unsupportedFormat: t(
      "This image format isn't supported. Use a JPEG, PNG, GIF, WebP, or SVG file."
    ),
    offline: t(
      "The image couldn't be uploaded. Check your internet connection and try again."
    ),
    failed: t("Something went wrong and the image couldn't be uploaded."),
  };
  const ref = useRef(messages);
  ref.current = messages;
  return useCallback(() => ref.current, []);
}
