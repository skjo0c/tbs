import type { ConcertResponse, HoldRequest, HoldShortfall, Tier } from "@tbs/shared";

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

export const toHoldRequest = (
  concertId: string,
  { seats, quantities }: Selection,
): HoldRequest => ({
  concertId,
  seats,
  quantities: Object.entries(quantities)
    .filter(([, quantity]) => quantity > 0)
    .map(([tierId, quantity]) => ({ tierId, quantity })),
});

/** The part of the selection that a refreshed concert shows can no longer be chosen. */
export function findShortfall(
  selection: Selection,
  tiers: Tier[],
): HoldShortfall {
  const shortfall: HoldShortfall = { seats: [], tiers: [] };
  for (const tier of tiers) {
    if (tier.seated) {
      for (const { label, taken } of tier.seats) {
        if (taken && selection.seats.includes(label)) shortfall.seats.push(label);
      }
      continue;
    }
    const { id, name, available } = tier;
    const requested = selectedIn(tier, selection).quantity;
    if (requested > available) shortfall.tiers.push({ id, name, requested, available });
  }
  return shortfall;
}

/** Deselects the taken seats, lowers the short quantities, and keeps the rest. */
export function dropShortfall(
  selection: Selection,
  { seats, tiers }: HoldShortfall,
): Selection {
  const quantities = { ...selection.quantities };
  for (const { id, available } of tiers) {
    quantities[id] = Math.min(quantities[id] ?? 0, available);
  }
  return {
    seats: selection.seats.filter((label) => !seats.includes(label)),
    quantities,
  };
}

/** A message about each thing that `dropShortfall` drops. */
export const describeShortfall = ({ seats, tiers }: HoldShortfall): string[] => [
  ...seats.map((label) => `Seat ${label} was just taken, so it was deselected.`),
  ...tiers.map(({ name, available }) =>
    available === 0
      ? `${name} has none left, so your quantity was set to 0.`
      : `Only ${available} left in ${name}, so your quantity was reduced.`,
  ),
];
