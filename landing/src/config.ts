import {
  LS_CHECKOUT_URLS,
  LS_PRODUCT,
} from "../../src/license/LemonSqueezyConstants";
import {
  ENTERPRISE_CHECKOUT_PATH,
  POST_PURCHASE_PATH,
  SITE_URL,
} from "../../src/license/CheckoutConstants";

export { ENTERPRISE_CHECKOUT_PATH, POST_PURCHASE_PATH, SITE_URL };

/** Which provider's checkout the site sends buyers to. */
export const CHECKOUT_PROVIDER_ID = {
  LEMON_SQUEEZY: "lemonsqueezy",
  STRIPE: "stripe",
} as const;

type CheckoutProviderId =
  (typeof CHECKOUT_PROVIDER_ID)[keyof typeof CHECKOUT_PROVIDER_ID];

/**
 * The single cutover switch for the Stripe migration.
 * Stays `LEMON_SQUEEZY` until the live Stripe products exist and the live smoke
 * test passes. Flipping it is the whole cutover deploy, and flipping it back
 * rolls back while Lemon Squeezy still processes orders. Delete the Lemon
 * Squeezy branches and constants once it has shut down.
 */
export const CHECKOUT_PROVIDER =
  CHECKOUT_PROVIDER_ID.STRIPE as CheckoutProviderId;

/** Whether checkout runs through Stripe (see CHECKOUT_PROVIDER). */
export const USE_STRIPE_CHECKOUT =
  CHECKOUT_PROVIDER === CHECKOUT_PROVIDER_ID.STRIPE;

/**
 * Single pre-launch switch for the ctrlyoke site.
 *
 * While `LAUNCHED` is `false`:
 *  - Install / Buy CTAs render as disabled "Coming soon" controls (see components/Cta.astro)
 *  - the Enterprise checkout form at /enterprise/checkout/ is disabled (except under `astro dev`)
 *  - a pre-launch banner is shown and the site is set to `noindex` (see layouts/Layout.astro;
 *    the VitePress docs merged in at /docs/ read this too, in docs/.vitepress/config.mts)
 *
 * At launch, flip this to `true` (one change) to restore all CTAs, drop the banner,
 * and allow search indexing.
 */
export const LAUNCHED = true;

// SITE_URL (re-exported above) is the public origin of the site. The VitePress
// docs under /docs/ build their links back to the landing pages from it, because
// VitePress prefixes every root-relative link with its own `/docs/` base.

/** VS Code Marketplace listing — live once the extension is published. */
export const MARKETPLACE_URL =
  "https://marketplace.visualstudio.com/items?itemName=fuzzynova.ctrlyoke";

/** Opens the dashboard in a browser without VS Code; run from a project folder. */
export const SERVER_COMMAND = "npx ctrlyoke server --open";

/** Homepage section showing every way to install; the header button links here. */
export const INSTALL_SECTION_ID = "install";

/**
 * `astro dev` uses Lemon Squeezy's test-mode checkouts so purchases can be
 * exercised end to end with a test card; every built site uses live mode.
 */
const LS_CHECKOUT_MODE = import.meta.env?.DEV === true ? "test" : "live";

/** Lemon Squeezy checkout for ctrlyoke Pro (only rendered once `LAUNCHED`, via Cta.astro). */
export const CHECKOUT_URL = LS_CHECKOUT_URLS[LS_CHECKOUT_MODE][LS_PRODUCT.PRO];

/**
 * Lemon Squeezy checkout for ctrlyoke Enterprise. Buyers reach it only through
 * the terms-acceptance form at `ENTERPRISE_CHECKOUT_PATH`, which appends the
 * acceptance record as checkout custom data; never link to it directly.
 */
export const ENTERPRISE_LS_CHECKOUT_URL =
  LS_CHECKOUT_URLS[LS_CHECKOUT_MODE][LS_PRODUCT.ENTERPRISE];

/** Lemon Squeezy's overlay checkout script; Lemon Squeezy asks that it not be self-hosted. */
export const LEMON_JS_URL = "https://app.lemonsqueezy.com/js/lemon.js";

/** Class Lemon.js looks for on an anchor to open its checkout as an overlay. */
export const LS_OVERLAY_CLASS = "lemonsqueezy-button";

/**
 * Checkout-link options added only when the checkout opens as an overlay. The
 * overlay card has a fixed width, so hiding the product image and description
 * (which the buyer just read on our page) keeps it short; `dark` makes
 * Lemon.js draw its loading screen dark instead of white. The hosted-page
 * fallback keeps the defaults. The overlay's colors are set in the Lemon
 * Squeezy dashboard under Design → Overlay.
 */
export const LS_OVERLAY_PARAMS: Readonly<Record<string, string>> = {
  media: "0",
  desc: "0",
  dark: "1",
};

// POST_PURCHASE_PATH and ENTERPRISE_CHECKOUT_PATH (re-exported above) are shared
// with the create-checkout function. The Lemon Squeezy products' confirmation-modal
// and receipt buttons should link to POST_PURCHASE_PATH too (absolute), so
// storefront purchases find their way back.

/** Whether the Enterprise checkout form accepts submissions (always on under `astro dev` for testing). */
export const ENTERPRISE_CHECKOUT_ENABLED =
  LAUNCHED || import.meta.env?.DEV === true;
