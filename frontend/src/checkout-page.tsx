import type { ConfirmRequest, PaymentOutcome } from "@tbs/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useReducer, useState } from "react";
import { Link, useParams } from "react-router";
import {
  ApiError,
  cancelHold,
  getReservation,
  isBadLink,
  isRefusal,
  newTotalOf,
  payForHold,
  reservationKey,
  retryUnlessBadLink,
  type TimedReservation,
} from "./api.ts";
import { useDemoUser } from "./demo-user.tsx";
import { formatCountdown, formatDateTime, formatPrice } from "./format.ts";
import { LoadError } from "./load-error.tsx";

const REFRESH_MS = 15_000;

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
  reservation: { id, status, concert, items, totalCents },
  msLeft: readMsLeft,
}: TimedReservation) {
  const msLeft = useTicking(readMsLeft);
  const held = status === "held" && msLeft > 0;
  // Not yet known to be expired: it may have been paid for in time.
  const timeUp = status === "held" && !held;
  const { payment, pay } = usePayment(id);
  const { cancellation, cancel } = useCancellation(id);
  // Once it is cancelled or paid for, the page need not wait for the payment.
  const paying = payment.isPending && status !== "cancelled" && status !== "confirmed";
  useRefreshWhen(id, timeUp);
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
        {paying && !held && (
          <p className="notice">
            The five minutes ran out during your payment. Waiting for its result…
          </p>
        )}
        {timeUp && !paying && (
          <p className="notice">
            The five minutes ran out. Checking your reservation…
          </p>
        )}
        {status === "expired" && !paying && (
          <p className="notice">
            <strong>Expired.</strong> The five minutes ran out, so these tickets
            are no longer yours. Any charge for them is refunded.
          </p>
        )}
        {status === "confirmed" && <p>Paid. These tickets are yours.</p>}
        {status === "cancelled" && (
          <p className="notice">
            <strong>Cancelled.</strong> You gave up these tickets, so they are no
            longer yours. Any charge for them is refunded.
          </p>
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
        <strong>
          {status === "confirmed" ? "Total paid" : "Total"}: {formatPrice(totalCents)}
        </strong>
      </p>
      {held && payment.error && (
        <p role="alert">{describePaymentError(payment.error)}</p>
      )}
      {(held || paying) && (
        <PayForm
          totalCents={totalCents}
          paying={paying}
          cancelling={cancellation.isPending}
          onPay={(outcome) => pay({ totalCents, outcome })}
        />
      )}
      {/* Once paid for, a cancel that had no clear answer did not happen. */}
      {cancellation.error &&
        (held || (status === "confirmed" && isRefusal(cancellation.error))) && (
          <p role="alert">{describeCancelError(cancellation.error)}</p>
        )}
      {/* Offered during a payment too, whose charge is then refunded. */}
      {held && (
        <p>
          <button type="button" disabled={cancellation.isPending} onClick={() => cancel()}>
            {cancellation.isPending ? "Cancelling…" : "Cancel and give up these tickets"}
          </button>
        </p>
      )}
    </>
  );
}

function useRefreshWhen(id: string, needed: boolean) {
  const user = useDemoUser();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!needed) return;
    void queryClient.invalidateQueries({ queryKey: reservationKey(user.id, id) });
  }, [needed, queryClient, user.id, id]);
}

/** Pays, and keeps the page's copy of the reservation up to date with the result. */
function usePayment(id: string) {
  const user = useDemoUser();
  const queryClient = useQueryClient();
  const queryKey = reservationKey(user.id, id);
  const payment = useMutation({
    mutationFn: (request: ConfirmRequest) => payForHold(user.id, id, request),
    // Fail at once when offline, rather than paying on reconnecting.
    networkMode: "always",
    // Awaited, so that the page is up to date before the payment stops pending.
    onSuccess: async (paid) => {
      // A refresh sent before the payment would put the hold back.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, paid);
    },
    onError: async (error) => {
      await queryClient.cancelQueries({ queryKey });
      const totalCents = newTotalOf(error);
      if (totalCents !== null) {
        // Shown even if the refresh, which also brings each price, fails.
        queryClient.setQueryData<TimedReservation>(
          queryKey,
          (current) =>
            current && {
              ...current,
              reservation: { ...current.reservation, totalCents },
            },
        );
      }
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  return { payment, pay: payment.mutate };
}

/** Cancels, and keeps the page's copy of the reservation up to date with the result. */
function useCancellation(id: string) {
  const user = useDemoUser();
  const queryClient = useQueryClient();
  const queryKey = reservationKey(user.id, id);
  const cancellation = useMutation({
    mutationFn: () => cancelHold(user.id, id),
    // Fail at once when offline, rather than cancelling on reconnecting.
    networkMode: "always",
    onSuccess: async (cancelled) => {
      // A refresh sent before the cancel would put the hold back.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData(queryKey, cancelled);
    },
    onError: async () => {
      await queryClient.cancelQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  return { cancellation, cancel: cancellation.mutate };
}

/** For a cancel that failed while the tickets are still the user's. */
function describeCancelError(error: Error): string {
  if (isRefusal(error)) return `${error.message}.`;
  return `There was no clear answer, so your reservation may or may not be cancelled. ${error.message}.`;
}

/** For a payment that failed while the tickets are still held. */
function describePaymentError(error: Error): string {
  const code = error instanceof ApiError ? error.code : null;
  if (code === "PRICE_CHANGED") {
    return "The price changed, so you were not charged. Check the new total before you pay.";
  }
  if (code === "PAYMENT_DECLINED") {
    return "Your payment was declined. Your tickets are still held, so you can try again.";
  }
  if (code === "PAYMENT_TIMEOUT") {
    return `${error.message}. Your tickets are still held, so you can try again.`;
  }
  if (isRefusal(error)) return `${error.message}.`;
  return `There was no clear answer, so you may or may not have paid. ${error.message}.`;
}

function PayForm({
  totalCents,
  paying,
  cancelling,
  onPay,
}: {
  totalCents: number;
  paying: boolean;
  cancelling: boolean;
  onPay: (outcome: PaymentOutcome | undefined) => void;
}) {
  const disabled = paying || cancelling;
  const [outcome, setOutcome] = useState<PaymentOutcome | "">("");
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onPay(outcome || undefined);
      }}
    >
      <p>
        <label>
          Simulated payment{" "}
          <select
            value={outcome}
            disabled={disabled}
            onChange={({ target }) => setOutcome(target.value as PaymentOutcome | "")}
          >
            <option value="">Leave it to chance</option>
            <option value="success">Succeeds</option>
            <option value="decline">Is declined</option>
          </select>
        </label>
      </p>
      <button type="submit" disabled={disabled}>
        {paying ? "Paying…" : `Pay ${formatPrice(totalCents)}`}
      </button>
    </form>
  );
}

/** Rereads a countdown as it runs, until it reaches zero. */
function useTicking(readMsLeft: () => number): number {
  const [, rerender] = useReducer((ticks: number) => ticks + 1, 0);
  const msLeft = readMsLeft();
  const over = msLeft === 0;
  useEffect(() => {
    if (over) return;
    // More often than each second, so that no second is skipped.
    const timer = setInterval(rerender, 250);
    return () => clearInterval(timer);
  }, [over]);
  return msLeft;
}
