# Lemon Squeezy → Stripe Managed Payments migration

**Status:** Done. Checkout moved to Stripe on December 22, 2026, and the Lemon Squeezy code was removed on
December 23, 2026. What is left is follow-up work, tracked in
[Phase 5 of the release checklist](../active/RELEASE_CHECKLIST.md#phase-5--payments-stripe-managed-payments).
Written November 25, 2026 from the Lemon Squeezy migration docs and the Stripe Managed Payments docs as of that
date (sources at the end). The sections below are a record: file names and open boxes reflect when they were written.

**Hard deadline:** **March 31, 2027.** On that date Lemon Squeezy stops processing every
transaction, including subscription renewals. Lemon Squeezy says it "won't be able to extend"
it.

## Progress

**Finished December 23, 2026**

- Deleted `ls-webhook.ts`, `LemonSqueezyConstants.ts`, `LemonCheckout.astro`, the `CHECKOUT_PROVIDER` switch,
  the `ls*` license metadata keys, and the generated `ls-logo.png` and `ls-favicon.png`. There is no rollback to
  Lemon Squeezy. Nathan deleted its webhook secret from Netlify.
- Deleted every test license from Keygen: 19 from the Stripe sandbox and the last two tied to Lemon Squeezy orders.
  The five sandbox subscriptions that were still active are canceled, and the sandbox webhook destination is disabled.
- Nathan pasted `legal/cla-intake/Code.gs` into the Apps Script editor.

Updated December 21, 2026. Covers §7 step 1, the first half of step 2, and most of step 3.

**Done**

- New **standard** Stripe account created for Fuzzy Nova LLC (US) through the Lemon Squeezy
  migration flow, separate from the Express account behind the Lemon Squeezy payouts (that one
  opens at `express.stripe.com`, is controlled by Lemon Squeezy, and is ineligible). Keep the
  Express account until the final payout and the tax documents are collected (§7 step 8).
- Account activated and Stripe Verified, MFA on, payout bank attached, phone verified.
  Public business name `ctrlyoke`, website `ctrlyoke.dev`, statement descriptor `CTRLYOKE.DEV`
  (shortened `CTRLYOKE`). The **legal** business name is the IRS entity-name string and must not
  be edited: Stripe requires it to match the IRS documents exactly.
- Migration Hub: **Copy to sandbox** done and the sandbox claimed by the new account. The Hub
  shows the migration as **Complete** with product, subscription, and customer mapping reports
  available to download. One sandbox ("ctrlyoke") remains and holds `ctrlyoke Pro` ($59) and
  `ctrlyoke Enterprise` ($4,499 per year). The empty default sandbox was deleted.
- Product tax code set to `txcd_10202003` (downloadable software, business use) on both sandbox
  products. The migration had copied `txcd_10202000`. The accountant confirmed the code on December 22, 2026.

**Built December 21, 2026** (§4.1–4.6)

- Constants split: `CheckoutConstants.ts`, `LegalVersion.ts`, `StripeConstants.ts`. The sandbox price ids
  are in `STRIPE_PRICE_IDS`. Live ids are `null` until Copy products runs.
- `create-checkout.ts`, `stripe-webhook.ts`, and `netlify/lib/license-fulfillment.ts` (shared with
  `ls-webhook.ts`). Keygen metadata gained the `stripe*` and neutral `subscription*` keys, with no `ls*`
  fallback readers. The renewal reminder and keygen alert read the new keys.
- Landing: `CHECKOUT_PROVIDER` in `config.ts` is **still `lemonsqueezy`**. Under `stripe`, Pro opens a
  terms dialog (`/pricing/accept/` without JavaScript) and Enterprise posts to `create-checkout`.
- Unit tests for signature verification, price routing, request validation, and refund detection.
- Not changed: `docs/pro/index.md`, `TRUST_PAGE.md`, legal documents, `RELEASE_CHECKLIST.md`. They change
  at cutover.
- Needs the sandbox to confirm: the `Stripe-Version` pin and `managed_payments[enabled]` on session
  create, the `invoice_payments` lookup for renewal refunds, and whether Stripe sandbox events reach
  the function with the live signing secret rejected. New env vars: `STRIPE_SECRET_KEY`,
  `STRIPE_WEBHOOK_SECRET`, plus optional `STRIPE_SANDBOX_SECRET_KEY` and `STRIPE_SANDBOX_WEBHOOK_SECRET`.

**Sandbox verification, December 21, 2026** (preview deploy of the `stripe-preview` branch, sandbox `acct_1UoqzWPIDBLgMDHn`)

- Preview deploys bundle the functions: the workflow's `netlify deploy` reads `netlify.toml`. Previews run
  only for non-main branches. The sandbox key and webhook secrets are set for the Deploy Previews
  scope, and CLI alias deploys do pick them up.
- Sandbox key: `netlify-checkout-sandbox`, with Checkout Sessions write plus Invoices, Charges and
  Prices read. Webhook destination `ctrlyoke-preview-fulfillment` sends the eight events on API
  version `2025-08-27.basil`. The Dashboard does not offer `2025-03-31.basil`, so
  `STRIPE_API_VERSION` is `2025-08-27.basil` and Managed Payments accepts it.
- Verified: Pro purchase (one license, acceptance metadata stamped by the server, `invoice.paid` with
  `billing_reason: manual` ignored), full refund (`charge.refunded` matched on the payment intent),
  Enterprise purchase (`customer.subscription.created` found the license by subscription id), and a
  dispute alert. A dispute can arrive before `checkout.session.completed`. The function returns 500
  until the license exists and Stripe's retry recovers it.
- The charge is in our account (not Link's), so refund and dispute events reach us. The customer sits
  on a separate `customer_account`, which bears on the Customer Portal check in §8.
- Not verified: a renewal (`invoice.paid` with `subscription_cycle`) and a renewal refund through the
  `invoice_payments` lookup, because Managed Payments customers can't be put on a test clock from
  Checkout. `consent_collection[terms_of_service]` and `custom_fields` are still untested.
- Sandbox fee data point: $2.01 on a $59.00 payment, with no tax withheld.

**Legal texts: approved December 22, 2026.** Six documents change: EULA 2.6, Enterprise Terms 1.2,
Privacy Policy 1.9, DPA 1.1, CLA 1.1, and a new Buyer Information page. The approved texts and checkout
wording are in the business Drive, not in this public repo (see "Where drafts and memos live" in
[legal/README.md](../../legal/README.md)).

### Work from the approved terms

The approved texts describe the finished state. **Adopt and publish them only when every build item below is
live, in the same deploy that flips `CHECKOUT_PROVIDER`.**

**Built December 21, 2026** (unit-tested and run end to end against fakes)

- [x] **Send Stripe nothing about the buyer.** The session has no metadata, no
      `customer_email`, and no subscription metadata.
- [x] **Acceptance records.** `create-checkout` saves the versions, exact wording, time,
      and Enterprise buyer fields in Netlify Blobs under the session id before returning the payment URL,
      and rejects a page that showed older wording or versions (409). `stripe-webhook` emails the record
      to billing@ after payment and then deletes it. `purge-acceptance-records` deletes unpaid ones after
      28 days, inside the 30 days Privacy Policy 1.9 promises.
- [x] **Enterprise billing contact** is the work email from our form, not the payer's email at Stripe
      (Enterprise Terms §1).
- [x] **Refund and withdrawal form** at `/refund/` with a confirm step, a dated email to the
      buyer, and an email to billing@ with the 14-day payment date. Until `CHECKOUT_PROVIDER` is `stripe`,
      the page only says to email billing@, because the current terms have no renewal refund.
- [x] **Refunds matched to the right term.** A full refund suspends the license only if it
      paid for the current term. Any full refund of an Enterprise charge also emails billing@, to cancel
      the subscription or review the refund.

- [x] **Metadata race at renewal.** `invoice.paid` and `customer.subscription.updated` arrive together, and
      one could overwrite the other's renewal date, so the next year's reminder would never send.
      `updateLicenseMetadata` now re-reads the license before writing, and the reminder falls back to the
      Keygen expiry once the recorded date has passed.

**To verify on a preview deploy**

- [x] A Pro and an Enterprise purchase with the new flow (December 22, 2026). Both sessions reached Stripe with
      empty metadata and no prefilled buyer data. `customer.subscription.created` can arrive before the
      license exists. The function answers 500, and Stripe's retry 17 seconds later succeeded.
- [x] A full refund of a first Enterprise payment (December 22, 2026). `invoice_payments` resolved to the
      invoice, and the event returned 200.
- [x] The billing@ copies of the acceptance records and the refund request (Nathan confirmed December 22,
      2026). They also prove that the deployed functions can read Netlify Blobs.
- [x] Purchase emails (the Enterprise one had its three attachments), server checks on the approved wording,
      and the refund form without JavaScript, on the preview (December 22, 2026). The new pages themselves were
      checked in a local build, because previews also run with `CHECKOUT_PROVIDER` on Lemon Squeezy.

**Built December 22, 2026 from the approved wording** (unit-tested and run end to end against fakes)

- [x] **Checkout wording** in `netlify/lib/checkout-agreement.ts`. The acceptance record stores everything
      the page showed, in order, with the ticked boxes marked and the next charge date filled in. The live
      Lemon Squeezy page keeps its own wording until cutover.
- [x] **Buyer Information page** at `/buyer-information/`. The site refuses to build with Stripe on until
      `SELLER_PHONE` is set.
- [x] **Purchase emails.** Pro: include the Buyer Information in full and confirm when the buyer asked for
      immediate delivery. Enterprise: include what was agreed and attach the accepted terms (Enterprise
      Terms §2).
- [x] **Renewal reminder** (Enterprise Terms §4(b)). It becomes due 40 days before renewal, which leaves ten
      days for retries. A late one extends the refund period, and billing@ hears about every late or failed
      one. Each new version of the EULA, Enterprise Terms, or DPA needs a change summary in
      `netlify/lib/terms-changes.ts`, or a test fails.
- [x] **Site copy:** pricing FAQ and Enterprise checkout bullets switch with `CHECKOUT_PROVIDER`.
      `docs/pro/index.md` and `TRUST_PAGE.md` have no switch, so their new text is in the cutover patch. Never write "free updates forever" or "lifetime updates".

**Cutover rehearsed December 22, 2026.** The steps (`CUTOVER.md`) and a patch with the remaining copy changes are
with the approved texts in the business Drive. The rehearsal adopted all five documents, passed
`check:legal`, and built the site.

**Operations (Nathan)**

- [x] Choose a phone number for the Buyer Information page (`SELLER_PHONE`): a Google Voice business line.

- [x] Block countries where Managed Payments does not handle tax (December 22, 2026). A live Radar Plus rule,
      "Block countries without Managed Payments tax coverage", refuses any payment whose billing country is
      missing or not among the 82 on [Stripe's list](https://docs.stripe.com/payments/managed-payments/tax-compliance).
      In the sandbox, the same rule blocked Brazil and let Germany pay.
      The buyer declares the billing country, so this is not a guarantee. `stripe-webhook` emails billing@ to
      refund any order that slips through, and `check-tax-countries` watches Stripe's list (see
      `STRIPE_RADAR_LITE_SWITCH_BACK.md`). Billing address updates are off in the live Customer Portal settings.
- [ ] Get Stripe Support to turn on its own country block too (asked December 22, 2026). Cutover does not wait for it.
- [ ] Turn off or archive every live Payment Link, since those skip the acceptance step.
- [ ] Add a billing@ filter that labels `[acceptance record]` and `[refund request]` emails and keeps them
      out of spam and cleanup. Acceptance records stay for the life of the license plus four years.
- [ ] Save copies of the current Stripe, Keygen, Netlify, and Resend data-protection terms.
- [x] Adopt all documents together through [the legal release process](../../legal/README.md).

**Handled by hand, on purpose**

- Issuing refunds in the Stripe Dashboard within 14 days of the request.
- Ending a renewed term early after day 30, or a pro-rata refund: suspend the license in Keygen and cancel
  the subscription. A partial refund never suspends automatically.
- A dispute finally lost: suspend the license only if the charge paid for the current term, and tell the
  buyer. An open dispute changes nothing.
- An Enterprise price increase: get the customer's agreement before the renewal charge (§4(c)).

**Standing commitments:** free security updates for at least two years after each Pro purchase, and English
only at launch. The Cyber Resilience Act work is tracked in `RELEASE_CHECKLIST.md`.

### Remaining migration steps

**Go-live order** (proposed December 22, 2026)

1. [x] Push `main`, so the live site has the new functions.
2. [ ] Nathan: get Stripe Support's reply (asked December 22, 2026) to confirm the 1.5% rate and turn on its own country
       block. The live Managed Payments page showed 3.5% on December 22, 2026. This does not hold up cutover: the
       Radar rule covers the block, and the rate only affects fees.
3. [x] Turn on Managed Payments in the live account. Status "Ready to use"; it showed no terms to accept.
4. [x] Run **Copy products** in live (once only), set the tax code to `txcd_10202003`, and archive any payment links.
5. [x] Create the live webhook destination (`ctrlyoke-live-fulfillment`) with the same eight events and API version as the sandbox one.
6. [x] Nathan: create the live restricted key, and put it and the webhook secret in Netlify, Production scope only.
7. [x] Put the live price ids in `STRIPE_PRICE_IDS` and deploy.
8. [x] Check live mode without paying (December 22, 2026). Stripe's Services Agreement prohibits testing in live
       mode with real payment details, so there is no live test purchase. The site created live Pro ($59) and
       Enterprise ($4,499 a year) checkouts, and a $0 invoice's `invoice.paid` event was signed correctly and
       returned 200. The first real order is the first full live run: check its webhooks, license, and emails.
9. [x] Cutover (December 22, 2026, commit `1be6a4b65`), after a full rehearsal on the preview site with one Pro and one
       Enterprise sandbox order. Still to do by hand: paste `legal/cla-intake/Code.gs` into the Apps Script editor.
10. [x] Unpublish the Lemon Squeezy products (December 22, 2026). Both are drafts, and their old checkout links return 404.
11. [x] Export Lemon Squeezy's records (December 22, 2026): orders, subscriptions, customers, and the one payout's receipt and
        invoice, in the business Drive under `Taxes/Lemon Squeezy records (2026)`.

- Live products and prices were copied December 22, 2026 with the Toolkit's one-time **Copy products**.
  The copy also created two live payment links, which are now deactivated.
- Live refund requests are set to **Email me for approval** (December 22, 2026). Stripe refunds eligible
  payments anyway if nobody answers its email within 48 hours.
- Live Toolkit steps not run yet: **Migrate your customers** (the customer report already lists
  records as "In Progress"), **Route new payments**, and
  **Migrate your subscriptions**. The Toolkit is installed in live mode, which should have
  started the 1.5% promotional rate. Confirm that in Stripe's Managed Payments pricing page.
- The core checkout and webhook are built and sandbox-tested as described above. "Work from the approved terms" lists what is left.
- Lemon Squeezy no longer sells anything: its products are unpublished, not deleted. Do **not** use the Hub step that closes
  Lemon Squeezy to new orders. It cannot be undone.

**Migration reports** (downloaded December 20, 2026; they hold customer data, so keep them out
of this repo, for example in the business Drive)

- Sandbox price ids, from the product mapping report. These are **sandbox** ids, and the
  report's payment links are `test_` links:

  | Product               | Lemon Squeezy variant | Sandbox price id                 |
  | --------------------- | --------------------- | -------------------------------- |
  | `ctrlyoke Pro`        | 2256371               | `price_1Uor88PIDBLgMDHnk4Bt6GLm` |
  | `ctrlyoke Enterprise` | 2256370               | `price_1Uor86PIDBLgMDHnzjJEDPHG` |

  Stripe product ids look like `ls-<ls product id>-<uuid>`. Live ids come from Copy products.

- Subscription report: **one** subscription, `eligible`, `pending`, with
  `stripe_subscription_id` blank until it migrates. Its columns include `ls_subscription_id`,
  `stripe_subscription_id`, `stripe_customer_id`, `migration_status`, `eligibility_status`,
  `opted_out`, and `run_opt_out_ends_at`.
- Customer report: **two** records, both belonging to Nathan (two email addresses), status
  "In Progress". No other customers appear. Nathan confirmed on December 20, 2026 that every
  Lemon Squeezy order is his own testing (Pro and Enterprise test orders from October) and that
  the one subscription was a smoke test, already canceled in Lemon Squeezy.

**Scope reduction: there are no real customers to migrate** (as of December 20, 2026)

Skip all of the following. If a real buyer appears on Lemon Squeezy before cutover, revisit this.

- The Toolkit steps **Migrate your customers** and **Migrate your subscriptions**. The customer
  records already listed are Nathan's, so ignore them. Never start a subscription batch.
- The `ls*` fallback readers in decision 4 and §4.4, and the "keep `ls*` readers until the last
  LS-era license renews" rule in §7 step 9. Write the neutral `subscription*` keys only.
- The parallel `ls-webhook` period (decision 6). Delete it, `LemonSqueezyConstants.ts`, and the
  Lemon Squeezy webhooks at cutover, since no refund or renewal can arrive from a real order.
- The March 1 refund-window deadline in §7. The only hard date left is March 31, 2027.

Still needed: the new checkout and webhook (§4), the legal updates for new buyers (§6), the live
Stripe products, the cutover, and the Lemon Squeezy exports (§7 step 8). Lemon Squeezy
order #4162423 (a Pro purchase on October 20, $63.72) is deliberately unrefunded: Nathan kept it
as an end-to-end payout test and accepts the cost. No action needed.

**Learned from the Lemon Squeezy migration guide** (read December 20, 2026)

- The Toolkit's **Copy products** runs once, only in the live Stripe account, and also creates
  live Payment Links. We create Checkout Sessions server-side (decision 1), so use the products
  and prices and archive the links. Don't also copy the sandbox links, because that duplicates
  them.
- Products imported from Lemon Squeezy keep **the same product ids in live mode**, but their price ids
  differ, so `STRIPE_PRICE_IDS` lists both sets.
- Customer migration takes up to 72 hours and may create duplicates. Historical orders do not
  migrate.
- Subscription migration is batch-based: map each Lemon Squeezy product to a live Stripe product,
  start a batch, and customers get a 14-day notice and can opt out. A subscription status of
  "Eligible but not for Managed Payments" means moving to Stripe Billing **without** Managed
  Payments, which makes Fuzzy Nova the merchant of record. Don't choose it.
- Closing Lemon Squeezy to new orders is irreversible and happens at the subscription-mapping
  stage. Do it only after new purchases run through Stripe.

## 1. What is happening

Lemon Squeezy (our checkout and merchant of record since launch) is shutting down. Its
replacement is **Stripe Managed Payments**, a merchant-of-record mode of Stripe Checkout and
Payment Links. Fuzzy Nova is the seller and licensor. **Sold through Link, LLC** is the
merchant of record for self-serve transactions.

| Date              | Event                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| November 16, 2026 | Lemon Squeezy closes new users and new store sign-ups (our store is unaffected).                 |
| December 2, 2026  | Migration tooling opens at `app.lemonsqueezy.com/migration` for eligible stores.                 |
| Mid-January 2027  | Lemon Squeezy's recommended latest date to _start_ migrating (it takes 4–8 weeks).               |
| March 31, 2027    | Lemon Squeezy stops all transactions and renewals, and dashboard access ends.                    |
| December 1, 2027  | Promotional Managed Payments fee (1.5%) ends. It starts when the migration toolkit is installed. |

**Fees.** Lemon Squeezy charges 5% + 50¢. Managed Payments charges 3.5% of the tax-inclusive
total, plus Stripe's normal processing fees and Stripe Billing fees on subscriptions. Until
December 1, 2027 the 3.5% drops to 1.5%. Installing the toolkit early (December 2026) gets the
longest promotional window.

## 2. What this means for ctrlyoke

### 2.1 Licensing is not affected

The migration docs warn that Managed Payments has no license-key system, and that customers
"may lose access to their license keys" after March 31, 2027. **This does not apply to us.**
Lemon Squeezy's "Generate license keys" is off on both products (`RELEASE_CHECKLIST.md` §5.1).
Every license is a **Keygen** license minted by our own webhook, and activation and validation
in the extension and CLI (`src/license/LicenseService.ts`) talk only to Keygen. Existing Pro
and Enterprise keys keep working through and after the shutdown, and **no extension, CLI or
VSIX change is required.**

### 2.2 What does have to move

Lemon Squeezy is only the checkout, the merchant of record, the customer billing portal, and the
event source for our Netlify glue. Everything that touches it:

| Area                        | Files                                                                                                                                                   | Lemon Squeezy dependency                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Webhook → Keygen glue       | `netlify/functions/ls-webhook.ts`                                                                                                                       | LS HMAC (`X-Signature`), LS event names and payloads, variant-id routing, `meta.custom_data`, `meta.test_mode` |
| Renewal reminder            | `netlify/functions/enterprise-renewal-reminder.ts`                                                                                                      | `lsSubscription*` metadata, LS status `"active"`, `LS_CUSTOMER_PORTAL_URL` in the email                        |
| Machine-count alert         | `netlify/functions/keygen-webhook.ts` (≈ line 183–190)                                                                                                  | Prints the `lsOrderId` and calls the LS order the holder of the legal name and address                         |
| Keygen metadata keys        | `netlify/lib/keygen.ts` (`LICENSE_METADATA_KEY`)                                                                                                        | `lsOrderId`, `lsSubscriptionId`, `lsSubscriptionStatus`, `lsSubscriptionRenewsAt`, `lsSubscriptionUpdatedAt`   |
| Test-mode guard             | `netlify/lib/test-mode-orders.ts` (+ `.test.mjs`, run by `test:packaging`)                                                                              | Takes LS `test_mode`                                                                                           |
| Shared constants            | `src/license/LemonSqueezyConstants.ts` (also listed in `knip.json`)                                                                                     | Store URL, portal URL, variant ids, checkout URLs. It also holds provider-neutral pieces (see §4.1)            |
| Landing checkout            | `landing/src/components/LemonCheckout.astro`, `landing/src/config.ts`, `landing/src/pages/pricing.astro`, `landing/src/pages/enterprise/checkout.astro` | Lemon.js overlay, `checkout[custom][…]` query params, LS checkout links                                        |
| Legal-version helper users  | `landing/src/pages/terms.astro`, `scripts/legal-archive.mjs`                                                                                            | Import `readLegalDocumentVersion` from `LemonSqueezyConstants.ts` (import path only)                           |
| Public copy                 | `docs/pro/index.md` (≈ line 80), pricing FAQ (`pricing.astro` ≈ line 81), Enterprise checkout copy                                                      | Names Lemon Squeezy as checkout and MoR                                                                        |
| Legal documents (versioned) | `PRIVACY.md` 1.8, `DPA.md` 1.0, `ENTERPRISE_TERMS.md` 1.1                                                                                               | Name Lemon Squeezy as MoR, as the portal, and as the webhook source (§6)                                       |
| Trust page                  | `TRUST_PAGE.md`                                                                                                                                         | Lists Lemon Squeezy as the payments provider                                                                   |
| Ops docs                    | `dev/active/RELEASE_CHECKLIST.md` Phase 5, `dev/backlog/CTRLYOKE_ACCOUNTS_PLAN.md` (≈ lines 225, 239)                                                   | Account inventory, webhook ids, secrets                                                                        |
| Brand assets                | `scripts/generate-app-icons.mjs` (`ls-logo.png`, `ls-favicon.png`)                                                                                      | LS store logo. Stripe needs its own icon and brand settings                                                    |

### 2.3 Our products and what Managed Payments changes for each

- **Pro — $59 one-time**, perpetual Keygen license, 30-day money-back guarantee.
  No ongoing billing, so existing Pro buyers need nothing. Only new sales move.
- **Enterprise — $4,499/year subscription**, 1-year Keygen policy, renewed by the webhook on each
  paid renewal invoice. **Existing Enterprise subscriptions must move to Stripe before their
  next renewal or before March 31, 2027, whichever comes first.** Otherwise the renewal never
  charges and the license expires at term end (Restrict Access expiration).

Managed Payments facts that shape the design:

- **Surfaces:** Payment Links, hosted Checkout Sessions, and embedded Checkout Sessions
  (`managed_payments[enabled]=true`, API version `2025-03-31.basil` or later). Elements,
  PaymentIntents and Connect are **not** supported. Custom domains are not supported on checkout.
- **Removed Checkout params:** `automatic_tax`, `tax_id_collection`, `customer_update[name|address]`,
  `invoice_creation`, `payment_method_types`, statement descriptors, and others. Stripe
  calculates tax itself and requires a name and billing address.
- **Metadata:** Session `metadata` and `subscription_data.metadata` carry no Managed Payments
  restriction. Stripe's general limit is 50 keys, 40-char keys, and 500-char values.
  `custom_fields` and `consent_collection.terms_of_service` are undocumented under Managed
  Payments.
- **Customer self-service** happens at **link.com** (order history, cancellation, payment method,
  billing address), not a store portal. `subscription.default_payment_method` cannot be set
  through the API.
- **Refunds** can be issued by us (Dashboard or API) **and by Stripe on its own**: within 60
  days in some cases, or when we don't answer a Stripe request within 48 hours. The webhook has
  to observe refunds rather than assume we initiated them.
- **Renewal emails** come from Link. The 12-month anniversary notice goes out 15 days before by
  default, with a 7-day minimum. That falls short of the 30 days `ENTERPRISE_TERMS.md` §4(b)
  promises, so **`enterprise-renewal-reminder` stays.**
- **Receipts and statements** read "Sold through Link" and `LINK.COM* <descriptor>`.
  Receipt settings in our Dashboard do not affect them.
- **No PayPal.** PayPal subscriptions cannot migrate, and those customers must re-purchase.
  India-issued cards need re-authorization. Other card subscriptions migrate without customers
  re-entering details, and customers get at least 14 days' notice.
- **Account type:** Express and Connect accounts are ineligible. The Stripe Express account
  behind our Lemon Squeezy payouts **cannot** be reused. We need a standard Stripe account for
  Fuzzy Nova LLC (US is an eligible location), created through
  `dashboard.stripe.com/register/managed_payments` or through the migration tooling.
- **Product tax code:** each product needs one. Candidates are `txcd_10202003` (downloadable
  software, business use) and `txcd_10103001` (SaaS, business use). Confirm with the accountant:
  ctrlyoke is downloadable software, licensed per machine through Keygen.

## 3. Decisions

1. **Checkout Sessions created server-side, not Payment Links.** A Payment Link would let a buyer pay
   without our acceptance step. A Netlify function checks the acceptance, creates the session, saves the
   acceptance record in our own storage under the session id, and returns `session.url`. The record is
   written by our server, not a browser-supplied query string, and none of it goes to Stripe.
2. **Stripe's embedded form replaces the Lemon.js overlay** (changed December 22, 2026; the cutover
   shipped with a redirect). Stripe now documents embedded Checkout for Managed Payments. Pro and
   Enterprise both open it in `CheckoutDialog.astro`, and `return_url` points at
   `POST_PURCHASE_PATH`. If Stripe's script can't load, the buyer goes to Stripe's hosted page
   instead, and the no-JavaScript form still redirects there. The form shows the order summary beside
   the payment fields only when its frame is at least 992px wide, so the window is either that wide or
   narrow, never in between.
3. **No Stripe SDK.** Keep the current dependency-free shape: Node 22 `fetch` against the REST
   API, and `node:crypto` for webhook verification. Verification means HMAC-SHA256 of
   `${t}.${rawBody}`, compared in constant time against each `v1=` entry of `Stripe-Signature`,
   with a 5-minute timestamp tolerance. Pin `Stripe-Version` on every request so a Dashboard
   default change cannot alter payloads.
4. **New provider-neutral Keygen metadata, old keys stay readable.** Add `stripeCustomerId`,
   `stripeCheckoutSessionId`, `stripePaymentIntentId`, `stripeSubscriptionId`, and
   `subscriptionStatus`/`subscriptionRenewsAt`/`subscriptionUpdatedAt` (a neutral name, written
   by the Stripe path). Never rewrite or drop `ls*` keys on existing licenses, because they are
   the historical link to the Lemon Squeezy order. Every reader (the renewal reminder, the
   keygen-webhook alert) prefers the new keys and falls back to the old ones.
5. **Route by Stripe price id.** This mirrors today's variant-id routing. `checkout.session.completed`
   does not include line items, so fetch `/v1/checkout/sessions/{id}/line_items` and map
   `price.id` to the Keygen policy through a `STRIPE_PRICE_IDS` table (sandbox + live), the same
   way `KEYGEN_POLICY_BY_LS_VARIANT` is built today. This also covers purchases the
   migration tooling or a Dashboard Payment Link creates, which carry no metadata of ours.
6. **Run both webhooks in parallel until Lemon Squeezy is gone.** `ls-webhook` keeps handling
   Lemon Squeezy refunds and renewals until March 31, 2027, then is deleted (§7, step 9).

## 4. Implementation

"Work from the approved terms" above is the current design wherever it differs from this section.
The implementation details below also record work already done in the sandbox.

### 4.1 Split the constants

- Move provider-neutral pieces out of `LemonSqueezyConstants.ts` into a new
  `src/license/CheckoutConstants.ts`: `ENTERPRISE_CHECKOUT_FIELD`, `CHECKOUT_TERMS_FIELD`,
  `ENTERPRISE_CHECKOUT_REQUIRED_FIELDS`, both acceptance-method strings,
  `ENTERPRISE_RENEWAL_NOTICE_DAYS`, and `readLegalDocumentVersion` (consider
  `src/license/LegalVersion.ts` for that last one, since it is not checkout-specific). Update
  `terms.astro`, `scripts/legal-archive.mjs`, the checkout pages, and `knip.json`.
- Add `src/license/StripeConstants.ts`: the pinned API version, `STRIPE_PRODUCT` (`pro`,
  `enterprise`), `STRIPE_PRICE_IDS: Record<"live" | "sandbox", Record<product, string>>`,
  and the customer self-service URL (link.com, or our own Stripe Customer Portal link if we
  configure one, see §8). None of these are credentials.
- `LemonSqueezyConstants.ts` shrinks to what `ls-webhook` still needs, and is deleted with it.

### 4.2 `netlify/functions/create-checkout.ts` (new)

`POST` with `{ product, accepted: [statement ids], shown, acceptance?: {…} }`:

1. Validate the body. Require every statement for the product, and reject with 409 when `shown` (the
   versions and wording the page displayed) differs from what the deployed function would record. For
   Enterprise, require the buyer fields, each ≤ 500 characters.
2. `POST /v1/checkout/sessions` with only `mode`, `managed_payments[enabled]=true`, the price id,
   `success_url`, and `cancel_url`. No metadata and no buyer data.
3. Save the acceptance record in our own storage under the session id. If that fails, return an error, so
   nobody can pay without a record.
4. Return `{ url }`. Rate-limited by IP.

Env: `STRIPE_SECRET_KEY` (restricted key: Checkout Sessions write, Prices read). Use a sandbox
key in preview deploys and `astro dev`, and the live key in production. This replaces the
`LS_CHECKOUT_MODE` switch in `landing/src/config.ts`.

### 4.3 `netlify/functions/stripe-webhook.ts` (new)

Extract the provider-agnostic license operations from `ls-webhook.ts` into
`netlify/lib/license-fulfillment.ts` first, so both webhooks call one implementation (DRY):
`issueLicense`, `revokeRefundedLicense`, `recordSubscriptionState`, `renewLicense`, the three
emails, and the internal alerts. Then `ls-webhook.ts` becomes a thin LS adapter, and
`stripe-webhook.ts` becomes a thin Stripe adapter.

| Stripe event                                              | Action                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checkout.session.completed`                              | If `payment_status === "paid"`, issue the license, idempotent on `stripeCheckoutSessionId`. Route by price id, email the acceptance record to billing@ (or alert billing@ if there is none), and store customer, payment intent and subscription ids.                                                                                                                                                                  |
| `checkout.session.async_payment_succeeded`                | Same as above (delayed payment methods).                                                                                                                                                                                                                                                                                                                                                                               |
| `customer.subscription.created` / `.updated` / `.deleted` | Record status and renewal date. Under API `basil`, `current_period_end` lives on the **subscription item**, not the subscription. Ignore events older than `subscriptionUpdatedAt`. Never suspend (Restrict Access expiration already handles term end).                                                                                                                                                               |
| `invoice.paid`                                            | Only when `billing_reason === "subscription_cycle"`, renew the license, idempotent on the invoice id (`lastRenewedInvoiceId`, reused). Under `basil` the subscription id is at `invoice.parent.subscription_details.subscription`.                                                                                                                                                                                     |
| `charge.refunded`                                         | Only when the charge is fully refunded (`charge.refunded === true`), suspend the license and send the refund email if the charge paid for the current term. Resolve the license by `stripePaymentIntentId` (Pro). For any subscription charge, resolve payment intent → invoice payment → invoice → subscription → license. **Verify the exact lookup path in the sandbox.** Stripe-initiated refunds arrive here too. |
| `charge.dispute.created` (new)                            | Email billing@ with the license id. Never suspend for an open dispute (EULA §6(e)). Lemon Squeezy gave us no dispute signal, so this is new coverage.                                                                                                                                                                                                                                                                  |

Test-mode guard: replace the `test_mode` argument with `!event.livemode`, keep the
`ALLOW_TEST_MODE_ORDERS` opt-in, and rename the helper (e.g. `shouldIssueNonLiveLicense`) with its
test. Sandboxes and live have **separate webhook signing secrets**. Accept both
(`STRIPE_WEBHOOK_SECRET`, `STRIPE_SANDBOX_WEBHOOK_SECRET`), the same way the one LS secret
covers both LS modes today.

Env: `STRIPE_WEBHOOK_SECRET`, `STRIPE_SANDBOX_WEBHOOK_SECRET`, `STRIPE_SECRET_KEY` (read access
to sessions, line items, invoices and charges), plus the existing `KEYGEN_ADMIN_TOKEN` and
`RESEND_API_KEY`.

### 4.4 Renewal reminder and Keygen alert

- `enterprise-renewal-reminder.ts`: read the neutral `subscription*` keys first, then fall back to
  `ls*` keys. Treat Stripe `active` (and `trialing`, if ever used) as "will renew", and
  `cancel_at_period_end === true` as "will not renew". Record that as a status, because Stripe
  keeps `status: active` until the period ends. The email's portal link becomes the Stripe-side
  self-service URL. Its wording must match the new `ENTERPRISE_TERMS.md` text (§6).
- `keygen-webhook.ts`: print the Stripe checkout session or customer id when present, and
  update the "it holds the legal name and address" wording. Under Stripe, the legal name and
  address are in the acceptance record emailed to billing@.

### 4.5 Landing site

Where this section sends the buyer to Stripe's page, decision 2 now applies: the payment form opens on
our page, and the redirect is only the fallback.

- Delete `LemonCheckout.astro`, plus `LEMON_JS_URL`, `LS_OVERLAY_CLASS`, `LS_OVERLAY_PARAMS`,
  `CHECKOUT_URL`, and `ENTERPRISE_LS_CHECKOUT_URL` from `config.ts`.
- Add one shared client helper (a small Astro component or module) that POSTs to
  `/.netlify/functions/create-checkout` and `location.assign`s the returned URL. Both
  `pricing.astro` and `enterprise/checkout.astro` use it. It shows an inline error on failure.
  The no-JavaScript fallback is a plain form POST to the same function, which then answers with
  a `303` redirect to the session URL.
- **Pro acceptance moves off the pricing card.** Today `pricing.astro` puts the EULA and Privacy
  checkbox on the card itself, because Lemon Squeezy's hosted checkout has no terms checkbox or
  custom fields and the Lemon.js overlay left no other place we control (commit `9db4ff61b`).
  Stripe does not remove that need: `consent_collection[terms_of_service]` is unconfirmed under
  Managed Payments, and it records consent against one Dashboard-configured URL, not the exact
  versions and wording accepted. So we keep our own checkboxes:
  - The Pro card shows a plain **Buy Pro — $59** button, with no checkbox, to keep the card
    focused on what the tier is.
  - Clicking it opens a small required step on our site (a `<dialog>`, before any Stripe
    redirect). It holds the same checkbox and links to the current EULA and Privacy versions,
    plus a **Continue to checkout** button that stays disabled until the box is checked.
  - Continue POSTs the ticked statements to `create-checkout` (§4.2) and
    `location.assign`s the returned Stripe URL. Closing the dialog abandons the purchase and
    creates no session.
  - No-JavaScript fallback: the button links to a minimal `/pricing/accept/` page with the same
    checkbox in a form that POSTs to the function and gets a `303` redirect. The current GET
    fallback records nothing, so this closes that gap.
  - The Enterprise checkout page already collects acceptance before the handoff. Update its
    terms links and disclosures to the approved wording.
- Copy: pricing FAQ ("Checkout is handled by Stripe, our merchant of record is Link…"), the
  Enterprise checkout bullets (≈ lines 46 and 134), `docs/pro/index.md`, and `TRUST_PAGE.md`.
  Mention that receipts and the card statement show **Link / LINK.COM**, so buyers don't
  dispute an unfamiliar charge.
- Gate the switch behind one flag (e.g. `CHECKOUT_PROVIDER` in `config.ts`). Then cutover is a
  single-line deploy, and rolling back to Lemon Squeezy stays possible until it shuts down.

### 4.6 Tests

- Unit tests (node `--test`, added to `test:packaging` beside `test-mode-orders.test.mjs`) for:
  - Stripe signature verification: valid, a tampered body, a stale timestamp, and multiple `v1`
    entries.
  - Price-id → policy routing.
  - The create-checkout body validation and server-side overwrite of the acceptance timestamp
    and versions.
  - Full vs. partial refund detection.
  - The neutral/`ls*` metadata fallback in the reminder's `dueRenewalDate`.
- Sandbox end to end (manual, recorded in the release checklist, as in LS Phase 5.3):
  - A Pro purchase gives exactly one license, a retried event gives no duplicate, and a full
    refund suspends it and sends the email.
  - An Enterprise purchase links the recorded assent to payment using the order reference.
    Missing records alert sales@. Exercise the renewal path with a representative paid invoice
    event and reconcile the first controlled live renewal.
  - Cancellation records the status, and the reminder skips that license.
  - A dispute sends an alert.

## 5. Migrating existing Enterprise subscriptions

The existing orders and canceled subscription are internal tests. Cutover covers new purchases.

## 6. Legal documents

The approved texts are in the business Drive. The build work they create is listed under Progress. Adopt
them on cutover day following [the legal release process](../../legal/README.md).

## 7. Sequence

> **Simplified December 20, 2026:** with no real customers, skip steps 7 and 9's `ls*` reader
> rule, and ignore the March 1 refund deadline below. Cutover can happen as soon as the checkout
> is built and smoke-tested.

The Pro refund window drives the ordering. A Lemon Squeezy order can be refunded only while
Lemon Squeezy is processing, so **new Pro sales must leave Lemon Squeezy by March 1, 2027.**
After that date every LS Pro order's 30-day guarantee expires before March 31.

1. **Now → December 2, 2026:** create the Stripe account for Fuzzy Nova LLC (standard, not
   Express), with MFA (passkey/TOTP, as for the other licensing vendors), the Mercury payout
   account, and brand settings. Ask the accountant to pick the tax code. Send the legal drafts
   to counsel (§6) now, because counsel review is the longest lead item.
2. **December 2+:** install the migration toolkit, which starts the 1.5% promotional rate. Let it
   build the Stripe sandbox copies of products. Record the sandbox price ids.
3. **December–January:** build §4.1–4.6 against the sandbox. Ship them behind the
   `CHECKOUT_PROVIDER` flag, with Lemon Squeezy still the live provider.
4. **By mid-January 2027:** start the Migration Hub flow for real. That means the live products
   and prices (record live price ids).
5. Live-mode smoke test: a real Pro purchase and refund, and a real Enterprise purchase
   (refund it afterwards), the same checklist as LS Phase 5.3 step 6.
6. **Cutover day (target: early February 2027, no later than March 1):** flip
   `CHECKOUT_PROVIDER` to Stripe, adopt the new legal versions, update the docs, pricing and
   trust page copy, and unpublish the Lemon Squeezy storefront and products. The storefront is
   directly purchasable (`RELEASE_CHECKLIST.md` header) and would otherwise keep taking LS
   orders.
7. No customer notices or subscription batch are needed. The store has only internal test orders.
8. **Before March 31:** export Lemon Squeezy orders, subscriptions and customers. Download the
   historical tax documents from the Lemon Squeezy payout account. Archive the Enterprise
   acceptance records: the LS order custom data **is** the acceptance record for every
   Enterprise order placed so far, so export it in a form that keeps the order id, the custom
   data, and the timestamps, and store it in the business Drive (not this repo; it holds
   customer legal-entity data). Confirm the final payout.
9. **After March 31, 2027:** delete `ls-webhook.ts`, `LemonSqueezyConstants.ts`, the LS webhook
   secret env var, the Lemon Squeezy webhooks, and the LS logo outputs in
   `generate-app-icons.mjs`. Keep the `ls*` metadata _readers_ until the last LS-era Enterprise
   license has renewed on Stripe. Update `RELEASE_CHECKLIST.md` Phase 5 and
   `CTRLYOKE_ACCOUNTS_PLAN.md`, then move this plan to `dev/implemented/`.

## 8. Open questions

- **Enterprise tax and invoicing.** VAT ID entry and reverse charge work in the sandbox
  checkout (December 21, 2026: German address, "I'm purchasing as a business", test VAT
  number, tax $0). The resulting Link "Tax Invoice" PDF shows Sold through Link, LLC with its
  EU OSS VAT number as seller, the buyer's business name and VAT ID, and a reverse-charge
  footnote. Stripe support says Managed Payments has no purchase-order field and no invoice or
  bank-transfer payment, so those buyers go to sales as direct sales. Ask the accountant
  to confirm how Fuzzy Nova would issue direct invoices and handle applicable taxes.
- **Customer Portal.** Stripe documents the portal as an additional self-service option for
  Managed Payments. Use Link as the default. Test the portal against the live account before
  offering it to buyers.
- **Pro pricing.** Compare the controlled live Stripe order's payout with the existing Lemon
  Squeezy test payout and confirm the rate shown in the Stripe account before deciding whether
  to change the $59 price.

## Sources

Read November 25, 2026:

- https://docs.lemonsqueezy.com/migration, `/migration/faq`, `/migration/comparison`,
  `/migration/digital-fulfillment`
- https://docs.stripe.com/payments/managed-payments, `/how-it-works`, `/set-up`, `/eligibility`,
  `/use-payment-links`, `/update-checkout`, `/tax-compliance`
- https://docs.stripe.com/api/checkout/sessions/create

Not yet read: https://www.lemonsqueezy.com/blog/saying-goodbye-to-lemon-squeezy,
https://docs.lemonsqueezy.com/help/orders/exporting-orders,
https://support.stripe.com/questions/managed-payments-pricing.
