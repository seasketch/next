import type { WidgetExporter } from "./types";
import { exportDistanceToShoreMap } from "./exporters/distanceToShoreMap.export";
import { exportDistanceToPointMap } from "./exporters/distanceToPointMap.export";
import { exportGeographySizeTable } from "./exporters/geographySizeTable.export";
import {
  exportOverlappingAreasTable,
  exportFeatureCountTable,
  exportFeaturePresenceTable,
  exportRasterProportionTable,
} from "./exporters/classTableWidgets.export";
import { exportColumnStatisticsTable } from "./exporters/columnStatisticsTable.export";
import { exportColumnValuesHistogram } from "./exporters/columnValuesHistogram.export";
import { exportRasterStatisticsTable } from "./exporters/rasterStatisticsTable.export";
import { exportRasterValuesHistogram } from "./exporters/rasterValuesHistogram.export";
import { exportIntersectingFeaturesList } from "./exporters/intersectingFeaturesList.export";
import { exportColumnSumTable } from "./exporters/columnSumTable.export";
import { exportRasterAreaCapturedTable } from "./exporters/rasterAreaCapturedTable.export";
import { exportClassCompositionChart } from "./exporters/classCompositionChart.export";
import { exportRasterTimeSeries } from "./exporters/rasterTimeSeries.export";
import { exportVectorTimeSeries } from "./exporters/vectorTimeSeries.export";
import { exportOusDemographicsTable } from "./exporters/ousDemographicsTable.export";

export const NON_EXPORTED_REPORT_WIDGET_TYPES = [
  "InlineMetric",
  "InlineLayerToggle",
  "BlockLayerToggle",
  "SketchAttributesTable",
  "MpaGuideLevelOfProtection",
] as const;

export type ExportableBlockWidgetType =
  | "GeographySizeTable"
  | "DistanceToShoreMap"
  | "DistanceToPointMap"
  | "OverlappingAreasTable"
  | "FeatureCountTable"
  | "FeaturePresenceTable"
  | "RasterProportionTable"
  | "RasterAreaCapturedTable"
  | "ClassCompositionChart"
  | "RasterTimeSeries"
  | "VectorTimeSeries"
  | "ColumnStatisticsTable"
  | "ColumnValuesHistogram"
  | "ColumnSumTable"
  | "RasterStatisticsTable"
  | "RasterValuesHistogram"
  | "IntersectingFeaturesList"
  | "OusDemographicsTable";

const REGISTRY: Record<ExportableBlockWidgetType, WidgetExporter> = {
  GeographySizeTable: exportGeographySizeTable,
  DistanceToShoreMap: exportDistanceToShoreMap,
  DistanceToPointMap: exportDistanceToPointMap,
  OverlappingAreasTable: exportOverlappingAreasTable,
  FeatureCountTable: exportFeatureCountTable,
  FeaturePresenceTable: exportFeaturePresenceTable,
  RasterProportionTable: exportRasterProportionTable,
  RasterAreaCapturedTable: exportRasterAreaCapturedTable,
  ClassCompositionChart: exportClassCompositionChart,
  RasterTimeSeries: exportRasterTimeSeries,
  VectorTimeSeries: exportVectorTimeSeries,
  ColumnStatisticsTable: exportColumnStatisticsTable,
  ColumnValuesHistogram: exportColumnValuesHistogram,
  ColumnSumTable: exportColumnSumTable,
  RasterStatisticsTable: exportRasterStatisticsTable,
  RasterValuesHistogram: exportRasterValuesHistogram,
  IntersectingFeaturesList: exportIntersectingFeaturesList,
  OusDemographicsTable: exportOusDemographicsTable,
};

export function getWidgetExporter(
  widgetType: string
): WidgetExporter | undefined {
  return (REGISTRY as Record<string, WidgetExporter>)[widgetType];
}

export function getRegisteredWidgetTypes(): ExportableBlockWidgetType[] {
  return Object.keys(REGISTRY) as ExportableBlockWidgetType[];
}
