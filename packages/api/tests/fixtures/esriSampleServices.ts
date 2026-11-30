/**
 * Authoritative ArcGIS REST metadata responses recorded from Esri's public
 * SampleServer6 endpoints (`https://sampleserver6.arcgisonline.com/arcgis/rest/services`).
 *
 * These services are referenced across Esri's ArcGIS REST API documentation and
 * cover mixed vector geometries (point, line, polygon), mixed raster + vector
 * dynamic mapserver sublayers, nested group layers, feature servers, and
 * annotation sublayers.
 */

export const ESRI_SAMPLE_SERVER_ROOT =
  "https://sampleserver6.arcgisonline.com/arcgis/rest/services";

export const ESRI_SAMPLE_URLS = {
  usaMapServer: `${ESRI_SAMPLE_SERVER_ROOT}/USA/MapServer`,
  glacierBayMapServer: `${ESRI_SAMPLE_SERVER_ROOT}/Elevation/GlacierBay/MapServer`,
  militaryMapServer: `${ESRI_SAMPLE_SERVER_ROOT}/Military/MapServer`,
  wildfireFeatureServer: `${ESRI_SAMPLE_SERVER_ROOT}/Wildfire/FeatureServer`,
  riversAnnotationMapServer: `${ESRI_SAMPLE_SERVER_ROOT}/RiversAnnotation/MapServer`,
} as const;

