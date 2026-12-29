/* eslint-disable i18next/no-literal-string */
import {
  EditorState,
  Plugin,
  PluginKey,
  Selection,
  Transaction,
} from "prosemirror-state";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";
import { createSurveyImageUploadPreview } from "./surveyImageUploadPreview";
import { SurveyImageUploadMessages } from "./useSurveyImageUploadMessages";

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;

/** Images at or under this size stay inline as data URIs. Larger files upload. */
export const SURVEY_INLINE_IMAGE_MAX_BYTES = 8 * 1024;

/** Matches the About page / Cloudflare Images upload limit. */
export const SURVEY_IMAGE_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

/** Types the API will issue a Cloudflare Images upload URL for. */
const UPLOADABLE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/svg+xml",
];

export const surveyImageDropPluginKey = new PluginKey<DecorationSet>(
  "surveyImageDropPlugin"
);

export type SurveyImageUploadFn = (
  file: File,
  options?: {
    /** Fraction of bytes sent, or null once sent and awaiting a response. */
    onProgress?: (fraction: number | null) => void;
    signal?: AbortSignal;
  }
) => Promise<string>;

export type SurveyImageDropOptions = {
  uploadFile?: SurveyImageUploadFn;
  getMessages: () => SurveyImageUploadMessages;
};

export function isImageFile(file: File): boolean {
  if (file.type && file.type.startsWith("image/")) {
    return true;
  }
  return IMAGE_EXTENSION.test(file.name);
}

export function imageFilesFromList(
  files: FileList | File[] | null | undefined
): File[] {
  if (!files) {
    return [];
  }
  return Array.from(files).filter(isImageFile);
}

export function shouldInlineSurveyImage(file: File): boolean {
  return file.size <= SURVEY_INLINE_IMAGE_MAX_BYTES;
}

export function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("Failed to read image"));
      }
    };
    reader.onerror = () => {
      reject(reader.error || new Error("Failed to read image"));
    };
    reader.readAsDataURL(file);
  });
}

type InsertTarget =
  | { kind: "inline"; pos: number }
  | { kind: "paragraph"; pos: number };

/**
 * Find a document position that can hold an inline image. Question headings
 * only allow text, so a drop there lands in the following block or a new
 * paragraph after the heading.
 */
export function findImageInsertTarget(
  state: EditorState,
  pos: number
): InsertTarget | null {
  const imageType = state.schema.nodes.image;
  const paragraphType = state.schema.nodes.paragraph;
  if (!imageType) {
    return null;
  }

  const clamped = Math.max(0, Math.min(pos, state.doc.content.size));
  const $pos = state.doc.resolve(clamped);

  if (
    $pos.parent.inlineContent &&
    $pos.parent.canReplaceWith($pos.index(), $pos.index(), imageType)
  ) {
    return { kind: "inline", pos: $pos.pos };
  }

  if ($pos.depth >= 1) {
    const after = $pos.after(1);
    if (after < state.doc.content.size) {
      const $after = state.doc.resolve(after);
      const next = $after.nodeAfter;
      if (next && next.isTextblock && next.inlineContent) {
        const start = after + 1;
        const $start = state.doc.resolve(start);
        if (
          $start.parent.canReplaceWith(
            $start.index(),
            $start.index(),
            imageType
          )
        ) {
          return { kind: "inline", pos: start };
        }
      }
    }
    if (paragraphType) {
      return { kind: "paragraph", pos: after };
    }
  }

  return null;
}

/**
 * Inserts an image at a position from `findImageInsertTarget`, and returns the
 * position following it.
 */
function insertImage(
  tr: Transaction,
  pos: number,
  attrs: { src: string; alt: string | null }
): number {
  const { image, paragraph } = tr.doc.type.schema.nodes;
  const node = image.create(attrs);
  const inline = tr.doc.resolve(pos).parent.inlineContent;
  const inserted = inline ? node : paragraph.create(null, node);
  tr.insert(pos, inserted);
  return pos + inserted.nodeSize;
}

