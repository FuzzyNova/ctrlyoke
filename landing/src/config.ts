import {
  ENTERPRISE_CHECKOUT_PATH,
  SITE_URL,
} from "../../src/license/CheckoutConstants";

export { ENTERPRISE_CHECKOUT_PATH, SITE_URL };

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

/** Whether the Enterprise checkout form accepts submissions (always on under `astro dev` for testing). */
export const ENTERPRISE_CHECKOUT_ENABLED =
  LAUNCHED || import.meta.env?.DEV === true;
