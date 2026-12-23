import type { ConcertResponse, Tier } from "@tbs/shared";

/** Across all of a concert's tiers together. */
export const MAX_TICKETS_PER_CONCERT = 10;

/** What the user has chosen. It reserves nothing. */
export interface Selection {
  /** Seat labels, in the order they were chosen. */
  seats: string[];
  /** The quantity for each unseated tier, by tier ID. */
  quantities: Record<string, number>;
}

export const emptySelection: Selection = { seats: [], quantities: {} };

export interface TierSelection {
  /** Empty for an unseated tier. */
  seats: string[];
  quantity: number;
}

export function selectedIn(tier: Tier, selection: Selection): TierSelection {
  if (!tier.seated) {
    return { seats: [], quantity: selection.quantities[tier.id] ?? 0 };
  }
  const seats = tier.seats
    .map(({ label }) => label)
    .filter((label) => selection.seats.includes(label));
  return { seats, quantity: seats.length };
}

export const totalQuantity = (tiers: Tier[], selection: Selection) =>
  tiers.reduce((total, tier) => total + selectedIn(tier, selection).quantity, 0);

export function toggleSeat(selection: Selection, label: string): Selection {
  const seats = selection.seats.includes(label)
    ? selection.seats.filter((seat) => seat !== label)
    : [...selection.seats, label];
  return { ...selection, seats };
}

export function setQuantity(
  selection: Selection,
  tierId: string,
  quantity: number,
): Selection {
  return {
    ...selection,
    quantities: { ...selection.quantities, [tierId]: quantity },
  };
}

export const totalCents = (tiers: Tier[], selection: Selection) =>
  tiers.reduce(
    (total, tier) =>
      total + tier.priceCents * selectedIn(tier, selection).quantity,
    0,
  );

/**
 * Drops whatever can no longer be chosen, with a message about each loss. A
 * closed concert loses everything, and its page already says why.
 */
export function reconcile(
  selection: Selection,
  { closed, tiers }: ConcertResponse,
): { selection: Selection; messages: string[] } {
  if (closed) return { selection: emptySelection, messages: [] };

  let next = selection;
  const messages: string[] = [];
  for (const tier of tiers) {
    if (tier.seated) {
      for (const { label, taken } of tier.seats) {
        if (!taken || !next.seats.includes(label)) continue;
        next = toggleSeat(next, label);
        messages.push(`Seat ${label} was just taken, so it was deselected.`);
      }
    } else if (selectedIn(tier, next).quantity > tier.available) {
      next = setQuantity(next, tier.id, tier.available);
      messages.push(
        tier.available === 0
          ? `${tier.name} has none left, so your quantity was set to 0.`
          : `Only ${tier.available} left in ${tier.name}, so your quantity was reduced.`,
      );
    }
  }
  return { selection: next, messages };
}