/** Decorations belonging to an upload share its `uploadId`. */
type UploadAction = { remove?: number[]; add?: Decoration[] };

function findUploads(set: DecorationSet, match: (uploadId: number) => boolean) {
  return set.find(undefined, undefined, (spec) => match(spec.uploadId));
}

function uploadWidget(uploadId: number, pos: number, dom: Node, side: number) {
  return Decoration.widget(pos, dom, {
    uploadId,
    dom,
    side,
    key: `survey-image-upload-${uploadId}`,
    stopEvent: () => true,
    ignoreSelection: true,
  });
}

/** Problems that uploading the same file again cannot fix. */
function rejectionMessage(file: File, messages: SurveyImageUploadMessages) {
  if (file.size >= SURVEY_IMAGE_UPLOAD_MAX_BYTES) {
    return messages.tooLarge((file.size / 1024 / 1024).toFixed(1));
  }
  if (!UPLOADABLE_TYPES.includes(file.type)) {
    return messages.unsupportedFormat;
  }
  return null;
}

/** Browsers word failed requests differently, for both axios and fetch. */
function isConnectionError(error: unknown) {
  return (
    !navigator.onLine ||
    /network ?error|failed to fetch|load failed/i.test(String(error))
  );
}

let uploadCounter = 0;

/**
 * Shows a local preview of `file` at `pos` until it is stored, then swaps in
 * the real image. The preview is a decoration, so it is never saved with the
 * survey, and it follows its place in the document if the author keeps typing.
 */
async function uploadImage(
  view: EditorView,
  file: File,
  pos: number,
  replace = false
): Promise<void> {
  const spec = surveyImageDropPluginKey.get(view.state)!.spec;
  const { uploadFile, getMessages }: SurveyImageDropOptions = spec.options;
  const cancelCallbacks: Set<() => void> = spec.cancelCallbacks;
  const messages = getMessages();
  const uploadId = ++uploadCounter;
  const isSmall = shouldInlineSurveyImage(file);
  let controller = new AbortController();

  const preview = createSurveyImageUploadPreview(file, {
    messages,
    dismissLabel: replace ? messages.keepOriginal : messages.remove,
    onDismiss: () => {
      cancel();
      finish();
      view.focus();
    },
  });

  function cancel() {
    controller.abort();
    cancelCallbacks.delete(cancel);
    preview.destroy();
  }

  function finish(src?: string) {
    const set = surveyImageDropPluginKey.getState(view.state)!;
    const decorations = findUploads(set, (id) => id === uploadId);
    const action: UploadAction = { remove: [uploadId] };
    const tr = view.state.tr;
    // Nothing is left to find if the surrounding text was deleted.
    if (src && replace) {
      const original = decorations.find((d) => d.to > d.from);
      const node = original && tr.doc.nodeAt(original.from);
      if (original && node) {
        tr.setNodeMarkup(original.from, undefined, { ...node.attrs, src });
      }
    } else if (src && decorations.length) {
      const at = decorations[0].from;
      const alt = file.name.replace(/\.[^.]+$/, "") || null;
      const end = insertImage(tr, at, { src, alt });
      // Files dropped together share a position. Keep the ones that come later
      // in the drop after this one, whichever order they finish in.
      const later = set.find(
        at,
        at,
        (s) => s.uploadId > uploadId && s.side < 0
      );
      action.remove!.push(...later.map((d) => d.spec.uploadId));
      action.add = later.map((d) =>
        uploadWidget(d.spec.uploadId, end, d.spec.dom, d.spec.side)
      );
    }
    view.dispatch(tr.setMeta(surveyImageDropPluginKey, action));
  }

  async function run() {
    const rejection = !isSmall && rejectionMessage(file, messages);
    if (rejection) {
      preview.showError(rejection);
      return;
    }
    controller = new AbortController();
    const { signal } = controller;
    preview.showProgress(null);
    try {
      if (!isSmall && !uploadFile) {
        throw new Error("Image upload is unavailable");
      }
      const src = isSmall
        ? await readFileAsDataURL(file)
        : await uploadFile!(file, { signal, onProgress: preview.showProgress });
      if (!signal.aborted) {
        finish(src);
        cancel();
      }
    } catch (e) {
      if (!signal.aborted) {
        console.error(e);
        preview.showError(
          isConnectionError(e) ? messages.offline : messages.failed,
          run
        );
      }
    }
  }

  cancelCallbacks.add(cancel);
  const add = [uploadWidget(uploadId, pos, preview.dom, replace ? 1 : -1)];
  const tr = view.state.tr;
  if (replace) {
    add.push(
      Decoration.node(pos, pos + 1, { style: "display: none" }, { uploadId })
    );
    // Deselecting the hidden image also closes its toolbar.
    tr.setSelection(Selection.near(tr.doc.resolve(pos + 1)));
  }
  view.dispatch(tr.setMeta(surveyImageDropPluginKey, { add }));
  await run();
}

