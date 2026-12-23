import type { ChargeRequest, PaymentProvider } from "../src/payment-provider.ts";

/**
 * Records what it is asked to do. It succeeds unless told to decline, and a
 * test can replace `onCharge` or `onRefund` to make it pause, hang or fail.
 */
export interface FakeProvider extends PaymentProvider {
  /** Every charge asked for, whatever came of it. */
  charges: ChargeRequest[];
  /** The attempt ID of every refund asked for. */
  refunds: string[];
  onCharge: () => Promise<void>;
  onRefund: () => Promise<void>;
  /** Makes charges wait. `started` resolves when one is waiting. */
  pause(): { started: Promise<void>; resume: () => void };
}

export function createFakeProvider(): FakeProvider {
  const fake: FakeProvider = {
    charges: [],
    refunds: [],
    onCharge: async () => {},
    onRefund: async () => {},
    pause() {
      const started = Promise.withResolvers<void>();
      const resumed = Promise.withResolvers<void>();
      fake.onCharge = () => {
        started.resolve();
        return resumed.promise;
      };
      return { started: started.promise, resume: resumed.resolve };
    },
    async charge(request) {
      fake.charges.push(request);
      await fake.onCharge();
      return request.outcome === "decline" ? "declined" : "succeeded";
    },
    async refund(attemptId) {
      fake.refunds.push(attemptId);
      await fake.onRefund();
    },
  };
  return fake;
}
