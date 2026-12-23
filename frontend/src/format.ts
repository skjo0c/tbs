const dateTime = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

/** Shows a UTC time in the viewer's own time zone, and names the zone. */
export const formatDateTime = (iso: string) => dateTime.format(new Date(iso));

const price = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
});

export const formatPrice = (cents: number) => price.format(cents / 100);

/** Minutes and seconds, such as "4:05". Rounds up, so that "0:00" means over. */
export function formatCountdown(ms: number): string {
  const seconds = Math.ceil(ms / 1_000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
