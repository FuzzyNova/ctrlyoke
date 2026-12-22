# Go back to Radar Lite once Stripe blocks unsupported countries

**Trigger:** Stripe Support replies that its own country block for Managed Payments is on (asked December 22, 2026).

Until then, a Radar Plus rule in the live account does this job: "Block countries without Managed Payments tax
coverage". Radar Plus costs $0.07 per screened transaction, and we pay for it only to have that rule. Stripe's own
block covers the same countries, and Stripe keeps the list current.

Background: [Stripe's page on blocking these countries](https://support.stripe.com/questions/block-payments-from-tax-unsupported-countries)
and [the migration plan](STRIPE_MANAGED_PAYMENTS_MIGRATION_PLAN.md).

## Steps

Keep the Radar rule on until step 2 passes, so there is no gap.

1. [ ] Ask Support to confirm in writing that the block is on for the **live** account, and ask for it in the sandbox too.
2. [ ] Test it in the sandbox: turn off the sandbox's Radar rule, then try to pay with Brazil as the billing country
       (it should be refused) and with Germany (it should work). Never test live mode with a real card; Stripe
       prohibits it. If Support can't turn the block on in the sandbox, open a live checkout, choose Brazil, and see
       whether the page refuses it, without entering a card.
3. [ ] In the live Radar settings, turn off the rule, then switch the plan from Plus to Lite.
4. [ ] Check that Stripe's default block list rule is still on after the switch.
5. [ ] Turn the sandbox rule off for good, so the sandbox matches live.
6. [ ] Update the migration plan and move this file to `dev/implemented/`.

## Keep these after the switch

- **Billing address updates stay off** in the live Customer Portal settings. Stripe's block applies only at checkout,
  so a later address change could move a renewal to a country without tax coverage.
- **Enterprise renewals:** Stripe's block doesn't check them. The renewal check below does.

## Automatic checks to build

Fuzzy Nova is one person with a day job, so nothing here should need a routine manual check. Each check stays silent
when all is well, and emails billing@ only when there is something to do, saying what to do. They don't depend on
which Radar plan we use, so build them without waiting for Stripe.

1. [ ] **One list of covered countries** in `src/license/StripeConstants.ts`, copied from the cross-border list on
       [Stripe's tax page](https://docs.stripe.com/payments/managed-payments/tax-compliance). The checks below share it.
2. [ ] **Every order.** When `stripe-webhook` handles a paid checkout, compare `customer_details.address.country` with
       the list. If the country is missing or not covered, still deliver the license, and email billing@ to refund
       the order. This catches what the Radar rule or Stripe's block misses.
3. [ ] **Every Enterprise renewal.** `enterprise-renewal-reminder` already runs daily and acts 30 to 40 days before a
       renewal. Have it check the customer's current billing country too, and email billing@ if it isn't covered, while
       there is still time to talk to the customer. Needed before the first renewal (December 2027 at the earliest).
       First check which address Stripe uses for tax on a renewal, and that the live key can read it.
4. [ ] **Stripe's list changing.** A weekly scheduled function reads Stripe's tax page as Markdown (add `.md` to its
       address) and compares it with our list. Email billing@ with the countries added or removed, or if the page
       can't be read. While we are on Radar Plus, the email also includes the new rule text to paste into the live
       account and the sandbox.

Until check 2 exists, look at the billing country on each order by hand. Until check 4 exists, update the Radar rule
by hand when Stripe's list changes.
