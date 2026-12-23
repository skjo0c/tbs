import type { ConcertResponse, Tier } from "@tbs/shared";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { ApiError, getConcert } from "./api.ts";
import { formatDateTime, formatPrice } from "./format.ts";
import { LoadError } from "./load-error.tsx";
import { SeatMap } from "./seat-map.tsx";
import {
  emptySelection,
  MAX_TICKETS_PER_CONCERT,
  reconcile,
  selectedIn,
  setQuantity,
  toggleSeat,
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
    queryKey: ["concerts", id],
    queryFn: ({ signal }) => getConcert(id, signal),
    refetchInterval: ({ state }) => (isBadLink(state.error) ? false : REFRESH_MS),
    retry: (failures, error) => !isBadLink(error) && failures < 3,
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

/** The ID is malformed or unknown, so asking again will not help. */
const isBadLink = (error: Error | null) =>
  error instanceof ApiError && (error.status === 400 || error.status === 404);

function Concert({ concert }: { concert: ConcertResponse }) {
  const [selection, setSelection] = useState(emptySelection);
  const [messages, setMessages] = useState<string[]>([]);

  // Each refresh that changed something is checked against the selection once.
  // Setting state while rendering avoids showing a taken seat as selected.
  const [checked, setChecked] = useState(concert);
  if (concert !== checked) {
    setChecked(concert);
    const result = reconcile(selection, concert);
    setSelection(result.selection);
    if (result.messages.length > 0) {
      setMessages([...messages, ...result.messages]);
    }
  }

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
        {!concert.closed && (
          <SelectionSummary tiers={concert.tiers} selection={selection} />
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
}: {
  tiers: Tier[];
  selection: Selection;
}) {
  const chosen = tiers
    .map((tier) => ({ tier, ...selectedIn(tier, selection) }))
    .filter(({ quantity }) => quantity > 0);
  return (
    <section aria-label="Your selection">
      <p>
        {totalQuantity(tiers, selection)} of up to {MAX_TICKETS_PER_CONCERT}{" "}
        tickets selected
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
        Selecting tickets does not reserve them.
      </p>
    </section>
  );
}
