import { ReactNode } from "react";
import { ConfigTab, IssueSeverity } from "../previewInsights";

export interface ConfigTabDefinition {
  id: ConfigTab;
  label: string;
  /** Rendered after the label (spinner, issue count). */
  adornment?: ReactNode;
  /** Marks a tab whose settings the preview flagged. */
  issue?: IssueSeverity;
  issueTitle?: string;
}

const ISSUE_DOT: Record<IssueSeverity, string> = {
  error: "bg-red-500",
  warning: "bg-amber-500",
  info: "bg-blue-400",
};

/**
 * Underlined tab strip matching the tabs built into the shared `Modal`.
 * Rendered separately because this modal needs to switch tabs from code and
 * show a loading spinner inside a tab label.
 */
export default function ConfigTabStrip({
  tabs,
  activeTab,
  onChange,
}: {
  tabs: ConfigTabDefinition[];
  activeTab: ConfigTab;
  onChange: (tab: ConfigTab) => void;
}) {
  return (
    <nav
      role="tablist"
      className="-mb-px flex space-x-8 overflow-x-auto"
    >
      {tabs.map((tab) => {
        const active = tab.id === activeTab;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className={`flex items-center gap-2 whitespace-nowrap border-b-2 px-1 py-4 text-sm font-medium focus:outline-none focus-visible:text-primary-700 [@media(max-height:820px)]:py-2.5 ${
              active
                ? "border-primary-500 text-primary-600"
                : "border-transparent text-gray-500 hover:border-gray-300 hover:text-gray-700"
            }`}
          >
            <span>{tab.label}</span>
            {tab.issue && (
              <span
                title={tab.issueTitle}
                className={`h-2 w-2 rounded-full ${ISSUE_DOT[tab.issue]}`}
              />
            )}
            {tab.adornment}
          </button>
        );
      })}
    </nav>
  );
}
