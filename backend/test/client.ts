import { randomUUID } from "node:crypto";
import type {
  ConcertResponse,
  ConfirmRequest,
  ErrorResponse,
  HoldRequest,
  MyReservationsResponse,
  ReservationResponse,
} from "@tbs/shared";
import { expect } from "vitest";
import { CONCERT, GENERAL } from "./inventory.ts";

export const ANA = "a0000000-0000-4000-8000-000000000001";
export const BEN = "b0000000-0000-4000-8000-000000000002";

/** A new request each time, unless it is given the key of an earlier one. */
export const postHold = (
  url: string,
  userId: string,
  body: unknown,
  key: string = randomUUID(),
) =>
  fetch(`${url}/reservations`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-User-Id": userId,
      "Idempotency-Key": key,
    },
    body: JSON.stringify(body),
  });

export const getReservation = (url: string, userId: string, id: string) =>
  fetch(`${url}/reservations/${id}`, { headers: { "X-User-Id": userId } });

export const listMine = async (url: string, userId: string) =>
  (
    await read<MyReservationsResponse>(
      await fetch(`${url}/me/reservations`, { headers: { "X-User-Id": userId } }),
      200,
    )
  ).reservations;

export async function read<T>(response: Response, status: number): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body as T;
}

/** Checks that a request was refused with this status and code. */
export async function readRefusal(response: Response, status: number, code: string) {
  const { error } = await read<ErrorResponse>(response, status);
  expect(error.code).toBe(code);
  return error;
}

export const getStatus = async (url: string, userId: string, id: string) =>
  (await read<ReservationResponse>(await getReservation(url, userId, id), 200)).status;

export const hold = async (
  url: string,
  userId: string,
  request: Omit<HoldRequest, "concertId">,
) =>
  read<ReservationResponse>(
    await postHold(url, userId, { concertId: CONCERT, ...request }),
    201,
  );

/** Holds each seat for a user of its own, because of the limit for one user. */
export const holdOnePerUser = (url: string, seats: string[]) =>
  Promise.all(
    seats.map(async (seat) => {
      const userId = randomUUID();
      const { id } = await hold(url, userId, { seats: [seat] });
      return { id, userId };
    }),
  );

export const general = (quantity: number) => ({
  quantities: [{ tierId: GENERAL, quantity }],
});

export async function availability(url: string) {
  const { tiers } = await read<ConcertResponse>(
    await fetch(`${url}/concerts/${CONCERT}`),
    200,
  );
  return Object.fromEntries(tiers.map(({ name, available }) => [name, available]));
}

/** Pays for one VIP seat. */
export const PAY_VIP = { totalCents: 10_000 };

/** A new request each time, unless it is given the key of an earlier one. */
export const postConfirm = (
  url: string,
  userId: string,
  id: string,
  body: ConfirmRequest,
  key: string = randomUUID(),
) =>
  fetch(`${url}/reservations/${id}/confirm`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-User-Id": userId,
      "Idempotency-Key": key,
    },
    body: JSON.stringify(body),
  });

export const postCancel = (url: string, userId: string, id: string) =>
  fetch(`${url}/reservations/${id}/cancel`, {
    method: "POST",
    headers: { "X-User-Id": userId },
  });
