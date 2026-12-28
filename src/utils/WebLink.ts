/**
 * Whether a dashboard link may be handed to the system to open. Only web and
 * email addresses qualify: schemes such as `command:` and `file:` would let
 * text in a prompt run or open something on the user's machine.
 */
export function isWebLinkHref(href: unknown): href is string {
  return (
    typeof href === "string" && /^(?:https?:\/\/|mailto:)[^\s]+$/i.test(href)
  );
}
