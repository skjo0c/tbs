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
