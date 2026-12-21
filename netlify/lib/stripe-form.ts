// Stripe's REST API takes form-encoded bodies with bracketed keys
// (`metadata[key]=v`, `line_items[0][price]=p`) instead of JSON.

export type StripeFormValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | StripeFormValue[]
  | { [key: string]: StripeFormValue };

function appendEntries(
  out: [string, string][],
  prefix: string,
  value: StripeFormValue
): void {
  if (value === null || value === undefined) return;
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      appendEntries(out, `${prefix}[${index}]`, item)
    );
    return;
  }
  if (typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      appendEntries(out, `${prefix}[${key}]`, item);
    }
    return;
  }
  out.push([prefix, String(value)]);
}

/** Encodes nested objects and arrays the way Stripe expects; null and undefined are skipped. */
export function encodeStripeForm(params: {
  [key: string]: StripeFormValue;
}): string {
  const entries: [string, string][] = [];
  for (const [key, value] of Object.entries(params)) {
    appendEntries(entries, key, value);
  }
  return new URLSearchParams(entries).toString();
}
