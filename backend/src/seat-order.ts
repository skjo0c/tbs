// Numeric, so that A2 comes before A10.
const collator = new Intl.Collator("en", { numeric: true });

export const compareSeatLabels = (a: string, b: string) => collator.compare(a, b);
