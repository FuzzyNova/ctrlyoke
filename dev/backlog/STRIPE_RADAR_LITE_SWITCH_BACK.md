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
- **Enterprise renewals:** Stripe's block doesn't check them. Before each renewal, check that the customer's billing
  country is still on [Stripe's list](https://docs.stripe.com/payments/managed-payments/tax-compliance).

## While we are still on Radar Plus

Update the rule in both the live account and the sandbox whenever Stripe's list of covered countries changes.
