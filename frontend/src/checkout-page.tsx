import type { ReservationResponse } from "@tbs/shared";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { getReservation, isBadLink, retryUnlessBadLink } from "./api.ts";
import { useDemoUser } from "./demo-user.tsx";
import { formatCountdown, formatDateTime, formatPrice } from "./format.ts";
import { LoadError } from "./load-error.tsx";

const REFRESH_MS = 15_000;

export const reservationKey = (userId: string, id: string) => [
  "reservations",
  userId,
  id,
];

export function CheckoutPage() {
  const { id = "" } = useParams();
  return (
    <main>
      <p>
        <Link to="/">All concerts</Link>
      </p>
      <ReservationLoader id={id} />
    </main>
  );
}

function ReservationLoader({ id }: { id: string }) {
  const user = useDemoUser();
  const query = useQuery({
    queryKey: reservationKey(user.id, id),
    queryFn: ({ signal }) => getReservation(user.id, id, signal),
    // Only a hold can still change: its price, or its status.
    refetchInterval: ({ state }) =>
      isBadLink(state.error) || (state.data && state.data.reservation.status !== "held")
        ? false
        : REFRESH_MS,
    retry: retryUnlessBadLink,
  });

  // Checked first, so that a failed refresh keeps the page.
  if (query.data) {
    return (
      <>
        {(query.failureCount > 0 || query.isPaused) && (
          <p role="alert">Could not refresh. The price may be out of date.</p>
        )}
        <Reservation key={id} {...query.data} />
      </>
    );
  }
  if (query.isPending) return <p role="status">Loading reservation…</p>;
  if (isBadLink(query.error)) {
    return (
      <>
        <h1>There is no such reservation</h1>
        <p>{user.name} has no reservation here. It may be another demo user’s.</p>
      </>
    );
  }
  return <LoadError what="this reservation" query={query} />;
}

function Reservation({
  reservation: { status, concert, items, totalCents },
  deadline,
}: {
  reservation: ReservationResponse;
  deadline: number;
}) {
  const msLeft = useMsUntil(deadline);
  const held = status === "held" && msLeft > 0;
  const expired = status === "expired" || (status === "held" && !held);
  return (
    <>
      <h1>{held ? "Your tickets are held" : "Your reservation"}</h1>
      <p>
        <Link to={`/concerts/${concert.id}`}>{concert.name}</Link>,{" "}
        <time dateTime={concert.startsAt}>{formatDateTime(concert.startsAt)}</time>
      </p>
      {held && (
        <p>
          Time left:{" "}
          <strong role="timer" className="countdown">
            {formatCountdown(msLeft)}
          </strong>
        </p>
      )}
      {/* Always present, so that screen readers announce what appears in it. */}
      <div role="status">
        {expired && (
          <p className="notice">
            <strong>Expired.</strong> The five minutes ran out, so these tickets
            are no longer yours. You were not charged.
          </p>
        )}
        {status === "confirmed" && <p>This reservation is confirmed.</p>}
        {status === "cancelled" && (
          <p>This reservation was cancelled. You were not charged.</p>
        )}
      </div>
      <ul>
        {items.map(({ tierId, tierName, priceCents, quantity, seats }) => (
          <li key={tierId}>
            {quantity} × {tierName}
            {seats.length > 0 && ` (${seats.join(", ")})`}:{" "}
            {formatPrice(priceCents * quantity)}
          </li>
        ))}
      </ul>
      <p>
        <strong>Total: {formatPrice(totalCents)}</strong>
      </p>
    </>
  );
}

/** Milliseconds until a `performance.now()` time, updated as they pass. Never negative. */
function useMsUntil(deadline: number): number {
  const [now, setNow] = useState(() => performance.now());
  const over = now >= deadline;
  useEffect(() => {
    if (over) return;
    // More often than each second, so that no second is skipped.
    const timer = setInterval(() => setNow(performance.now()), 250);
    return () => clearInterval(timer);
  }, [over]);
  return Math.max(0, deadline - now);
}
