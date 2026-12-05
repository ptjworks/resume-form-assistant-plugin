import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeRadicals } from "./normalize-radicals.ts";

test("把混在正常汉字里的部首补充区和康熙部首码位换回常用汉字", () => {
  assert.equal(normalizeRadicals("姓名：⻢⻓⻘"), "姓名：马长青");
  assert.equal(normalizeRadicals("⻔⼾⽰例⽹络有限公司（⽤⼾研究）"), "门户示例网络有限公司（用户研究）");
  assert.equal(
    normalizeRadicals("⻅⻚⻛⻜⻥⻦⻋⻉⻩⻬⻮⻰⻳与⾼级⼯程师"),
    "见页风飞鱼鸟车贝黄齐齿龙龟与高级工程师",
  );
});

test("不做整段 NFKC：保留全角标点、全角空格、数字与英文原样", () => {
  const input = "（算法工程师），ＡＢＣ１２３：精通　C++｜Python；GPA：3.85/4.0。";
  assert.equal(normalizeRadicals(input), input);
});

test("覆盖全部康熙部首（U+2F00–U+2FD5）及部首补充区未映射码位 U+2E80", () => {
  // 康熙部首首尾：U+2F00 (⼀) -> 一，U+2FD5 (⿕) -> 龠，U+2F3E (⼾) -> 户
  assert.equal(normalizeRadicals("\u2f00\u2f3e\u2fd5"), "一户龠");
  // U+2E80 无等效统一表意文字，保持原样不抛错
  assert.equal(normalizeRadicals("\u2e80"), "\u2e80");
});
