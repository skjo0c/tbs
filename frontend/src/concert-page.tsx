import type { ConcertResponse, HoldShortfall, Tier } from "@tbs/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  concertKey,
  getConcert,
  holdTickets,
  isBadLink,
  isRefusal,
  reservationKey,
  retryUnlessBadLink,
  shortfallOf,
} from "./api.ts";
import { useDemoUser } from "./demo-user.tsx";
import { formatDateTime, formatPrice } from "./format.ts";
import { LoadError } from "./load-error.tsx";
import { SeatMap } from "./seat-map.tsx";
import {
  describeShortfall,
  dropShortfall,
  emptySelection,
  findShortfall,
  MAX_TICKETS_PER_CONCERT,
  selectedIn,
  setQuantity,
  toggleSeat,
  toHoldRequest,
  totalCents,
  totalQuantity,
  type Selection,
} from "./selection.ts";

const REFRESH_MS = 5_000;

export function ConcertPage() {
  const { id = "" } = useParams();
  return (
    <main>
      <p>
        <Link to="/">All concerts</Link>
      </p>
      <ConcertLoader id={id} />
    </main>
  );
}

function ConcertLoader({ id }: { id: string }) {
  const query = useQuery({
    queryKey: concertKey(id),
    queryFn: ({ signal }) => getConcert(id, signal),
    refetchInterval: ({ state }) => (isBadLink(state.error) ? false : REFRESH_MS),
    retry: retryUnlessBadLink,
  });

  // Checked first, so that a failed refresh keeps the page and the selection.
  if (query.data) {
    return (
      <>
        {/* From the first failure, without waiting for the retries, or when offline. */}
        {(query.failureCount > 0 || query.isPaused) && (
          <p role="alert">Could not refresh. Availability may be out of date.</p>
        )}
        <Concert key={query.data.id} concert={query.data} />
      </>
    );
  }
  if (query.isPending) return <p role="status">Loading concert…</p>;
  if (isBadLink(query.error)) return <h1>There is no such concert</h1>;
  return <LoadError what="this concert" query={query} />;
}

function Concert({ concert }: { concert: ConcertResponse }) {
  const [selection, setSelection] = useState(emptySelection);
  const [messages, setMessages] = useState<string[]>([]);

  const deselectLost = (shortfall: HoldShortfall) => {
    setSelection((current) => dropShortfall(current, shortfall));
    // A refresh and a failed hold can both report the same loss.
    setMessages((current) => [
      ...new Set([...current, ...describeShortfall(shortfall)]),
    ]);
  };

  // Each refresh that changed something is checked against the selection once.
  // Setting state while rendering avoids showing a taken seat as selected.
  const [checked, setChecked] = useState(concert);
  if (concert !== checked) {
    setChecked(concert);
    // The page already says why a closed concert loses everything.
    if (concert.closed) setSelection(emptySelection);
    else deselectLost(findShortfall(selection, concert.tiers));
  }

  const user = useDemoUser();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const hold = useMutation({
    mutationFn: (userId: string) => holdTickets(userId, toHoldRequest(concert.id, selection)),
    // Do not wait for a connection when offline, which could hold tickets long
    // after the click. `holdTickets` retries for a few seconds only.
    networkMode: "always",
  });
  const pressHold = () =>
    hold.mutate(user.id, {
      onSuccess: (held) => {
        const { id } = held.reservation;
        queryClient.setQueryData(reservationKey(user.id, id), held);
        navigate(`/reservations/${id}`);
      },
      onError: (error) => {
        const shortfall = shortfallOf(error);
        if (shortfall) deselectLost(shortfall);
        void queryClient.invalidateQueries({ queryKey: concertKey(concert.id) });
      },
    });

  const remaining =
    MAX_TICKETS_PER_CONCERT - totalQuantity(concert.tiers, selection);

  return (
    <>
      <h1>{concert.name}</h1>
      <p>
        <time dateTime={concert.startsAt}>{formatDateTime(concert.startsAt)}</time>
      </p>
      {concert.closed && (
        <p className="notice">
          <strong>Closed.</strong> This concert has started, so its tickets can
          no longer be reserved.
        </p>
      )}
      {concert.tiers.map((tier) => (
        <TierSection
          key={tier.id}
          tier={tier}
          closed={concert.closed}
          selection={selection}
          remaining={remaining}
          onChange={setSelection}
        />
      ))}
      <div className="summary">
        {/* Always present, so that screen readers announce what appears in it. */}
        <div role="status">
          {messages.length > 0 && (
            <div className="notice">
              {messages.map((message, index) => (
                <p key={index}>{message}</p>
              ))}
              <button type="button" onClick={() => setMessages([])}>
                Dismiss
              </button>
            </div>
          )}
        </div>
        {/* Not after switching users, because it can be about what the user has. */}
        {hold.error && hold.variables === user.id && !concert.closed && (
          <p role="alert">
            {isRefusal(hold.error)
              ? "Your tickets were not held."
              : "There was no clear answer, so your tickets may or may not be held."}{" "}
            {hold.error.message}.
          </p>
        )}
        {!concert.closed && (
          <SelectionSummary
            tiers={concert.tiers}
            selection={selection}
            holding={hold.isPending}
            onHold={pressHold}
          />
        )}
      </div>
    </>
  );
}

