import { ReactNode } from "react";
import {
  CheckCircledIcon,
  CrossCircledIcon,
  ExclamationTriangleIcon,
  InfoCircledIcon,
} from "@radix-ui/react-icons";

export type CalloutLevel = "info" | "warning" | "error" | "success";

const LEVEL_CLASSES: Record<CalloutLevel, { box: string; icon: string }> = {
  info: {
    box: "border-blue-200 bg-blue-50 text-blue-900",
    icon: "text-blue-500",
  },
  warning: {
    box: "border-amber-200 bg-amber-50 text-amber-900",
    icon: "text-amber-500",
  },
  error: {
    box: "border-red-200 bg-red-50 text-red-900",
    icon: "text-red-500",
  },
  success: {
    box: "border-emerald-200 bg-emerald-50 text-emerald-900",
    icon: "text-emerald-600",
  },
};

/** Inline notice with an optional title and action buttons. */
export default function Callout({
  level = "info",
  title,
  children,
  action,
  icon,
}: {
  level?: CalloutLevel;
  title?: ReactNode;
  children?: ReactNode;
  /** Buttons shown to the right of the message. */
  action?: ReactNode;
  /** Replaces the default level icon (for example with a spinner). */
  icon?: ReactNode;
}) {
  const classes = LEVEL_CLASSES[level];
  const Icon =
    level === "error"
      ? CrossCircledIcon
      : level === "warning"
        ? ExclamationTriangleIcon
        : level === "success"
          ? CheckCircledIcon
          : InfoCircledIcon;
  return (
    <div
      role={level === "error" ? "alert" : undefined}
      className={`flex flex-wrap items-start gap-x-4 gap-y-2 rounded-md border px-4 py-3 text-sm ${classes.box}`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span className={`mt-0.5 shrink-0 ${classes.icon}`}>
          {icon ?? <Icon className="h-4 w-4" />}
        </span>
        <div className="min-w-0 space-y-1">
          {title && <div className="font-medium">{title}</div>}
          {children && <div>{children}</div>}
        </div>
      </div>
      {action && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {action}
        </div>
      )}
    </div>
  );
}
