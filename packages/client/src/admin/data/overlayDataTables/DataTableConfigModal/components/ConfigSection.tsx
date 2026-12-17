import { ReactNode } from "react";

/**
 * One titled block of settings inside a configuration tab.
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
    <section className="space-y-4 py-5 first:pt-0 last:pb-0">
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0 flex-1">
          <h4 className="text-base font-semibold leading-6 text-gray-900">
            {title}
          </h4>
          {description && (
            <div className="mt-1 text-sm leading-5 text-gray-500">
              {description}
            </div>
          )}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {children}
    </section>
  );
}
