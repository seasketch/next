import handleDataTableUpload from "./src/handleDataTableUpload";
import { handleAuthoringCoverage } from "./src/v2/authoringCoverage";
import type {
  AuthoringCoverageLambdaEvent,
  DataTablesLambdaEvent,
} from "./src/types";

export type {
  AuthoringCoverageLambdaEvent,
  DataTablesHandlerRequest,
  DataTablesHandlerResponse,
  DataTablesLambdaEvent,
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

export const processDataTableUpload = async (event: DataTablesLambdaEvent) => {
  try {
    if (isAuthoringCoverageEvent(event)) {
      return await handleAuthoringCoverage(event);
    }
    return await handleDataTableUpload(event);
  } catch (e) {
    return { error: (e as Error).message };
  }
};
