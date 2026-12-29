/* eslint-disable i18next/no-literal-string */
import { Schema } from "prosemirror-model";
import { EditorState, Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet, EditorView } from "prosemirror-view";

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;

/** Images at or under this size stay inline as data URIs. Larger files upload. */
export const SURVEY_INLINE_IMAGE_MAX_BYTES = 8 * 1024;

/** Matches the About page / Cloudflare Images upload limit. */
export const SURVEY_IMAGE_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

export const surveyImageDropPluginKey = new PluginKey("surveyImageDropPlugin");

export type SurveyImageUploadFn = (file: File) => Promise<string>;

export type SurveyImageDropOptions = {
  schema?: Schema;
  uploadFile?: SurveyImageUploadFn;
  onError?: (error: Error) => void;
  inlineMaxBytes?: number;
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

export function shouldInlineSurveyImage(
  file: File,
  inlineMaxBytes: number = SURVEY_INLINE_IMAGE_MAX_BYTES
): boolean {
  return file.size <= inlineMaxBytes;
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
          $start.parent.canReplaceWith($start.index(), $start.index(), imageType)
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

export function insertImageSrc(
  view: EditorView,
  src: string,
  alt: string,
  pos: number
): boolean {
  if (view.isDestroyed) {
    return false;
  }
  const imageType = view.state.schema.nodes.image;
  const paragraphType = view.state.schema.nodes.paragraph;
  if (!imageType) {
    return false;
  }

  const target = findImageInsertTarget(view.state, pos);
  if (!target) {
    return false;
  }

  const image = imageType.create({
    src,
    alt: alt || null,
    title: null,
  });

  if (target.kind === "inline") {
    view.dispatch(view.state.tr.insert(target.pos, image));
    return true;
  }

  if (!paragraphType) {
    return false;
  }
  const paragraph = paragraphType.create(null, image);
  view.dispatch(view.state.tr.insert(target.pos, paragraph));
  return true;
}

/** @deprecated Use insertImageSrc. Kept for existing tests. */
export const insertImageDataURL = insertImageSrc;

let placeholderCounter = 0;

function addPlaceholder(view: EditorView, pos: number, id: string) {
  if (view.isDestroyed) {
    return;
  }
  view.dispatch(
    view.state.tr.setMeta(surveyImageDropPluginKey, {
      type: "add",
      pos,
      id,
    })
  );
}

function removePlaceholder(view: EditorView, id: string) {
  if (view.isDestroyed) {
    return;
  }
  view.dispatch(
    view.state.tr.setMeta(surveyImageDropPluginKey, {
      type: "remove",
      id,
    })
  );
}

async function resolveImageSrc(
  file: File,
  options: SurveyImageDropOptions
): Promise<string> {
  const inlineMaxBytes =
    options.inlineMaxBytes ?? SURVEY_INLINE_IMAGE_MAX_BYTES;
  if (shouldInlineSurveyImage(file, inlineMaxBytes)) {
    return readFileAsDataURL(file);
  }
  if (file.size > SURVEY_IMAGE_UPLOAD_MAX_BYTES) {
    throw new Error("File must be less than 10MB");
  }
  if (!options.uploadFile) {
    throw new Error("Image upload is unavailable");
  }
  return options.uploadFile(file);
}

export async function insertImageFiles(
  view: EditorView,
  files: File[],
  pos: number,
  options: SurveyImageDropOptions = {}
): Promise<void> {
  let insertPos = pos;
  for (const file of files) {
    const inline = shouldInlineSurveyImage(
      file,
      options.inlineMaxBytes ?? SURVEY_INLINE_IMAGE_MAX_BYTES
    );
    const placeholderId = inline
      ? null
      : `survey-img-upload-${++placeholderCounter}`;
    try {
      if (placeholderId) {
        addPlaceholder(view, insertPos, placeholderId);
      }
      const src = await resolveImageSrc(file, options);
      if (placeholderId) {
        removePlaceholder(view, placeholderId);
      }
      const alt = file.name.replace(/\.[^.]+$/, "");
      const inserted = insertImageSrc(view, src, alt, insertPos);
      if (inserted) {
        insertPos = Math.min(insertPos + 1, view.state.doc.content.size);
      }
    } catch (e) {
      if (placeholderId) {
        removePlaceholder(view, placeholderId);
      }
      options.onError?.(e instanceof Error ? e : new Error(String(e)));
    }
  }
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
  schemaOrOptions?: Schema | SurveyImageDropOptions
): Plugin {
  const options: SurveyImageDropOptions =
    schemaOrOptions && "nodes" in schemaOrOptions
      ? { schema: schemaOrOptions }
      : schemaOrOptions || {};

  return new Plugin({
    key: surveyImageDropPluginKey,
    state: {
      init() {
        return DecorationSet.empty;
      },
      apply(tr, set) {
        set = set.map(tr.mapping, tr.doc);
        const action = tr.getMeta(surveyImageDropPluginKey);
        if (action?.type === "add") {
          const widget = Decoration.widget(
            action.pos,
            () => {
              const placeholder = document.createElement("div");
              placeholder.className = "survey-image-placeholder";
              placeholder.style.cssText =
                "display: flex; align-items: center; justify-content: center; " +
                "padding: 1.5em; margin: 0.5em 0; " +
                "border: 2px dashed #d1d5db; border-radius: 0.5rem; " +
                "background: #f9fafb; color: #6b7280; font-size: 0.875rem;";
              placeholder.textContent = "Uploading image…";
              return placeholder;
            },
            { id: action.id }
          );
          set = set.add(tr.doc, [widget]);
        } else if (action?.type === "remove") {
          const found = set.find(
            undefined,
            undefined,
            (spec) => spec.id === action.id
          );
          set = set.remove(found);
        }
        return set;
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
        if (options.schema && !options.schema.nodes.image) {
          return false;
        }
        dropped.preventDefault();
        const coords = view.posAtCoords({
          left: dropped.clientX,
          top: dropped.clientY,
        });
        const pos = coords ? coords.pos : view.state.selection.from;
        void insertImageFiles(view, files, pos, options);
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
        void insertImageFiles(view, files, view.state.selection.from, options);
        return true;
      },
    },
  });
}
