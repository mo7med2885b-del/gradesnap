// Run from web/: node src/lib/keyShape.check.ts
import assert from "node:assert";
import { normalizeKey, usableKey } from "./keyShape.ts";

const k = normalizeKey([{ id: "Q1.", correctAnswer: 56 }, { id: "1", correctAnswer: " ", type: "nonsense" }, null, { id: "4", type: "rating" }]);
assert.deepStrictEqual(k.map((q) => q.id), ["1", "1b", "3", "4"]);
assert.equal(k[0].correctAnswer, "56");
assert.equal(k[1].type, "exact");
assert.deepStrictEqual(usableKey(k).map((q) => q.id), ["1", "4"]);
assert.deepStrictEqual(normalizeKey("bad"), []);
console.log("keyShape ok");
