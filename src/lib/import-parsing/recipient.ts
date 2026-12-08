// A clean merchant name from the text a card statement prints, so the same
// shop is the same recipient every month (rules and "Remember for" match on
// it). Conservative: anything unclear keeps the original text. Idempotent:
// cleaning a clean name changes nothing.

// Payment-processor prefixes that are not the merchant. Deliberately short;
// a two-letter prefix like "SP " is NOT stripped because it can be a real name.
const PROCESSOR_PREFIX = /^(?:PAYPAL|SQ|SUMUP)\s*\*\s*/i;

// A payment/order reference: a token with at least four digits, or a
// hyphenated hex-like id (86510BF3-0018). "7-ELEVEN" or "3M" are names.
function isReference(token: string): boolean {
  const t = token.replace(/[.…]+$/, "");
  const digits = (t.match(/\d/g) ?? []).length;
  if (digits >= 4) return true;
  return /^[0-9A-F]{4,}-[0-9A-F]{3,}$/i.test(t) && digits >= 2;
}

export function cleanRecipientName(raw: string): string {
  const original = raw.trim();
  let text = original.replace(PROCESSOR_PREFIX, "");
  // "SHOPIFY* 570579075 DUBLIN", "OPENAI *CHATGPT SUBSCR": the merchant is
  // what stands before the star.
  const star = text.indexOf("*");
  if (star > 0) text = text.slice(0, star);

  const kept: string[] = [];
  for (const token of text.split(/\s+/).filter(Boolean)) {
    // The reference, and the city/country the statement prints after it, go.
    if (isReference(token)) break;
    // A token cut off by the statement's column width ("FRA...") is not a name.
    if (/(?:\.{2,}|…)$/.test(token)) break;
    if (kept.length > 0 && kept[kept.length - 1].toLowerCase() === token.toLowerCase()) continue;
    kept.push(token);
  }
  const cleaned = kept.join(" ").trim();
  return cleaned.length >= 2 ? cleaned : original;
}
