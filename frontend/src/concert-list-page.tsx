import type { ConcertSummary } from "@tbs/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { getConcerts } from "./api.ts";
import { formatDateTime } from "./format.ts";

export function ConcertListPage() {
  return (
    <main>
      <h1>Upcoming concerts</h1>
      <ConcertList />
    </main>
  );
}

function ConcertList() {
  const query = useQuery({
    queryKey: ["concerts"],
    queryFn: ({ signal }) => getConcerts(signal),
  });

  // Checked first, so that a failed refresh keeps the list already shown.
  if (query.data) return <Concerts concerts={query.data.concerts} />;
  if (query.isPending) return <p role="status">Loading concerts…</p>;
  return (
    <div role="alert">
      <p>Could not load concerts. {query.error.message}.</p>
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

function Concerts({ concerts }: { concerts: ConcertSummary[] }) {
  if (concerts.length === 0) return <p>There are no upcoming concerts.</p>;
  return (
    <ul className="concerts">
      {concerts.map(({ id, name, startsAt }) => (
        <li key={id}>
          <Link to={`/concerts/${id}`}>{name}</Link>
          <time dateTime={startsAt}>{formatDateTime(startsAt)}</time>
        </li>
      ))}
    </ul>
  );
}
