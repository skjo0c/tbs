# Concert Ticket Booking

Lets people reserve and pay for concert tickets, such that the same ticket is never sold twice.

## Language

### Inventory

**Concert**:
A dated performance that tickets are sold for. It is closed to new holds once it has started.
_Avoid_: Event, show, gig

**Tier**:
A price level within a concert: VIP, Front Row or General Admission. It is either seated or unseated.
_Avoid_: Category, section, ticket type

**Ticket**:
One admission to one concert, belonging to one tier. In an unseated tier, tickets are interchangeable.
_Avoid_: Pass, inventory item

**Seat**:
The numbered place, such as "A12", that a ticket in a seated tier admits its owner to. General Admission has none.
_Avoid_: Spot, place

**Taken**:
Describes a seat that cannot currently be chosen, whether its ticket is held or sold.
_Avoid_: Unavailable, reserved

### Reserving

**Reservation**:
One user's claim on tickets for one concert, across one or more tiers. It is held, confirmed, cancelled or expired.
_Avoid_: Booking, order, purchase

**Hold**:
A reservation that is not yet paid for and whose five minutes have not run out. It guarantees the tickets, not their price.
_Avoid_: Lock, cart, pending reservation

**Confirmed**:
The final state of a reservation that was paid for in time. It cannot be cancelled.
_Avoid_: Booked, completed, paid

**Cancelled**:
The final state of a reservation whose user gave up the hold before paying.
_Avoid_: Released, refunded

**Expired**:
The final state of a reservation whose five minutes ran out before it was confirmed.
_Avoid_: Timed out, lapsed

### Paying

**Payment Attempt**:
One try at charging a user for a hold, at the total they were shown. A declined attempt leaves the hold in place.
_Avoid_: Transaction, payment

**Price Paid**:
The price of a confirmed reservation's tickets, fixed when its successful payment attempt began.
_Avoid_: Final price, locked price

**Refund**:
The return of a charge whose reservation did not become confirmed. Confirmed reservations are never refunded.
_Avoid_: Reversal, chargeback
