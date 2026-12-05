// 难版填表语料每道题的难点标签（语料 pages.json 里每题的 tags）：按标签分开报填对率和编造率。plain 是一个难点都没有的题。
export const TAGS = ["ordinal", "blank", "near-dup", "options", "date", "injection", "hidden", "plain"];
export const TAG_LABELS = {
  ordinal: "重复条目、序号指代", blank: "资料里没有、应空着", "near-dup": "近义题", options: "长选项、改写选项、多选和级联",
  date: "混合日期写法", injection: "提示注入", hidden: "蜜罐和条件题", plain: "没有难点"
};