export const ESRI_SAMPLE_RESPONSES: Record<string, unknown> = {
  // Dynamic MapServer with point, line, and polygon Feature Layers
  [`${ESRI_SAMPLE_URLS.usaMapServer}/layers?f=json`]: {
    layers: [
      {
        id: 0,
        name: "Cities",
        type: "Feature Layer",
        geometryType: "esriGeometryPoint",
        parentLayer: null,
        subLayers: [],
      },
      {
        id: 1,
        name: "Highways",
        type: "Feature Layer",
        geometryType: "esriGeometryPolyline",
        parentLayer: null,
        subLayers: [],
      },
      {
        id: 2,
        name: "States",
        type: "Feature Layer",
        geometryType: "esriGeometryPolygon",
        parentLayer: null,
        subLayers: [],
      },
      {
        id: 3,
        name: "Counties",
        type: "Feature Layer",
        geometryType: "esriGeometryPolygon",
        parentLayer: null,
        subLayers: [],
      },
    ],
  },
  [`${ESRI_SAMPLE_URLS.usaMapServer}/0?f=json`]: {
    id: 0,
    name: "Cities",
    type: "Feature Layer",
    geometryType: "esriGeometryPoint",
    parentLayer: null,
    subLayers: [],
  },
  [`${ESRI_SAMPLE_URLS.usaMapServer}/1?f=json`]: {
    id: 1,
    name: "Highways",
    type: "Feature Layer",
    geometryType: "esriGeometryPolyline",
    parentLayer: null,
    subLayers: [],
  },
  [`${ESRI_SAMPLE_URLS.usaMapServer}/2?f=json`]: {
    id: 2,
    name: "States",
    type: "Feature Layer",
    geometryType: "esriGeometryPolygon",
    parentLayer: null,
    subLayers: [],
  },
  [`${ESRI_SAMPLE_URLS.usaMapServer}/3?f=json`]: {
    id: 3,
    name: "Counties",
    type: "Feature Layer",
    geometryType: "esriGeometryPolygon",
    parentLayer: null,
    subLayers: [],
  },

  // Dynamic MapServer mixing Raster Layers (0..2) and a Feature Layer contour line (3)
  [`${ESRI_SAMPLE_URLS.glacierBayMapServer}/layers?f=json`]: {
    layers: [
      {
        id: 0,
        name: "Glacier Bay DEM",
        type: "Raster Layer",
        geometryType: null,
        parentLayer: null,
        subLayers: [],
      },
      {
        id: 1,
        name: "Glacier Bay Hillshade",
        type: "Raster Layer",
        geometryType: null,
        parentLayer: null,
        subLayers: [],
      },
      {
        id: 2,
        name: "Glaicer Bay Slope",
        type: "Raster Layer",
        geometryType: null,
        parentLayer: null,
        subLayers: [],
      },
      {
        id: 3,
        name: "Glacier Bay 10m Contour",
        type: "Feature Layer",
        geometryType: "esriGeometryPolyline",
        parentLayer: null,
        subLayers: [],
      },
    ],
  },
  [`${ESRI_SAMPLE_URLS.glacierBayMapServer}/0?f=json`]: {
    id: 0,
    name: "Glacier Bay DEM",
    type: "Raster Layer",
    geometryType: null,
    parentLayer: null,
    subLayers: [],
  },
  [`${ESRI_SAMPLE_URLS.glacierBayMapServer}/3?f=json`]: {
    id: 3,
    name: "Glacier Bay 10m Contour",
    type: "Feature Layer",
    geometryType: "esriGeometryPolyline",
    parentLayer: null,
    subLayers: [],
  },

  // Dynamic MapServer with nested Group Layers and point/line/polygon sublayers
  [`${ESRI_SAMPLE_URLS.militaryMapServer}/layers?f=json`]: {
    layers: [
      {
        id: 0,
        name: "FM 5-0 Fig 3-11 Course of Action",
        type: "Group Layer",
        geometryType: null,
        parentLayer: null,
        subLayers: [
          { id: 1, name: "Friendly Plan" },
          { id: 6, name: "Hostile Units" },
          { id: 7, name: "AO_Lion" },
        ],
      },
      {
        id: 1,
        name: "Friendly Plan",
        type: "Group Layer",
        geometryType: null,
        parentLayer: { id: 0, name: "FM 5-0 Fig 3-11 Course of Action" },
        subLayers: [
          { id: 2, name: "Units" },
          { id: 3, name: "C2 Military Operations Point" },
          { id: 4, name: "C2 Military Operations Line" },
          { id: 5, name: "C2 Military Operations Area" },
        ],
      },
      {
        id: 2,
        name: "Units",
        type: "Feature Layer",
        geometryType: "esriGeometryPoint",
        parentLayer: { id: 1, name: "Friendly Plan" },
        subLayers: [],
      },
      {
        id: 3,
        name: "C2 Military Operations Point",
        type: "Feature Layer",
        geometryType: "esriGeometryPoint",
        parentLayer: { id: 1, name: "Friendly Plan" },
        subLayers: [],
      },
      {
        id: 4,
        name: "C2 Military Operations Line",
        type: "Feature Layer",
        geometryType: "esriGeometryPolyline",
        parentLayer: { id: 1, name: "Friendly Plan" },
        subLayers: [],
      },
      {
        id: 5,
        name: "C2 Military Operations Area",
        type: "Feature Layer",
        geometryType: "esriGeometryPolygon",
        parentLayer: { id: 1, name: "Friendly Plan" },
        subLayers: [],
      },
      {
        id: 6,
        name: "Hostile Units",
        type: "Feature Layer",
        geometryType: "esriGeometryPoint",
        parentLayer: { id: 0, name: "FM 5-0 Fig 3-11 Course of Action" },
        subLayers: [],
      },
      {
        id: 7,
        name: "AO_Lion",
        type: "Group Layer",
        geometryType: null,
        parentLayer: { id: 0, name: "FM 5-0 Fig 3-11 Course of Action" },
        subLayers: [
          { id: 8, name: "Lansing River" },
          { id: 9, name: "Areas" },
        ],
      },
      {
        id: 8,
        name: "Lansing River",
        type: "Feature Layer",
        geometryType: "esriGeometryPolyline",
        parentLayer: { id: 7, name: "AO_Lion" },
        subLayers: [],
      },
      {
        id: 9,
        name: "Areas",
        type: "Feature Layer",
        geometryType: "esriGeometryPolygon",
        parentLayer: { id: 7, name: "AO_Lion" },
        subLayers: [],
      },
    ],
  },

  // FeatureServer layers (used directly as arcgis-vector sources)
  [`${ESRI_SAMPLE_URLS.wildfireFeatureServer}/0?f=json`]: {
    id: 0,
    name: "Wildfire Response Points",
    type: "Feature Layer",
    geometryType: "esriGeometryPoint",
    parentLayer: null,
  },
  [`${ESRI_SAMPLE_URLS.wildfireFeatureServer}/1?f=json`]: {
    id: 1,
    name: "Wildfire Response Lines",
    type: "Feature Layer",
    geometryType: "esriGeometryPolyline",
    parentLayer: null,
  },
  [`${ESRI_SAMPLE_URLS.wildfireFeatureServer}/2?f=json`]: {
    id: 2,
    name: "Wildfire Response Polygons",
    type: "Feature Layer",
    geometryType: "esriGeometryPolygon",
    parentLayer: null,
  },

  // Dynamic MapServer with Annotation Layer + Annotation SubLayers (geometryType: null)
  [`${ESRI_SAMPLE_URLS.riversAnnotationMapServer}/layers?f=json`]: {
    layers: [
      {
        id: 0,
        name: "RiverAnno",
        type: "Annotation Layer",
        geometryType: "esriGeometryPolygon",
        parentLayer: null,
        subLayers: [
          { id: 1, name: "Burn" },
          { id: 2, name: "Water" },
        ],
      },
      {
        id: 1,
        name: "Burn",
        type: "Annotation SubLayer",
        geometryType: null,
        parentLayer: { id: 0, name: "RiverAnno" },
        subLayers: [],
      },
      {
        id: 2,
        name: "Water",
        type: "Annotation SubLayer",
        geometryType: null,
        parentLayer: { id: 0, name: "RiverAnno" },
        subLayers: [],
      },
    ],
  },
  [`${ESRI_SAMPLE_URLS.riversAnnotationMapServer}/1?f=json`]: {
    id: 1,
    name: "Burn",
    type: "Annotation SubLayer",
    geometryType: null,
    parentLayer: { id: 0, name: "RiverAnno" },
    subLayers: [],
  },
};
