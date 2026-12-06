// 填表评测交给 ai-worker 的时钟。#649 B：一次一键填写从第一次请求算起 8 分钟后不再发新的请求，worker 按 performance.now() 算。
// 跑分时请求要排队等并发位（bench-models 每个模型、总共的并发上限），或者等 rolling 暂停结束，插件里没有这段等待；
// 这段时间这一页的时钟停着，worker 看到的只有这一页自己发请求、等回答和本地处理的时间。
// 怎么传：runPage 用 runWithClock 包住交给 complete 的调用，bench-models 把排队那段包在 notCounted 里、真正发请求那段包在 counted 里，
// 经 AsyncLocalStorage 找到这一页的时钟，中间的 desktopComplete、model-client 不用改。不在 runWithClock 里（单测、直接调 client）就什么都不做。
import { AsyncLocalStorage } from "node:async_hooks";

const current = new AsyncLocalStorage();

export function createPageClock(now = () => performance.now()) {
  let paused = 0;
  let since = null;
  // 同时有几段在停：一页的批次是一个接一个发的，重叠只在嵌套（notCounted 里套 counted）时出现。
  let depth = 0;
  const pausedMs = () => paused + (since === null ? 0 : now() - since);
  return {
    now: () => now() - pausedMs(),
    pause() {
      if (depth++ === 0) since = now();
    },
    // 返回这次有没有放开一段停（没在停就什么都不做）。
    resume() {
      if (depth === 0) return false;
      depth -= 1;
      if (depth === 0) {
        paused += now() - since;
        since = null;
      }
      return true;
    },
    pausedMs
  };
}

export const runWithClock = (clock, fn) => current.run(clock, fn);

// fn 运行期间（排队等并发位、等暂停结束）这一页的时钟停着。
export async function notCounted(fn) {
  const clock = current.getStore();
  if (!clock) return fn();
  clock.pause();
  try {
    return await fn();
  } finally {
    clock.resume();
  }
}

// notCounted 里面真正发请求、等回答的那段照常算。外面没在停就不动时钟。
export async function counted(fn) {
  const clock = current.getStore();
  const resumed = clock ? clock.resume() : false;
  try {
    return await fn();
  } finally {
    if (resumed) clock.pause();
  }
}
