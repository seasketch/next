import { AvailableFiltersSectionProps } from "./AvailableFiltersSection";
import ProportionalSymbolMapsSection from "./ProportionalSymbolMapsSection";

/**
 * Visualization options tab. Each visualization tool is its own top-level
 * group; proportional symbol maps is the first.
 */
export default function VisualizationOptionsSection(
  props: AvailableFiltersSectionProps
) {
  return (
    <div className="space-y-10">
      <ProportionalSymbolMapsSection {...props} />
    </div>
  );
}
