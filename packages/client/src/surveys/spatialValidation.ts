import {
  SurveyAppFormElementFragment,
  SurveyAppRuleFragment,
} from "../generated/graphql";
import { getUnskippedInputElementsForCompletedResponse } from "./paging";

export interface SurveyFormElementState {
  touched?: boolean;
  value: any;
  errors: boolean;
  submissionAttempted?: boolean;
}

export function isSpatialFormElementType(typeId: string): boolean {
  return typeId === "MultiSpatialInput" || typeId === "SpatialAccessPriority";
}

function hasValidFeatureGeometry(feature: unknown): boolean {
  if (feature === null || feature === undefined || typeof feature !== "object") {
    return false;
  }
  if (!("geometry" in feature)) {
    return false;
  }
  const geometry = (feature as { geometry?: unknown }).geometry;
  if (
    geometry === null ||
    geometry === undefined ||
    typeof geometry !== "object"
  ) {
    return false;
  }
  if (!("type" in geometry) || !("coordinates" in geometry)) {
    return false;
  }
  const { type, coordinates } = geometry as {
    type?: unknown;
    coordinates?: unknown;
  };
  return (
    typeof type === "string" &&
    type.length > 0 &&
    Array.isArray(coordinates) &&
    coordinates.length > 0
  );
}

/**
 * Checks whether a spatial survey question value contains at least one saved
 * GeoJSON feature with non-empty geometry (and for SpatialAccessPriority, at
 * least one saved feature for every selected sector).
 */
export function hasSavedSpatialFeatures(
  typeId: string,
  value: unknown
): boolean {
  if (value === null || value === undefined || typeof value !== "object") {
    return false;
  }
  if (!("collection" in value)) {
    return false;
  }
  const collection = (value as { collection?: unknown }).collection;
  if (
    collection === null ||
    collection === undefined ||
    typeof collection !== "object" ||
    !("features" in collection)
  ) {
    return false;
  }
  const features = (collection as { features?: unknown }).features;
  if (!Array.isArray(features) || features.length === 0) {
    return false;
  }
  if (typeId === "MultiSpatialInput") {
    return features.some(hasValidFeatureGeometry);
  }
  if (typeId === "SpatialAccessPriority") {
    if (!("sectors" in value)) {
      return false;
    }
    const sectors = (value as { sectors?: unknown }).sectors;
    if (!Array.isArray(sectors) || sectors.length === 0) {
      return false;
    }
    return sectors.every((sector) => {
      if (typeof sector !== "string" || sector.length === 0) {
        return false;
      }
      return features.some((feature) => {
        if (!hasValidFeatureGeometry(feature) || !("properties" in feature)) {
          return false;
        }
        const properties = (feature as { properties?: unknown }).properties;
        return (
          properties !== null &&
          properties !== undefined &&
          typeof properties === "object" &&
          "sector" in properties &&
          (properties as { sector?: unknown }).sector === sector
        );
      });
    });
  }
  return false;
}

export function canAdvanceFormElement(
  element:
    | Pick<SurveyAppFormElementFragment, "isRequired" | "typeId">
    | undefined,
  state: Pick<SurveyFormElementState, "value" | "errors"> | undefined
): boolean {
  if (!element) {
    return false;
  }
  if (element.isRequired) {
    if (isSpatialFormElementType(element.typeId)) {
      return (
        !state?.errors && hasSavedSpatialFeatures(element.typeId, state?.value)
      );
    }
    return state?.value !== undefined && !state?.errors;
  } else {
    return !state?.errors;
  }
}

export function extractSurveyAnswers(responseState: {
  [id: number]: SurveyFormElementState;
  [key: string]: any;
}): { [formElementId: number]: any } {
  return Object.keys(responseState).reduce((answers, id) => {
    if (
      id !== "facilitated" &&
      id !== "submitted" &&
      id !== "groupResponse" &&
      id !== "groupParticipantCount"
    ) {
      const n = parseInt(id);
      if (
        !isNaN(n) &&
        n in responseState &&
        (responseState[n]?.value || responseState[n]?.value === false)
      ) {
        answers[n] = responseState[n].value;
      }
    }
    return answers;
  }, {} as { [formElementId: number]: any });
}

export function findFirstIncompleteRequiredSpatialElement<
  T extends Pick<
    SurveyAppFormElementFragment,
    "id" | "jumpToId" | "typeId" | "componentSettings" | "isInput" | "isRequired"
  >
>(
  sortedFormElements: T[],
  rules: Pick<
    SurveyAppRuleFragment,
    "booleanOperator" | "conditions" | "jumpToId" | "position" | "formElementId"
  >[],
  responseState: {
    [id: number]: SurveyFormElementState;
    [key: string]: any;
  }
): T | null {
  let unskippedInputs: T[];
  try {
    unskippedInputs = getUnskippedInputElementsForCompletedResponse(
      sortedFormElements,
      rules,
      extractSurveyAnswers(responseState)
    );
  } catch {
    return null;
  }
  for (const element of unskippedInputs) {
    if (
      element.isRequired &&
      isSpatialFormElementType(element.typeId) &&
      !hasSavedSpatialFeatures(element.typeId, responseState[element.id]?.value)
    ) {
      return element;
    }
  }
  return null;
}
