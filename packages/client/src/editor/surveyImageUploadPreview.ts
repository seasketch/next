/* eslint-disable i18next/no-literal-string */
import { SurveyImageUploadMessages } from "./useSurveyImageUploadMessages";

export type SurveyImageUploadPreview = {
  dom: HTMLElement;
  /** Fraction of bytes sent, or null while there is nothing to measure. */
  showProgress: (fraction: number | null) => void;
  showError: (message: string, onRetry?: () => void) => void;
  destroy: () => void;
};

// pathLength lets the stroke dash be expressed directly as a percentage.
const PROGRESS_RING = `
  <svg viewBox="0 0 48 48" aria-hidden="true">
    <circle cx="24" cy="24" r="21" pathLength="100" />
    <circle cx="24" cy="24" r="21" pathLength="100" class="value" />
  </svg>`;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = ""
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

/**
 * Stand-in for a survey image while it uploads. The local file is laid out by
 * the same rules as the finished image, so text does not move when it is
 * swapped for the hosted copy.
 */
export function createSurveyImageUploadPreview(
  file: File,
  {
    messages,
    dismissLabel,
    onDismiss,
  }: {
    messages: SurveyImageUploadMessages;
    dismissLabel: string;
    onDismiss: () => void;
  }
): SurveyImageUploadPreview {
  const dom = element("span", "survey-image-upload");
  const frame = element("span", "survey-image-upload-frame");
  const clip = element("span", "survey-image-upload-clip");
  const image = element("img", "");
  const url = URL.createObjectURL(file);
  image.alt = "";
  image.draggable = false;
  // Formats this browser cannot decode fall back to an empty box.
  image.onerror = () => {
    image.remove();
    clip.classList.add("no-preview");
  };
  image.src = url;
  clip.append(image);

  const progress = element("span", "survey-image-upload-progress");
  progress.innerHTML = PROGRESS_RING;
  progress.setAttribute("role", "progressbar");
  progress.setAttribute("aria-label", messages.uploading(file.name));
  const ring = progress.querySelector<SVGElement>(".value")!;
  const percent = element("span", "percent");
  progress.append(percent);

  const cancel = element("button", "survey-image-upload-cancel", "×");
  cancel.type = "button";
  cancel.title = messages.cancelUpload;
  cancel.setAttribute("aria-label", messages.cancelUpload);
  cancel.onclick = onDismiss;

  frame.append(clip, progress, cancel);
  dom.append(frame);

  let error: HTMLElement | undefined;

  function showProgress(fraction: number | null) {
    error?.remove();
    dom.classList.remove("failed");
    dom.classList.toggle("indeterminate", fraction === null);
    if (fraction === null) {
      percent.textContent = "";
      ring.style.strokeDasharray = "";
      progress.removeAttribute("aria-valuenow");
    } else {
      const value = Math.round(fraction * 100);
      percent.textContent = `${value}%`;
      ring.style.strokeDasharray = `${value} 100`;
      progress.setAttribute("aria-valuenow", String(value));
    }
  }

  function showError(message: string, onRetry?: () => void) {
    error?.remove();
    dom.classList.add("failed");
    error = element("span", "survey-image-upload-error");
    error.setAttribute("role", "alert");
    error.append(element("span", "message", message));
    if (onRetry) {
      const retry = element("button", "retry", messages.tryAgain);
      retry.type = "button";
      retry.onclick = onRetry;
      error.append(retry);
    }
    const dismiss = element("button", "dismiss", dismissLabel);
    dismiss.type = "button";
    dismiss.onclick = onDismiss;
    error.append(dismiss);
    dom.append(error);
    // A drop can land below what is on screen, after an existing image.
    error.scrollIntoView?.({ block: "nearest" });
  }

  showProgress(null);
  return {
    dom,
    showProgress,
    showError,
    destroy: () => URL.revokeObjectURL(url),
  };
}
