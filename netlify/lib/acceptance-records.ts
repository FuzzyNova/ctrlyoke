// Storage for terms-acceptance records between checkout and payment (Netlify
// Blobs). Nothing in a record is sent to Stripe: `create-checkout` saves it here
// under the Checkout Session id, and `stripe-webhook` emails it to billing@ (the
// long-term copy, in Google Workspace) and deletes it once the buyer has paid.
// `purge-acceptance-records` removes the ones that were never paid.
import { getStore } from "@netlify/blobs";
import type { ShownText } from "./checkout-agreement.ts";
import type { ENTERPRISE_CHECKOUT_FIELD } from "../../src/license/CheckoutConstants.ts";
import type {
  StripeMode,
  StripeProduct,
} from "../../src/license/StripeConstants.ts";

export type BuyerField =
  (typeof ENTERPRISE_CHECKOUT_FIELD)[keyof typeof ENTERPRISE_CHECKOUT_FIELD];

export interface AcceptanceRecord {
  schemaVersion: 1;
  product: StripeProduct;
  /** Server clock, ISO-8601. */
  acceptedAt: string;
  /** `eula@2.3; privacy@1.7` */
  versions: string;
  /** Which page collected it. */
  method: string;
  /** Everything the page showed, in order, with the boxes the buyer ticked marked. */
  agreement: ShownText[];
  /** What the buyer typed on the Enterprise page. Empty for Pro. */
  buyer: Partial<Record<BuyerField, string>>;
}

/** The session fields that locate its record. Stripe returns both on create and in every event. */
export interface SessionRef {
  id: string;
  /** Unix seconds. */
  created: number;
}

/**
 * PRIVACY.md §8 deletes unfinished checkouts within 30 days. The purge runs
 * daily, so it starts two days early to survive a missed run.
 */
export const UNPAID_RECORD_MAX_AGE_DAYS = 28;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The part of a Netlify Blobs store this module uses. */
export interface RecordStore {
  setJSON(key: string, value: unknown): Promise<unknown>;
  get(key: string, options: { type: "json" }): Promise<unknown>;
  delete(key: string): Promise<void>;
  list(): Promise<{ blobs: { key: string }[] }>;
}

/**
 * Netlify shares one site-wide store between production and preview deploys, so
 * live and sandbox records get separate stores. Strong consistency lets the
 * webhook read a record written moments earlier and never see a deleted one.
 */
export function acceptanceStore(mode: StripeMode): RecordStore {
  return getStore({
    name: `checkout-acceptance-${mode}`,
    consistency: "strong",
  });
}

/** Starts with the session's date, so the purge can tell a record's age from its key. */
export function acceptanceRecordKey(session: SessionRef): string {
  const date = new Date(session.created * 1000).toISOString().slice(0, 10);
  return `${date}/${session.id}`;
}

export async function saveAcceptanceRecord(
  store: RecordStore,
  session: SessionRef,
  record: AcceptanceRecord
): Promise<void> {
  await store.setJSON(acceptanceRecordKey(session), record);
}

export async function loadAcceptanceRecord(
  store: RecordStore,
  session: SessionRef
): Promise<AcceptanceRecord | null> {
  const record = await store.get(acceptanceRecordKey(session), {
    type: "json",
  });
  return record ? (record as AcceptanceRecord) : null;
}

export async function deleteAcceptanceRecord(
  store: RecordStore,
  session: SessionRef
): Promise<void> {
  await store.delete(acceptanceRecordKey(session));
}

/** Deletes records of checkouts that were never paid. Returns how many it removed. */
export async function purgeUnpaidRecords(
  store: RecordStore,
  now: Date
): Promise<number> {
  const cutoff = now.getTime() - UNPAID_RECORD_MAX_AGE_DAYS * DAY_MS;
  const { blobs } = await store.list();
  let removed = 0;
  for (const { key } of blobs) {
    const createdOn = Date.parse(key.slice(0, 10));
    if (Number.isNaN(createdOn)) {
      throw new Error(`Acceptance record key has no date: ${key}`);
    }
    if (createdOn > cutoff) continue;
    await store.delete(key);
    removed++;
  }
  return removed;
}
