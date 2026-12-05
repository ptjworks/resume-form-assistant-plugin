import assert from "node:assert/strict";
import test from "node:test";
import { maskCommunityText, masksForLine } from "./privacy.ts";
import { matchedCompanies } from "./local.ts";

test("public copies mask private contact data and keep unrelated text intact", () => {
  const text = "联络：１３８-００００-０１２３\n邮箱：sample@example.test\n证件：11010119900101000X\n会议：https://meet.example.test/demo\n正文：字节跳动一面";
  assert.equal(maskCommunityText(text),
    "联络：［已遮盖］\n邮箱：［已遮盖］\n证件：［已遮盖］\n会议：［已遮盖］\n正文：字节跳动一面");
});

test("OCR fragments spanning multiple boxes are all masked and neighboring layout is kept", () => {
  const words = ["邮箱：", "sample", "@", "example", ".", "test", "一面记录"].map((text, index) => ({
    text, bbox: { x0: index * 50, y0: 250, x1: index * 50 + 45, y1: 275 },
  }));
  const masks = masksForLine(words);
  assert.deepEqual(masks.map(mask => mask.x), [47, 97, 147, 197, 247]);
  assert.ok(masks.every(mask => mask.y === 247 && mask.height === 31));
});

test("company matches are local, case insensitive, and honor the draft's removals", () => {
  assert.deepEqual(matchedCompanies("云杉一面", "提到了 Demo 和 云杉。", ["云杉", "DEMO", "Demo", "另一家"], ["云杉"]), ["DEMO"]);
});
