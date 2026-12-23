import { setTimeout as sleep } from "node:timers/promises";
import type { PaymentOutcome } from "@tbs/shared";

export interface ChargeRequest {
  /** The idempotency key: repeating an attempt never charges it twice. */
  attemptId: string;
  amountCents: number;
  /** What a simulated payment should do. */
  outcome?: PaymentOutcome | undefined;
}

/** After a rejection, or no answer in time, a charge may still have happened. */
export interface PaymentProvider {
  charge(request: ChargeRequest): Promise<"succeeded" | "declined">;
  /**
   * Returns the attempt's charge. Safe to repeat. Does nothing if there was no
   * charge, and voids one that arrives later.
   */
  refund(attemptId: string): Promise<void>;
}

/** Moves no money, so there is nothing to remember or to return. */
export function createSimulatedProvider({
  declineRate,
}: {
  /** From 0 to 1: how often a payment without a chosen outcome is declined. */
  declineRate: number;
}): PaymentProvider {
  const respond = () => sleep(200 + Math.random() * 200);
  return {
    async charge({ outcome }) {
      await respond();
      const declined = outcome ? outcome === "decline" : Math.random() < declineRate;
      return declined ? "declined" : "succeeded";
    },
    async refund() {
      await respond();
    },
  };
}
