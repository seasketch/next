import { ReactNode } from "react";

/**
 * One titled block of settings inside a configuration tab. Wrap a tab's
 * sections in a `divide-y divide-gray-200` container.
 */
export default function ConfigSection({
  title,
  description,
  action,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  /** Optional control aligned with the heading (for example an "Add" button). */
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="space-y-4 py-6 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h4 className="text-sm font-semibold text-gray-900">{title}</h4>
          {description && (
            <p className="mt-1 text-sm text-gray-500">{description}</p>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </section>
  );
}
