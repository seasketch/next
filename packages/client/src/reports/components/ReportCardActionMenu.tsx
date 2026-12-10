import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { DotsHorizontalIcon } from "@radix-ui/react-icons";
import React from "react";
import ReportCardLoadingIndicator from "./ReportCardLoadingIndicator";
import { useCardDependenciesContext } from "../context/CardDependenciesContext";
import { SourceProcessingJobDetailsFragment } from "../../generated/graphql";

export type ReportCardActionMenuProps = {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  label?: string;
  className?: string;
  triggerClassName?: string;
  children: React.ReactNode;
  loading: boolean;
  /** When false, avoids rendering an empty dropdown menu popover. Defaults to true. */
  hasMenuItems?: boolean;
};

export type ReportCardActionMenuItemProps = {
  icon?: React.ReactNode;
  onSelect?: (event: Event | React.SyntheticEvent) => void;
  variant?: "default" | "danger";
  disabled?: boolean;
  className?: string;
  children: React.ReactNode;
};

function classNames(...classes: Array<string | undefined | false>) {
  return classes.filter(Boolean).join(" ");
}

export function ReportCardActionMenu(
  props: ReportCardActionMenuProps
): JSX.Element | null {
  const {
    open,
    onOpenChange,
    label = "Card actions",
    className,
    triggerClassName,
    children,
    loading,
    hasMenuItems = true,
  } = props;

  const context = useCardDependenciesContext();
  const isLoading = loading || context.loading;
  const sourceProcessingJobs = context.sources
    .map((s) => s.sourceProcessingJob)
    .filter(
      (j) => j !== undefined && j !== null
    ) as SourceProcessingJobDetailsFragment[];

  if (!hasMenuItems) {
    if (!isLoading) {
      return null;
    }
    return (
      <div
        className={classNames(
          "p-1 rounded-full flex items-center justify-center text-gray-500",
          triggerClassName
        )}
      >
        <ReportCardLoadingIndicator
          display={true}
          forceLoading={isLoading}
          metrics={context.metrics}
          sourceProcessingJobs={sourceProcessingJobs}
        />
      </div>
    );
  }

  return (
    <DropdownMenu.Root open={open} onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger asChild>
        <button
          onClick={(e) => {
            e.stopPropagation();
          }}
          className={classNames(
            "p-1 rounded-full flex items-center justify-center",
            open
              ? isLoading
                ? "text-gray-600 "
                : "text-gray-600 bg-black/5"
              : isLoading
              ? " text-gray-500 "
              : " text-gray-500 hover:text-gray-600 hover:bg-black/5",
            triggerClassName
          )}
          aria-label={label}
          title={label}
        >
          {isLoading ? (
            <ReportCardLoadingIndicator
              display={true}
              forceLoading={isLoading}
              metrics={context.metrics}
              sourceProcessingJobs={sourceProcessingJobs}
            />
          ) : (
            <DotsHorizontalIcon className="w-4 h-4" />
          )}
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side="bottom"
          align="end"
          sideOffset={8}
          alignOffset={-12}
          className={classNames(
            "z-50 min-w-[160px] rounded-md border border-black/5 bg-white p-1 shadow-lg",
            className
          )}
          onClick={(e) => e.stopPropagation()}
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function Item(props: ReportCardActionMenuItemProps): JSX.Element {
  const {
    icon,
    onSelect,
    variant = "default",
    disabled,
    className,
    children,
  } = props;

  const base =
    "flex cursor-pointer select-none items-center rounded px-2 py-1.5 text-sm outline-none";
  const variantClasses =
    variant === "danger"
      ? "text-red-600 data-[highlighted]:bg-red-50"
      : "text-gray-700 data-[highlighted]:bg-gray-100";

  return (
    <DropdownMenu.Item
      disabled={disabled}
      className={classNames(base, variantClasses, className)}
      onSelect={(e) => {
        // Allow Radix to close the menu; just forward the event
        if (onSelect) {
          onSelect(e);
        }
      }}
    >
      {icon ? (
        <span className="mr-2 h-4 w-4 inline-flex items-center justify-center">
          {icon}
        </span>
      ) : null}
      {children}
    </DropdownMenu.Item>
  );
}

function Separator(): JSX.Element {
  return <DropdownMenu.Separator className="my-1 h-px bg-black/5" />;
}

// Attach Item as a static property for namespaced API
ReportCardActionMenu.Item = Item;
ReportCardActionMenu.Separator = Separator;

export default ReportCardActionMenu;
