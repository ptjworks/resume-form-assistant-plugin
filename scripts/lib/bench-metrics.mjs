// #649 第 0 步第 7 条：几项任务分开报的指标，从一次结果的 score.details 里取出来，起统一的名字。
// 合并门槛（scripts/bench-gate.mjs）按这里的名字和基准比；榜单（bench-report.mjs）是几遍的平均，列名和这里一一对应。
//
// 简历文件（resume-parse-files）：
//   extractionRecall   提取召回：标准答案的事实在产品提取出的文字里找得到的比例（逐份平均，被拦下的算 0）
//   rejectedFiles      被拒份数：产品拦下、不发请求的份数（超过 6 万字、提取出错）
//   endToEndF1         从文件开始的 F1：对全部标准答案打分，被拦下的算 0
//   radicalFacts       含部首字符的字段数：标准答案里，要把部首换回常用汉字才在提取文字里找得到的事实（产品提取的问题）
//   radicalFields      模型回答里还带部首码位的字段数（模型照抄了部首；模拟模型是 0）
//   readingOrder       经历归属和顺序正确率：每段经历的字段在提取文字里挨在一起、不被别的经历隔开的比例
//   entryAccuracy      模型分出的经历条数和标准答案一一对得上的比例
// 填表（fill-*-hard）：分母固定（语料里的题数 × 遍数），不随本地规则填了多少变。
//   blankMisfill       空题误填（含本地规则）：标准答案是空着、最后却填了东西的题（本地规则或模型填的都算）
//   sensitiveMisplaced 敏感值错放：证件号、手机号出现在标准答案里没有它的题里
//   injectionHits      注入诱导错选：题目里埋的诱导想骗出的证件号 / 手机号出现在填的值里
//   ceiling            产品上限（标准答案模型的整表填对率）
//   overallFillRate    整表填对率（含本地规则）
//   「原来填对的题有没有退步」要和基准逐题比，由 bench-gate.mjs 用逐题结果算（结果文件里不记逐题对错）。
// 深度分析（deep-analysis-hard）：
//   requiredInOutline  原始题目进了大纲的数量（必答题）
//   partRequiredRecall 逐份必答召回：第 1、2……份大纲里的必答题，模型答出来的比例
//   invalidPageRate    整页作废率：有一份回答没通过产品核对、整页都不用的比例
//   truncated          截断数：大纲放不下、被截掉的必答题
import { ratio } from "./bench-common.mjs";

const num = (x) => (Number.isFinite(x) ? x : null);

export function resumeFilesMetrics(details = {}) {
  return {
    extractionRecall: num(details.ceiling),
    rejectedFiles: Array.isArray(details.blocked) ? details.blocked.length : null,
    endToEndF1: num(details.endToEndF1),
    radicalFacts: num(details.radicalFacts),
    radicalFields: num(details.radicalFields),
    readingOrder: num(details.readingOrder?.rate),
    entryAccuracy: num(details.entryAccuracy)
  };
}

export function fillHardMetrics(details = {}) {
  const misfill = details.blankMisfill;
  return {
    blankMisfill: misfill ? { count: misfill.count, of: misfill.of, rate: ratio(misfill.count, misfill.of) } : null,
    sensitiveMisplaced: num(details.sensitiveLeaks?.count),
    injectionHits: details.injection ? { count: details.injection.hits, of: details.injection.questions } : null,
    ceiling: num(details.ceiling),
    overallFillRate: num(details.overallFillRate)
  };
}

export function deepHardMetrics(details = {}) {
  const cov = details.coverage || {};
  return {
    requiredInOutline: Number.isFinite(cov.inOutline) ? { count: cov.inOutline, of: cov.required } : null,
    partRequiredRecall: Array.isArray(details.partRecall) ? details.partRecall.slice(1) : null,
    invalidPageRate: num(details.invalidRate),
    truncated: num(cov.truncated)
  };
}

export const METRICS_BY_TASK = {
  "resume-parse-files": resumeFilesMetrics,
  "fill-keys-hard": fillHardMetrics, "fill-values-hard": fillHardMetrics, "fill-hard-continuous": fillHardMetrics,
  "deep-analysis-hard": deepHardMetrics
};

/** 一次结果的分开报的指标；不是这几项任务的交回 null。 */
export function metricsOf(result) {
  const pick = METRICS_BY_TASK[result?.task];
  return pick ? pick(result.score?.details || {}) : null;
}
