/**
 * 将 CJK 部首补充区（U+2E80–U+2EFF）与康熙部首区（U+2F00–U+2FDF）的码位换回对应汉字。
 * 不对整段文本做 NFKC，避免误把全角标点、数字或连字改写成半角。
 *
 * 对照表数据来源：
 * Unicode 17.0.0 EquivalentUnifiedIdeograph.txt（Date: 2025-08-01）
 * https://www.unicode.org/Public/17.0.0/ucd/EquivalentUnifiedIdeograph.txt
 *
 * 取舍说明：
 * 1. U+2E80–U+2EFF（部首补充区）：完整采用 Unicode 17.0.0 EquivalentUnifiedIdeograph.txt 中的全部
 *    114 条映射（U+2E81–U+2EF3，不含无对应字的 U+2E80），包含 14 个映射到扩展 B/D 区的偏旁字符，
 *    保持与标准表 1-to-1 一致，确保输出不残留任何已映射部首码位。
 * 2. U+2F00–U+2FDF（康熙部首区）：214 个已分配码位（U+2F00–U+2FD5）的 NFKC 与 Unicode 17.0.0
 *    EquivalentUnifiedIdeograph.txt 完全一致；额外对 U+2F3E（⼾）单独覆盖为简体「户」（U+6237）而非
 *    繁体「戶」（U+6236），因为简体中文字体（思源黑体、等线等）将 ⼾ 与「户」共用字形，中文简历中的
 *    「用户」「门户」「户口」抽取时常落到此码位。
 *
 * SPDX-License-Identifier: Unicode-3.0
 *
 * UNICODE LICENSE V3
 *
 * COPYRIGHT AND PERMISSION NOTICE
 *
 * Copyright © 1991-2026 Unicode, Inc.
 *
 * Permission is hereby granted, free of charge, to any person obtaining a
 * copy of data files and any associated documentation (the "Data Files") or
 * software and any associated documentation (the "Software") to deal in the
 * Data Files or Software without restriction, including without limitation
 * the rights to use, copy, modify, merge, publish, distribute, and/or sell
 * copies of the Data Files or Software, and to permit persons to whom the
 * Data Files or Software are furnished to do so, provided that either (a)
 * this copyright and permission notice appear with all copies of the Data
 * Files or Software, or (b) this copyright and permission notice appear in
 * associated Documentation.
 *
 * THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
 * KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
 * MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
 * THIRD PARTY RIGHTS.
 *
 * IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
 * BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
 * OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
 * WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
 * ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
 * FILES OR SOFTWARE.
 *
 * Except as contained in this notice, the name of a copyright holder shall
 * not be used in advertising or otherwise to promote the sale, use or other
 * dealings in these Data Files or Software without prior written
 * authorization of the copyright holder.
 */

const RADICAL_OVERRIDES: Readonly<Record<number, string>> = {
  // Unicode 17.0.0 EquivalentUnifiedIdeograph.txt：CJK 部首补充区（U+2E81–U+2EF3，共 114 项）
  0x2e81: "厂", 0x2e82: "乛", 0x2e83: "乚", 0x2e84: "乙", 0x2e85: "亻", 0x2e86: "冂", 0x2e87: "𠘨", 0x2e88: "刀",
  0x2e89: "刂", 0x2e8a: "卜", 0x2e8b: "㔾", 0x2e8c: "小", 0x2e8d: "小", 0x2e8e: "兀", 0x2e8f: "尣", 0x2e90: "尢",
  0x2e91: "𡯂", 0x2e92: "巳", 0x2e93: "幺", 0x2e94: "彑", 0x2e95: "𫜹", 0x2e96: "忄", 0x2e97: "心", 0x2e98: "扌",
  0x2e99: "攵", 0x2e9b: "旡", 0x2e9c: "日", 0x2e9d: "月", 0x2e9e: "歺", 0x2e9f: "母", 0x2ea0: "民", 0x2ea1: "氵",
  0x2ea2: "氺", 0x2ea3: "灬", 0x2ea4: "爫", 0x2ea5: "爫", 0x2ea6: "丬", 0x2ea7: "牛", 0x2ea8: "犭", 0x2ea9: "王",
  0x2eaa: "𤴔", 0x2eab: "目", 0x2eac: "示", 0x2ead: "礻", 0x2eae: "𥫗", 0x2eaf: "糹", 0x2eb0: "纟", 0x2eb1: "罓",
  0x2eb2: "罒", 0x2eb3: "㓁", 0x2eb4: "冗", 0x2eb5: "𦉫", 0x2eb6: "羊", 0x2eb7: "𦍌", 0x2eb8: "𦍋", 0x2eb9: "耂",
  0x2eba: "肀", 0x2ebb: "聿", 0x2ebc: "肉", 0x2ebd: "𦥑", 0x2ebe: "艹", 0x2ebf: "艹", 0x2ec0: "艹", 0x2ec1: "虎",
  0x2ec2: "衤", 0x2ec3: "覀", 0x2ec4: "西", 0x2ec5: "见", 0x2ec6: "角", 0x2ec7: "𧢲", 0x2ec8: "讠", 0x2ec9: "贝",
  0x2eca: "𧾷", 0x2ecb: "车", 0x2ecc: "辶", 0x2ecd: "辶", 0x2ece: "辶", 0x2ecf: "邑", 0x2ed0: "钅", 0x2ed1: "長",
  0x2ed2: "镸", 0x2ed3: "长", 0x2ed4: "门", 0x2ed5: "𨸏", 0x2ed6: "阝", 0x2ed7: "雨", 0x2ed8: "青", 0x2ed9: "韦",
  0x2eda: "页", 0x2edb: "风", 0x2edc: "飞", 0x2edd: "食", 0x2ede: "𩙿", 0x2edf: "飠", 0x2ee0: "饣", 0x2ee1: "𩠐",
  0x2ee2: "马", 0x2ee3: "骨", 0x2ee4: "鬼", 0x2ee5: "鱼", 0x2ee6: "鸟", 0x2ee7: "卤", 0x2ee8: "麦", 0x2ee9: "黄",
  0x2eea: "黾", 0x2eeb: "斉", 0x2eec: "齐", 0x2eed: "歯", 0x2eee: "齿", 0x2eef: "竜", 0x2ef0: "龙", 0x2ef1: "龜",
  0x2ef2: "亀", 0x2ef3: "龟",
  // 康熙部首 U+2F3E（⼾）在简体字体中与「户」（U+6237）共用字形，避免 NFKC 转为繁体「戶」（U+6236）。
  0x2f3e: "户",
};

const RADICAL_BLOCK_RE = /[\u2e80-\u2eff\u2f00-\u2fdf]/gu;

/** 仅把康熙部首区和部首补充区字符换回正常汉字，保持其余字符与全角标点不变。 */
export function normalizeRadicals(text: string): string {
  return String(text ?? "").replace(RADICAL_BLOCK_RE, (ch) => {
    const code = ch.codePointAt(0)!;
    const mapped = RADICAL_OVERRIDES[code];
    if (mapped !== undefined) return mapped;
    return code >= 0x2f00 && code <= 0x2fdf ? ch.normalize("NFKC") : ch;
  });
}
