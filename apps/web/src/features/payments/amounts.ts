/**
 * An amount as a designer types it → integer cents, strictly: "1500", "1500.5", "1,500.00". Anything
 * else is refused rather than guessed ("1.234,56" is not $1.23, and "1500.005" is not $1,500.01),
 * because a charge is final and cents lost to a misread can't be collected later.
 */
export function centsFromTyped(text: string): number | null {
  const plain = text.trim();
  if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(plain)) return null;
  const [whole = "0", fraction = ""] = plain.replace(/,/g, "").split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}
