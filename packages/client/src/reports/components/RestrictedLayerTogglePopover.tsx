import React from "react";
import * as Popover from "@radix-ui/react-popover";
import { LockClosedIcon } from "@radix-ui/react-icons";
import { useTranslation } from "react-i18next";

interface RestrictedLayerTogglePopoverProps {
  children: React.ReactElement;
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
}

export default function RestrictedLayerTogglePopover({
  children,
  side = "top",
  align = "start",
}: RestrictedLayerTogglePopoverProps) {
  const { t } = useTranslation("reports");

  return (
    <Popover.Root>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={12}
          className="z-[60] bg-white text-gray-700 border border-gray-200 rounded-md shadow-lg px-3 py-2 w-60 outline-none"
          data-testid="restricted-layer-toggle-popover"
        >
          <div className="flex items-start gap-2">
            <LockClosedIcon
              className="w-4 h-4 text-gray-400 flex-shrink-0 mt-0.5"
              aria-hidden
            />
            <p className="text-xs text-gray-600 leading-snug">
              {t("Access controls prevent viewing this layer on the map.")}
            </p>
          </div>
          <Popover.Arrow className="fill-white" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
