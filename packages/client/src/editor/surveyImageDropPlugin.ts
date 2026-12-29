/* eslint-disable i18next/no-literal-string */
import { Schema } from "prosemirror-model";
import { EditorState, Plugin } from "prosemirror-state";
import { EditorView } from "prosemirror-view";

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|svg|bmp)$/i;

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

export function insertImageDataURL(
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

export async function insertImageFiles(
  view: EditorView,
  files: File[],
  pos: number
): Promise<void> {
  let insertPos = pos;
  for (const file of files) {
    try {
      const src = await readFileAsDataURL(file);
      const alt = file.name.replace(/\.[^.]+$/, "");
      const inserted = insertImageDataURL(view, src, alt, insertPos);
      if (inserted) {
        insertPos = Math.min(
          insertPos + 1,
          view.state.doc.content.size
        );
      }
    } catch {
      // Skip files the browser cannot read.
    }
  }
}

function clipboardHasTextOrHtml(clipboardData: DataTransfer): boolean {
  const types = Array.from(clipboardData.types || []);
  return types.includes("text/html") || types.includes("text/plain");
}

/**
 * Chrome does not insert dropped image files into contentEditable, while
 * Firefox does. Survey BodyEditor relies on that native path today, so this
 * plugin reads dropped/pasted image files and inserts them as data-URL images
 * to match the Firefox result.
 */
export default function surveyImageDropPlugin(schema?: Schema): Plugin {
  return new Plugin({
    props: {
      handleDrop(view, event) {
        const dropped = event as DragEvent;
        const files = imageFilesFromList(dropped.dataTransfer?.files);
        if (files.length === 0) {
          return false;
        }
        if (schema && !schema.nodes.image) {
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
        // Leave HTML/text pastes to ProseMirror so copied <img> markup still
        // parses through the schema.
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
