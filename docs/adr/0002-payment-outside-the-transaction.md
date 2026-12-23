# Payment runs outside the transaction, behind a saved attempt

Charging inside a database transaction would let a slow provider tie up connections and locks. Instead we save a payment attempt in a short transaction, charge the provider using the attempt ID as its idempotency key, then settle in a second short transaction. Only one attempt per reservation may be in progress, so parallel confirms cannot charge twice.

## Consequences

- The hold can expire or be cancelled during the charge. The hold is not extended: the charge is refunded and the reservation is not confirmed.
- A crash can leave an attempt in progress. The sweeper refunds attempts older than 60 seconds and retries failed refunds, so refunding must be safe to repeat and must do nothing if no charge happened.
- If the reply to the settling commit is lost, check whether the reservation was confirmed by this attempt before refunding, or the buyer keeps free tickets.
