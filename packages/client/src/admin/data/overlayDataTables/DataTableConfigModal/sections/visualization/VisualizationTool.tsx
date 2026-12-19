import { ReactNode } from "react";

/**
 * Top-level heading for one visualization tool on the Visualization options tab.
 * Each tool (proportional symbol maps, time series charts, and so on) is a sibling.
 */
export default function VisualizationTool({
  title,
  children,
}: {
  title: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-4">
      <h3 className="text-lg font-semibold leading-7 text-gray-900">{title}</h3>
      {children}
    </section>
  );
}
