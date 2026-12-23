import type { ReservationStatus } from "@tbs/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Link } from "react-router";
import { getMyReservations, myReservationsKey, type TimedReservation } from "./api.ts";
import { useDemoUser } from "./demo-user.tsx";
import { formatCountdown, formatDateTime, formatPrice } from "./format.ts";
import { LoadError } from "./load-error.tsx";
import { ReservationItems } from "./reservation-items.tsx";
import { useTicking } from "./use-ticking.ts";

const REFRESH_MS = 15_000;

export function MyBookingsPage() {
  return (
    <main>
      <p>
        <Link to="/">All concerts</Link>
      </p>
      <h1>My bookings</h1>
      <ReservationList />
    </main>
  );
}

function ReservationList() {
  const user = useDemoUser();
  const query = useQuery({
    queryKey: myReservationsKey(user.id),
    queryFn: ({ signal }) => getMyReservations(user.id, signal),
    // Only a hold needs to be up to date: its price, and its status.
    refetchInterval: ({ state }) =>
      state.data?.some(({ reservation }) => reservation.status === "held")
        ? REFRESH_MS
        : false,
  });

  // Checked first, so that a failed refresh keeps the list already shown.
  if (query.data) {
    return (
      <>
        {(query.failureCount > 0 || query.isPaused) && (
          <p role="alert">Could not refresh. This list may be out of date.</p>
        )}
        <Reservations reservations={query.data} />
      </>
    );
  }
  if (query.isPending) return <p role="status">Loading your reservations…</p>;
  return <LoadError what="your reservations" query={query} />;
}

function Reservations({ reservations }: { reservations: TimedReservation[] }) {
  const user = useDemoUser();
  if (reservations.length === 0) return <p>{user.name} has no reservations yet.</p>;
  return (
    <ul className="reservations">
      {reservations.map((timed) => (
        <li key={timed.reservation.id}>
          <Reservation {...timed} />
        </li>
      ))}
    </ul>
  );
}

function Reservation({
  reservation: { id, status, concert, items, totalCents },
  msLeft,
}: TimedReservation) {
  return (
    <>
      <h2>
        <Link to={`/concerts/${concert.id}`}>{concert.name}</Link>
      </h2>
      <time dateTime={concert.startsAt}>{formatDateTime(concert.startsAt)}</time>
      {status === "held" ? (
        <HoldStatus id={id} msLeft={msLeft} />
      ) : (
        <p>
          <strong>{STATUS_NAMES[status]}</strong>
        </p>
      )}
      <ReservationItems items={items} />
      <p>
        {status === "confirmed" ? "Total paid" : "Total"}: {formatPrice(totalCents)}
        {(status === "cancelled" || status === "expired") && " (not charged)"}
      </p>
    </>
  );
}

const STATUS_NAMES: Record<Exclude<ReservationStatus, "held">, string> = {
  confirmed: "Confirmed",
  cancelled: "Cancelled",
  expired: "Expired",
};

/** Counts a hold down, then asks how it ended: it may have been paid for in time. */
function HoldStatus({ id, msLeft: readMsLeft }: { id: string; msLeft: () => number }) {
  const user = useDemoUser();
  const queryClient = useQueryClient();
  const msLeft = useTicking(readMsLeft);
  const timeUp = msLeft === 0;
  useEffect(() => {
    if (!timeUp) return;
    void queryClient.invalidateQueries({ queryKey: myReservationsKey(user.id) });
  }, [timeUp, queryClient, user.id]);

  if (timeUp) return <p>The five minutes ran out. Checking this reservation…</p>;
  return (
    <p>
      <strong>Held</strong>, <span className="countdown">{formatCountdown(msLeft)}</span> left.{" "}
      <Link to={`/reservations/${id}`}>Go to checkout</Link>
    </p>
  );
}
