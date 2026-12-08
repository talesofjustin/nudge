import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanRecipientName } from "./recipient";

// before -> after, synthetic examples shaped like card statement names.
const CASES: [string, string][] = [
  ["SHOPIFY* 570579075 DUBLIN", "SHOPIFY"],
  ["NOTION 86510BF3-0018 SAN FRA...", "NOTION"],
  ["MUSICBED 8003808154", "MUSICBED"],
  ["OPENAI *CHATGPT SUBSCR SAN ...", "OPENAI"],
  ["PAYPAL *GOOGLE GOOGLE 35314...", "GOOGLE"],
  ["GROK XAI", "GROK XAI"],
  ["ALBERT HEIJN 1234 AMSTERDAM", "ALBERT HEIJN"],
  ["7-ELEVEN", "7-ELEVEN"],
  ["3M NEDERLAND", "3M NEDERLAND"],
  ["SP GRAYBYTE", "SP GRAYBYTE"],
  ["SQ *COFFEE HOUSE", "COFFEE HOUSE"],
  ["AMZN MKTP NL*2K4Y1", "AMZN MKTP NL"],
  ["KAARTBIJDRAGE", "KAARTBIJDRAGE"],
  ["12345 6789", "12345 6789"],
  ["COFFEE", "COFFEE"],
];

for (const [before, after] of CASES) {
  test(`clean: ${before}`, () => assert.equal(cleanRecipientName(before), after));
}

test("cleaning is idempotent", () => {
  for (const [before] of CASES) {
    const once = cleanRecipientName(before);
    assert.equal(cleanRecipientName(once), once);
  }
});
