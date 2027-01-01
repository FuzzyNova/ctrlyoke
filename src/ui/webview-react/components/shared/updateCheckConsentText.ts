/**
 * The update question, as approved by a lawyer. Don't change any of it without
 * a new review and a new `UPDATE_CHECK_CONSENT_WORDING_VERSION`
 * (`src/utils/UpdateCheckState.ts`). The source of the wording is "Asking
 * first" in `dev/implemented/ABOUT_TAB_AND_SERVER_UPDATE_PLAN.md`.
 */
export const UPDATE_CHECK_CONSENT_TEXT = {
  title: "Check for updates automatically?",
  body: "ctrlyoke can contact the npm registry about once a day to see whether a new version is available. npm, Inc. (United States) receives this machine's IP address and the request for the ctrlyoke package. Fuzzy Nova LLC, the maker of ctrlyoke, receives nothing. You can change this at any time in Settings → About.",
  privacyPolicyLabel: "Privacy Policy",
  privacyPolicyUrl: "https://ctrlyoke.dev/privacy/",
  yes: "Yes, check automatically",
  no: "No",
} as const;
