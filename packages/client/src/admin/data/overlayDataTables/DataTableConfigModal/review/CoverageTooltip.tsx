import { ReactNode, useEffect, useLayoutEffect } from "react";
import {
  autoUpdate,
  flip,
  offset,
  shift,
  useFloating,
  VirtualElement,
} from "@floating-ui/react";

/** One floating detail view per surface, not a tooltip instance per cell. */
export default function CoverageTooltip({
  anchor,
  children,
  id,
  onDismiss,
}: {
  anchor: HTMLElement | VirtualElement;
  children: ReactNode;
  id?: string;
  onDismiss: () => void;
}) {
  const { refs, x, y, strategy } = useFloating({
    placement: "right",
    middleware: [
      offset(9),
      flip({ padding: 8, fallbackPlacements: ["left", "top", "bottom"] }),
      shift({ padding: 8 }),
    ],
    whileElementsMounted: autoUpdate,
  });
  useLayoutEffect(() => {
    refs.setReference(anchor);
  }, [anchor, refs]);

  useEffect(() => {
    // Escape should dismiss the tooltip before the enclosing settings dialog.
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onDismiss();
    };
    const outside = (event: PointerEvent) => {
      if (
        anchor instanceof HTMLElement &&
        anchor.contains(event.target as Node)
      )
        return;
      onDismiss();
    };
    document.addEventListener("keydown", dismiss, true);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      document.removeEventListener("keydown", dismiss, true);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [anchor, onDismiss]);

  return (
    <div
      id={id}
      ref={refs.setFloating}
      role="tooltip"
      style={{
        position: strategy,
        top: y ?? 0,
        left: x ?? 0,
        visibility: x == null ? "hidden" : "visible",
      }}
      className="pointer-events-none z-[60] w-max max-w-[16rem] space-y-1.5 rounded-md bg-gray-900 px-3 py-2 text-xs leading-4 text-white shadow-lg [overflow-wrap:anywhere]"
    >
      {children}
    </div>
  );
}
