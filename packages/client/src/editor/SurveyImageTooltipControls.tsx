import { useCallback, useRef, useState } from "react";
import { Node } from "prosemirror-model";
import { EditorView } from "prosemirror-view";
import { NodeSelection } from "prosemirror-state";
import * as Popover from "@radix-ui/react-popover";
import { useTranslation } from "react-i18next";
import { TooltipPopoverContent } from "./TooltipMenu";
import {
  shouldInlineSurveyImage,
  readFileAsDataURL,
  SURVEY_IMAGE_UPLOAD_MAX_BYTES,
  SurveyImageUploadFn,
} from "./surveyImageDropPlugin";

type SurveyImageTooltipControlsProps = {
  node: Node;
  pos: number;
  view: EditorView;
  uploadFile?: SurveyImageUploadFn;
  onError?: (error: Error) => void;
};

export default function SurveyImageTooltipControls({
  node,
  pos,
  view,
  uploadFile,
  onError,
}: SurveyImageTooltipControlsProps) {
  const { t } = useTranslation("admin:surveys");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [altPopoverOpen, setAltPopoverOpen] = useState(false);
  const [altValue, setAltValue] = useState("");

  const updateAttrs = useCallback(
    (attrs: Record<string, string | null>) => {
      const tr = view.state.tr.setNodeMarkup(pos, undefined, {
        ...node.attrs,
        ...attrs,
      });
      const updatedNode = tr.doc.nodeAt(pos);
      if (updatedNode) {
        tr.setSelection(NodeSelection.create(tr.doc, pos));
      }
      view.dispatch(tr);
    },
    [view, pos, node.attrs]
  );

  const handleReplace = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileSelected = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) {
        return;
      }
      setUploading(true);
      try {
        let src: string;
        if (shouldInlineSurveyImage(file)) {
          src = await readFileAsDataURL(file);
        } else if (file.size > SURVEY_IMAGE_UPLOAD_MAX_BYTES) {
          throw new Error(t("File must be less than 10MB"));
        } else if (!uploadFile) {
          throw new Error(t("Image upload is unavailable"));
        } else {
          src = await uploadFile(file);
        }
        updateAttrs({ src });
      } catch (err) {
        onError?.(err instanceof Error ? err : new Error(String(err)));
      } finally {
        setUploading(false);
        if (fileInputRef.current) {
          fileInputRef.current.value = "";
        }
      }
    },
    [onError, t, updateAttrs, uploadFile]
  );

  const handleApplyAlt = useCallback(() => {
    updateAttrs({ alt: altValue });
    setAltPopoverOpen(false);
  }, [altValue, updateAttrs]);

  const handleRemove = useCallback(() => {
    const tr = view.state.tr.delete(pos, pos + node.nodeSize);
    view.dispatch(tr);
    view.focus();
  }, [node.nodeSize, pos, view]);

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFileSelected}
      />

      <button
        type="button"
        className="h-6 bg-transparent text-gray-900 text-sm px-1 border-none rounded inline-flex items-center gap-1 hover:bg-gray-100 focus:outline-none whitespace-nowrap"
        onClick={handleReplace}
        disabled={uploading}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        {uploading ? t("Uploading…") : t("Replace image")}
      </button>

      <div className="h-4 w-px bg-gray-200 mx-0.5" />

      <Popover.Root
        open={altPopoverOpen}
        onOpenChange={(open) => {
          setAltPopoverOpen(open);
          if (open) {
            setAltValue(node.attrs.alt || "");
          }
        }}
      >
        <Popover.Trigger asChild>
          <button
            type="button"
            className="h-6 bg-transparent text-gray-900 text-sm px-1 border-none rounded inline-flex items-center gap-1 hover:bg-gray-100 focus:outline-none whitespace-nowrap data-[state=open]:bg-gray-100"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            {t("Alt text")}
          </button>
        </Popover.Trigger>
        <TooltipPopoverContent side="top" sideOffset={6}>
          <div className="w-64" onMouseDown={(e) => e.stopPropagation()}>
            <label className="block text-[11px] text-gray-500 mb-1">
              {t("Alt text (describes the image for accessibility)")}
            </label>
            <div className="flex items-center gap-1">
              <input
                type="text"
                value={altValue}
                onChange={(e) => setAltValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleApplyAlt();
                  }
                }}
                className="flex-1 rounded border border-gray-300 px-2 py-0.5 text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
                placeholder={t("Describe this image…")}
              />
              <button
                type="button"
                className="text-xs px-2 py-1 rounded bg-blue-600 text-white hover:bg-blue-700"
                onClick={handleApplyAlt}
              >
                {t("Apply")}
              </button>
            </div>
          </div>
        </TooltipPopoverContent>
      </Popover.Root>

      <div className="h-4 w-px bg-gray-200 mx-0.5" />

      <button
        type="button"
        className="h-6 bg-transparent text-gray-900 text-sm px-1 border-none rounded inline-flex items-center gap-1 hover:bg-gray-100 focus:outline-none whitespace-nowrap"
        onClick={handleRemove}
        onMouseDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        {t("Remove image")}
      </button>
    </>
  );
}
