// 后台和所有侧栏共享同一把扩展来源的 Web Lock。窗口关闭时浏览器自动释放锁。
(function attachStoreReview(root) {
  const countKey = "storeReviewCompletedFills";
  const decisionKey = "storeReviewDecision";
  const threshold = 10;

  async function completed(storage) {
    const saved = await storage.get([countKey, decisionKey]);
    if (saved[decisionKey]) return false;
    const count = Number.isInteger(saved[countKey]) ? saved[countKey] : 0;
    if (count >= threshold) return true;
    await storage.set({ [countKey]: count + 1 });
    return count + 1 === threshold;
  }

  async function present(storage, locks, presentIfCurrent) {
    return locks.request(decisionKey, async () => {
      if ((await storage.get([decisionKey]))[decisionKey]) return true;
      // 在锁内由侧栏再次确认标签、填写结果和遮挡状态。无法展示时保留资格。
      if (!await presentIfCurrent()) return false;
      await storage.set({ [decisionKey]: "shown" });
      return true;
    });
  }

  async function open(storage, locks, openTab) {
    return locks.request(decisionKey, async () => {
      await openTab();
      try {
        await storage.set({ [decisionKey]: "opened" });
      } catch {
        // 已打开商店，单独重试持久化，避免重复创建标签页。
        try { await storage.set({ [decisionKey]: "opened" }); }
        catch { return { opened: true, saved: false }; }
      }
      return { opened: true, saved: true };
    });
  }

  const api = { completed, present, open };
  root.ResumeProStoreReview = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