interface TierSectionProps {
  tier: Tier;
  closed: boolean;
  selection: Selection;
  /** How many more tickets the user may select, in any tier. */
  remaining: number;
  onChange: (update: (selection: Selection) => Selection) => void;
}

function TierSection({
  tier,
  closed,
  selection,
  remaining,
  onChange,
}: TierSectionProps) {
  return (
    <section>
      <h2>{tier.name}</h2>
      <p>
        {formatPrice(tier.priceCents)} each
        {!closed && `, ${tier.available === 0 ? "none" : tier.available} available`}
      </p>
      {!closed && (
        <TierChoice
          tier={tier}
          selection={selection}
          remaining={remaining}
          onChange={onChange}
        />
      )}
    </section>
  );
}

function TierChoice({
  tier,
  selection,
  remaining,
  onChange,
}: Omit<TierSectionProps, "closed">) {
  const { seats, quantity } = selectedIn(tier, selection);
  if (tier.seated) {
    return (
      <SeatMap
        seats={tier.seats}
        selected={seats}
        canSelectMore={remaining > 0}
        onToggle={(label) => onChange((current) => toggleSeat(current, label))}
      />
    );
  }
  const max = Math.min(quantity + remaining, tier.available);
  return (
    <label>
      Quantity{" "}
      <select
        value={quantity}
        disabled={max === 0}
        onChange={({ target }) => {
          const chosen = Number(target.value);
          onChange((current) => setQuantity(current, tier.id, chosen));
        }}
      >
        {Array.from({ length: max + 1 }, (_, option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    </label>
  );
}

function SelectionSummary({
  tiers,
  selection,
  holding,
  onHold,
}: {
  tiers: Tier[];
  selection: Selection;
  holding: boolean;
  onHold: () => void;
}) {
  const total = totalQuantity(tiers, selection);
  const chosen = tiers
    .map((tier) => ({ tier, ...selectedIn(tier, selection) }))
    .filter(({ quantity }) => quantity > 0);
  return (
    <section aria-label="Your selection">
      <p>
        {total} of up to {MAX_TICKETS_PER_CONCERT} tickets selected
      </p>
      {chosen.map(({ tier, seats, quantity }) => (
        <p key={tier.id}>
          {quantity} × {tier.name}
          {seats.length > 0 && ` (${seats.join(", ")})`}:{" "}
          {formatPrice(tier.priceCents * quantity)}
        </p>
      ))}
      <p>
        <strong>Total: {formatPrice(totalCents(tiers, selection))}</strong>{" "}
        Selecting tickets does not reserve them until you press Hold.
      </p>
      <button type="button" disabled={holding || total === 0} onClick={onHold}>
        {holding ? "Holding…" : "Hold for five minutes"}
      </button>
    </section>
  );
}
