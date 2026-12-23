import type { Seat } from "@tbs/shared";

interface SeatMapProps {
  seats: Seat[];
  selected: string[];
  /** Whether another seat may be selected. Selected ones can always be deselected. */
  canSelectMore: boolean;
  onToggle: (label: string) => void;
}

export function SeatMap({ seats, selected, canSelectMore, onToggle }: SeatMapProps) {
  return (
    <div className="seat-map">
      {rowsOf(seats).map(([row, rowSeats]) => (
        <div key={row} role="group" aria-label={`Row ${row}`} className="seat-row">
          <span aria-hidden="true">{row}</span>
          {rowSeats.map(({ label, taken }) => {
            const isSelected = selected.includes(label);
            return (
              <button
                key={label}
                type="button"
                className={taken ? "seat taken" : "seat"}
                title={taken ? `${label}, taken` : label}
                aria-label={taken ? `${label}, taken` : label}
                aria-pressed={isSelected}
                disabled={taken || (!isSelected && !canSelectMore)}
                onClick={() => onToggle(label)}
              >
                {taken ? "×" : label.slice(row.length)}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** Groups seats by the letters their labels start with, keeping their order. */
function rowsOf(seats: Seat[]): [string, Seat[]][] {
  const rows = new Map<string, Seat[]>();
  for (const seat of seats) {
    const row = seat.label.replace(/\d+$/, "");
    const rowSeats = rows.get(row);
    if (rowSeats) rowSeats.push(seat);
    else rows.set(row, [seat]);
  }
  return [...rows];
}