export async function insertImageFiles(
  view: EditorView,
  files: File[],
  pos: number
): Promise<void> {
  const target = findImageInsertTarget(view.state, pos);
  if (target) {
    await Promise.all(files.map((f) => uploadImage(view, f, target.pos)));
  }
}

/** Swaps the source of the image at `pos`, keeping its other attributes. */
export function replaceSurveyImage(view: EditorView, file: File, pos: number) {
  return uploadImage(view, file, pos, true);
}

function clipboardHasTextOrHtml(clipboardData: DataTransfer): boolean {
  const types = Array.from(clipboardData.types || []);
  return types.includes("text/html") || types.includes("text/plain");
}

/**
 * Chrome does not insert dropped image files into contentEditable, while
 * Firefox does. This plugin handles those files in both browsers: small
 * images stay inline as data URIs, and larger images upload through the
 * provided Cloudflare Images uploader. Existing image nodes, including
 * data URIs already stored in survey documents, are left unchanged.
 */
export default function surveyImageDropPlugin(
  options: SurveyImageDropOptions
): Plugin<DecorationSet> {
  const cancelCallbacks = new Set<() => void>();
  return new Plugin<DecorationSet>({
    key: surveyImageDropPluginKey,
    options,
    cancelCallbacks,
    view: () => ({
      destroy: () => cancelCallbacks.forEach((cancel) => cancel()),
    }),
    state: {
      init() {
        return DecorationSet.empty;
      },
      apply(tr, set) {
        set = set.map(tr.mapping, tr.doc);
        const action: UploadAction | undefined = tr.getMeta(
          surveyImageDropPluginKey
        );
        if (action?.remove) {
          set = set.remove(
            findUploads(set, (id) => action.remove!.includes(id))
          );
        }
        return action?.add ? set.add(tr.doc, action.add) : set;
      },
    },
    props: {
      decorations(state) {
        return surveyImageDropPluginKey.getState(state);
      },
      handleDrop(view, event, _slice, moved) {
        // In-editor drags of an existing image, including legacy Firefox
        // data URIs, can also put a file on the dataTransfer. Leave those
        // to ProseMirror so the stored src is moved rather than re-inserted.
        if (moved || view.dragging) {
          return false;
        }
        const dropped = event as DragEvent;
        const files = imageFilesFromList(dropped.dataTransfer?.files);
        if (files.length === 0) {
          return false;
        }
        dropped.preventDefault();
        const coords = view.posAtCoords({
          left: dropped.clientX,
          top: dropped.clientY,
        });
        const pos = coords ? coords.pos : view.state.selection.from;
        void insertImageFiles(view, files, pos);
        return true;
      },
      handlePaste(view, event) {
        const clipboardData = event.clipboardData;
        if (!clipboardData) {
          return false;
        }
        if (clipboardHasTextOrHtml(clipboardData)) {
          return false;
        }
        const files = imageFilesFromList(clipboardData.files);
        if (files.length === 0) {
          return false;
        }
        event.preventDefault();
        void insertImageFiles(view, files, view.state.selection.from);
        return true;
      },
    },
  });
}
