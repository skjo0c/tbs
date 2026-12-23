import { useQuery } from "@tanstack/react-query";
import { ApiError, getHealth } from "./api.ts";

export function HealthPage() {
  const health = useQuery({
    queryKey: ["health"],
    queryFn: ({ signal }) => getHealth(signal),
    refetchInterval: 5_000,
    retry: false,
  });

  if (health.isPending) return <p>Checking…</p>;

  const apiAnswered = health.isSuccess || health.error instanceof ApiError;
  return (
    <main>
      <h1>Concert tickets</h1>
      <ul>
        <Status name="API" up={apiAnswered} />
        <Status name="Database" up={apiAnswered ? health.isSuccess : null} />
      </ul>
      {health.isError && <p role="alert">{health.error.message}</p>}
    </main>
  );
}

function Status({ name, up }: { name: string; up: boolean | null }) {
  const text = up === null ? "unknown" : up ? "connected" : "not connected";
  return (
    <li>
      {name}: <strong className={up ? "up" : "down"}>{text}</strong>
    </li>
  );
}
