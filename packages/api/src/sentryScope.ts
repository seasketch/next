import * as Sentry from "@sentry/node";

/**
 * Gives each call of a Graphile Worker task its own Sentry scope.
 *
 * Jobs run in the API process, outside any HTTP request. Without this, a
 * `Sentry.setExtra`, `setTag`, `setUser`, or `setContext` call made in a task
 * writes to the process-wide scope. The request handler clones that scope for
 * every request, so the data is attached to events reported for other users.
 *
 * Wrap any task that sets scope data. Start the task's transaction inside the
 * wrapped function, so that the transaction is reported with this scope.
 */
export function withIsolatedSentryScope<Args extends unknown[], Result>(
  task: (...args: Args) => Promise<Result>
): (...args: Args) => Promise<Result> {
  return (...args: Args) => Sentry.runWithAsyncContext(() => task(...args));
}
