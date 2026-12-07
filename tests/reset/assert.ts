// The one check the reset page's tests use, kept here so the tests need nothing from the network.
// Objects compare by content: the order of their keys doesn't matter.
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, canonical((v as Record<string, unknown>)[k])]));
  }
  return v;
}

export function assertEquals(actual: unknown, expected: unknown, what = "value"): void {
  const a = JSON.stringify(canonical(actual), null, 1);
  const e = JSON.stringify(canonical(expected), null, 1);
  if (a !== e) throw new Error(`${what}\n  got:  ${a}\n  want: ${e}`);
}
