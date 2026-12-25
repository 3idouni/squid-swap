// What the amount fields accept. Run: npm run test:amount
import test from "node:test";
import assert from "node:assert/strict";
import { cleanAmount, parseAmount } from "../src/lib/format.ts";

const cases = [
  ["", ""], ["0", "0"], ["12", "12"], ["0.5", "0.5"], [".", "."], [".5", ".5"], ["5.", "5."],
  ["0,5", "0.5"], ["1,234.56", "1234.56"], ["1,234,567.8", "1234567.8"], [" 1 234.5 ", "1234.5"],
  ["a", null], ["12a", null], ["0.5 ETH", null], ["$5", null], ["-1", null], ["+1", null], ["1e5", null],
  ["1.2.3", null], ["1,2,3", null], ["1.234,56", null], ["0x10", null], ["١٢", null], ["<b>", null],
];
for (const [input, want] of cases) test(`${JSON.stringify(input)} gives ${JSON.stringify(want)}`, () => assert.equal(cleanAmount(input), want));

test("a cleaned amount is worth what was typed", () => {
  assert.equal(parseAmount(cleanAmount("1,234.56"), 6), 1_234_560_000n);
  assert.equal(parseAmount(cleanAmount("0,5")), 5n * 10n ** 17n);
});
