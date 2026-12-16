/**
 * Beat labels the server-setup capture records and its composition cuts on.
 * Shared so a renamed beat breaks the typecheck instead of the render.
 */
export const SERVER_SETUP_TAKE = "setup";

export const SERVER_SETUP_BEATS = {
  /** The Bind address list opens, then All interfaces is picked. */
  BIND_OPEN: "bind-open",
  BIND_PICK: "bind-pick",
  HTTPS: "https",
  /** Generate self-signed certificate is pressed; the list of addresses follows. */
  CERT: "cert",
  CERT_DONE: "cert-done",
  RESTART: "restart",
  CONFIRM: "confirm",
  RUNNING: "running",
  QR: "qr",
  DONE: "done",
} as const;
