import type { UseQueryResult } from "@tanstack/react-query";

/** Says that `what` could not be loaded, and offers another try. */
export function LoadError({
  what,
  query,
}: {
  what: string;
  query: UseQueryResult;
}) {
  return (
    <div role="alert">
      <p>
        Could not load {what}. {query.error?.message}.
      </p>
      <button
        type="button"
        disabled={query.isFetching}
        onClick={() => query.refetch()}
      >
        Try again
      </button>
    </div>
  );
}
