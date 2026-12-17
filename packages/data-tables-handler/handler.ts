import handleDataTableUpload from "./src/handleDataTableUpload";
import {
  handleAuthoringCoverage,
  handleReplicateSpotChecks,
} from "./src/v2/authoringCoverage";
import type {
  AuthoringCoverageLambdaEvent,
  DataTablesLambdaEvent,
  ReplicateSpotChecksLambdaEvent,
} from "./src/types";

export type {
  AuthoringCoverageLambdaEvent,
  DataTablesHandlerRequest,
  DataTablesHandlerResponse,
  DataTablesLambdaEvent,
  ReplicateSpotChecksLambdaEvent,
} from "./src/types";

function isAuthoringCoverageEvent(
  event: DataTablesLambdaEvent,
): event is AuthoringCoverageLambdaEvent {
  return (
    event !== null &&
    typeof event === "object" &&
    "action" in event &&
    event.action === "authoringCoverage"
  );
}

function isReplicateSpotChecksEvent(
  event: DataTablesLambdaEvent,
): event is ReplicateSpotChecksLambdaEvent {
  return (
    event !== null &&
    typeof event === "object" &&
    "action" in event &&
    event.action === "replicateSpotChecks"
  );
}

export const processDataTableUpload = async (event: DataTablesLambdaEvent) => {
  try {
    if (isAuthoringCoverageEvent(event)) {
      return await handleAuthoringCoverage(event);
    }
    if (isReplicateSpotChecksEvent(event)) {
      return await handleReplicateSpotChecks(event);
    }
    return await handleDataTableUpload(event);
  } catch (e) {
    return { error: (e as Error).message };
  }
};
