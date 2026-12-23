import type { ReservationItem } from "@tbs/shared";
import { formatPrice } from "./format.ts";

/** What a reservation chose in each tier, and what that costs. */
export function ReservationItems({ items }: { items: ReservationItem[] }) {
  return (
    <ul>
      {items.map(({ tierId, tierName, priceCents, quantity, seats }) => (
        <li key={tierId}>
          {quantity} × {tierName}
          {seats.length > 0 && ` (${seats.join(", ")})`}:{" "}
          {formatPrice(priceCents * quantity)}
        </li>
      ))}
    </ul>
  );
}
