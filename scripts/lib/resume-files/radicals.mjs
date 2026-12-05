// 部首码位换回常用汉字。
//
// Chromium 打 PDF 时，字体里「⻓」（U+2ED3，CJK 部首补充）和「长」（U+957F）共用一个字形，PDF 的 ToUnicode 就写成了部首码位。
// 用思源黑体 / Noto Sans SC、等线、或者网页默认的 sans-serif / serif 打出来的中文 PDF，复制或提取出来的「长」「门」「见」「页」
// 「高」「一」「人」「大」都是部首码位（见 tests/fixtures/resume-files/README.md）。康熙部首（U+2F00–U+2FD5）NFKC 能换回来，
// 但 CJK 部首补充（U+2E80–U+2EF3）几乎都不能；康熙部首里的「⼾」NFKC 还会换成繁体「戶」，而简体字体里它和「户」共用字形。
//
// 下面这张表是从 Windows 自带的 NotoSansSC-VF.ttf 和 Deng.ttf 的 cmap 里取的：部首码位和哪个 U+4E00–U+9FFF 的汉字指向同一个字形。
// 只放 NFKC 换不对的（CJK 部首补充全部，加上康熙部首的 ⼾）。其余康熙部首走 NFKC。
const TABLE = {
  0x2e82: "乛", 0x2e83: "乚", 0x2e85: "亻", 0x2e89: "刂", 0x2e8e: "兀", 0x2e8f: "尣", 0x2e90: "尢", 0x2e92: "巳", 0x2e93: "幺", 0x2e94: "彑",
  0x2e95: "彐", 0x2e96: "忄", 0x2e98: "扌", 0x2e99: "攵", 0x2e9b: "旡", 0x2e9e: "歺", 0x2e9f: "母", 0x2ea0: "民", 0x2ea1: "氵", 0x2ea2: "氺",
  0x2ea3: "灬", 0x2ea4: "爫", 0x2ea6: "丬", 0x2ea8: "犭", 0x2eab: "罒", 0x2ead: "礻", 0x2eaf: "糹", 0x2eb0: "纟", 0x2eb1: "罓", 0x2eb2: "罒",
  0x2eb9: "耂", 0x2eba: "肀", 0x2ebe: "艹", 0x2ec1: "虎", 0x2ec2: "衤", 0x2ec3: "覀", 0x2ec4: "西", 0x2ec5: "见", 0x2ec6: "角", 0x2ec8: "讠",
  0x2ec9: "贝", 0x2ecb: "车", 0x2ecc: "辶", 0x2ed0: "钅", 0x2ed1: "長", 0x2ed2: "镸", 0x2ed3: "长", 0x2ed4: "门", 0x2ed6: "阝", 0x2ed8: "青",
  0x2ed9: "韦", 0x2eda: "页", 0x2edb: "风", 0x2edc: "飞", 0x2edd: "食", 0x2edf: "飠", 0x2ee0: "饣", 0x2ee2: "马", 0x2ee3: "骨", 0x2ee4: "鬼",
  0x2ee5: "鱼", 0x2ee6: "鸟", 0x2ee7: "卤", 0x2ee8: "麦", 0x2ee9: "黄", 0x2eea: "黾", 0x2eeb: "斉", 0x2eec: "齐", 0x2eed: "歯", 0x2eee: "齿",
  0x2eef: "竜", 0x2ef0: "龙", 0x2ef1: "龜", 0x2ef2: "亀", 0x2ef3: "龟",
  0x2f3e: "户",
};

const RADICAL = /[⺀-⻿⼀-⿟]/gu;

/** 文字里的部首码位换成对应的常用汉字；别的字不动。 */
export function foldRadicals(text) {
  return String(text ?? "").replace(RADICAL, (ch) => TABLE[ch.codePointAt(0)] ?? ch.normalize("NFKC"));
}

/** 有几个部首码位（康熙部首 + CJK 部首补充）。 */
export function countRadicals(text) {
  return (String(text ?? "").match(RADICAL) || []).length;
}
