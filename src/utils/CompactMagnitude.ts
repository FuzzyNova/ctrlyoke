/** Shared compact token-count units, ordered from smallest to largest. */
const TOKEN_COUNT_UNIT_LADDER = [
  { threshold: 1_000, divisor: 1_000, suffix: "k" },
  { threshold: 1_000_000, divisor: 1_000_000, suffix: "M" },
  { threshold: 1_000_000_000, divisor: 1_000_000_000, suffix: "B" },
] as const;

export interface CompactTokenMagnitudeOptions {
  decimalPlaces?: number;
  trimTrailingZero?: boolean;
  uppercaseSuffix?: boolean;
  /**
   * `down` truncates instead of rounding, so a progress count never reads
   * further along than it is (9,999 is `9.9k`, never `10k`).
   */
  rounding?: "nearest" | "down";
  /**
   * Keep the decimals only while the scaled value is under 10, so the result
   * stays three digits or fewer (`1.5k`, `12k`, `123k`).
   */
  decimalsBelowTenOnly?: boolean;
}

function scaleToUnit(
  value: number,
  divisor: number,
  options: CompactTokenMagnitudeOptions
): string {
  const scaled = value / divisor;
  const decimalPlaces =
    options.decimalsBelowTenOnly && scaled >= 10
      ? 0
      : (options.decimalPlaces ?? 1);
  if (options.rounding !== "down") return scaled.toFixed(decimalPlaces);
  // Scale the integer before dividing, so 2.3 doesn't floor to 2.2999.
  const factor = 10 ** decimalPlaces;
  return (Math.floor((value * factor) / divisor) / factor).toFixed(
    decimalPlaces
  );
}

/**
 * Format a non-negative token magnitude using the shared unit ladder. Unit
 * selection follows the rounded display value, so a result that reaches 1000
 * promotes to the next unit instead of displaying as 1000k/1000M.
 */
export function formatCompactTokenMagnitude(
  value: number,
  options: CompactTokenMagnitudeOptions = {}
): string {
  if (value < TOKEN_COUNT_UNIT_LADDER[0].threshold) return String(value);
  let unitIndex = 0;
  for (let index = 1; index < TOKEN_COUNT_UNIT_LADDER.length; index += 1) {
    if (value >= TOKEN_COUNT_UNIT_LADDER[index].threshold) {
      unitIndex = index;
    }
  }

  while (unitIndex < TOKEN_COUNT_UNIT_LADDER.length - 1) {
    const unit = TOKEN_COUNT_UNIT_LADDER[unitIndex];
    const rounded = Number(scaleToUnit(value, unit.divisor, options));
    if (rounded < 1_000) break;
    unitIndex += 1;
  }

  const unit = TOKEN_COUNT_UNIT_LADDER[unitIndex];
  let formatted = scaleToUnit(value, unit.divisor, options);
  if (options.trimTrailingZero) {
    formatted = formatted.replace(/\.0+$/, "");
  }
  const suffix = options.uppercaseSuffix
    ? unit.suffix.toUpperCase()
    : unit.suffix;
  return `${formatted}${suffix}`;
}
