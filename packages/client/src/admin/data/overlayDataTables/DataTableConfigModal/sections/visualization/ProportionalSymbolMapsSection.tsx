import { useTranslation } from "react-i18next";
import AvailableFiltersSection, {
  AvailableFiltersSectionProps,
} from "./AvailableFiltersSection";
import DefaultValueColumnSection from "./DefaultValueColumnSection";
import VisualizationTool from "./VisualizationTool";

/** Settings for proportional symbol maps built from this table. */
export default function ProportionalSymbolMapsSection(
  props: AvailableFiltersSectionProps
) {
  const { t } = useTranslation("admin:data");
  return (
    <VisualizationTool title={t("Proportional Symbol Maps")}>
      <div className="divide-y divide-gray-200">
        <DefaultValueColumnSection
          draft={props.draft}
          onChange={props.onChange}
          columnStats={props.columnStats}
          onGoToTab={props.onGoToTab}
        />
        <AvailableFiltersSection {...props} />
      </div>
    </VisualizationTool>
  );
}
