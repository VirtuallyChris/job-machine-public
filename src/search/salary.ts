/**
 * Pay, read from a listing's text when the board does not give it as data.
 * Annual figures as-is, "K" multiplied out, hourly rates annualised at 2,080
 * hours. Anything implausible for a yearly salary is ignored.
 */

export interface Pay {
  min: number | null;
  max: number | null;
  text: string | null;
}

const NUM = String.raw`\$\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?([kK])?`;
// "per year" may follow either number: "$197,500 per year - $250,000 per year".
const UNIT = String.raw`(?:\s*(?:USD|annually|per year|/year|/yr|a year|per annum|per hour|/hour|/hr|an hour|hourly))?`;
// The second number's "$" is often left out after a dash ("$150 - 180K"), but
// "and" needs it on both ("between $X and $Y"), or "$150,000 and 401k" would read as a range.
const RANGE = new RegExp(
  `${NUM}${UNIT}\\s*(?:(?:-|–|—|to)\\s*(?:USD\\s*)?${NUM.replace(String.raw`\$`, String.raw`\$?`)}|and\\s*${NUM})${UNIT}`,
  "i",
);
const SINGLE = new RegExp(`${NUM}${UNIT}`, "i");

function toNumber(raw: string, k: string | undefined): number {
  const n = Number(raw.replace(/,/g, ""));
  return k ? n * 1000 : n;
}

function annualise(n: number, hourly: boolean): number {
  return hourly ? Math.round(n * 2080) : Math.round(n);
}

const plausible = (n: number) => n >= 30_000 && n <= 1_500_000;

export function parsePay(text: string | null | undefined): Pay {
  if (!text) return { min: null, max: null, text: null };
  const range = RANGE.exec(text);
  if (range) {
    const hourly = /hour|\/hr|hourly/i.test(range[0]);
    const [second, secondK] = range[3] !== undefined ? [range[3], range[4]] : [range[5]!, range[6]];
    let a = toNumber(range[1]!, range[2]);
    let b = toNumber(second, secondK ?? range[2]);
    // "$150 - 180K": the K on the second number covers both
    if (!range[2] && secondK && a < 1000) a *= 1000;
    a = annualise(a, hourly);
    b = annualise(b, hourly);
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    if (plausible(lo) && plausible(hi)) return { min: lo, max: hi, text: range[0].trim() };
  }
  for (const m of text.matchAll(new RegExp(SINGLE.source, "gi"))) {
    const hourly = /hour|\/hr|hourly/i.test(m[0]);
    const n = annualise(toNumber(m[1]!, m[2]), hourly);
    if (plausible(n)) return { min: n, max: n, text: m[0].trim() };
  }
  return { min: null, max: null, text: null };
}

/** Format for the cards: "$150K–$180K". */
export function payLabel(min: number | null, max: number | null): string | null {
  const k = (n: number) => `$${Math.round(n / 1000)}K`;
  if (min && max && min !== max) return `${k(min)}–${k(max)}`;
  if (max || min) return k((max ?? min)!);
  return null;
}
