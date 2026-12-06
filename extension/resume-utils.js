(function initResumeProUtils(root, factory) {
  const api = factory();

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }

  if (root) {
    root.ResumeProUtils = api;
  }
})(typeof self !== "undefined" ? self : globalThis, function createResumeProUtils() {
  const RELEASE_PATH_PREFIXES = [
    "/TshyGO/resume-form-assistant-plugin/releases/",
    "/ptjworks/resume-form-assistant-plugin/releases/"
  ];

  function normalizeWhitespace(value) {
    return String(value ?? "")
      .replace(/[\t\f\v]+/g, " ")
      .replace(/ {2,}/g, " ")
      .trim();
  }

  function isCjkCharacter(value) {
    return /[\u2e80-\u2fdf\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/u.test(value);
  }

  function isHanCharacter(value) {
    return /^[\u2e80-\u2fdf\u3400-\u9fff\uf900-\ufaff]$/u.test(value);
  }

  function isSameFontHeight(leftHeight, rightHeight) {
    if (!(leftHeight > 0 && rightHeight > 0)) {
      return false;
    }
    const maxHeight = Math.max(leftHeight, rightHeight);
    return Math.abs(leftHeight - rightHeight) <= Math.max(1.5, maxHeight * 0.25);
  }

  function isSingleHanToken(token) {
    const trimmed = token.text.trim();
    return [...trimmed].length === 1 && isHanCharacter(trimmed);
  }

  /**
   * 合并同行分散对齐的单个汉字（如「陈  晓  明」「姓  名」）：
   * - 先在调用前把紧邻碎片拼成词，避免把「示范大学」「人工智能」边界的单字误合并；
   * - 第 2 个字可以跨过栏间制表符，但一旦跨过一次制表符就不再往后接字（这一串最多 2 个字）；
   * - 连续 3 字及以上且字距均匀（约 <= 2 倍字高）直接合并；混有更宽词间空隙时按空隙分段再判；
   * - 刚好 2 个单字时要求左右为行边、标点、不同字号或更宽间隔，避免合并紧邻单字字段。
   */
  function mergeDistributedHanTokens(tokens) {
    if (tokens.length < 2) {
      return tokens;
    }

    const merged = [];
    const mergeRun = (start, end) => {
      if (start === end) {
        merged.push(tokens[start]);
        return;
      }
      let combinedText = "";
      let maxHeight = 0;
      for (let idx = start; idx <= end; idx += 1) {
        combinedText += tokens[idx].text.trim();
        if (tokens[idx].fontHeight > maxHeight) {
          maxHeight = tokens[idx].fontHeight;
        }
      }
      merged.push({
        text: combinedText,
        startX: tokens[start].startX,
        endX: tokens[end].endX,
        fontHeight: maxHeight,
        gapBefore: tokens[start].gapBefore,
        sepBefore: tokens[start].sepBefore
      });
    };

    const tryCommitRun = (start, end, deferSecondOnReject = false) => {
      const length = end - start + 1;
      if (length < 2) {
        merged.push(tokens[start]);
        return false;
      }

      const gaps = [];
      for (let idx = start + 1; idx <= end; idx += 1) {
        gaps.push(tokens[idx].gapBefore);
      }

      if (length >= 3) {
        const minGap = Math.min(...gaps);
        const maxGap = Math.max(...gaps);
        const avgGap = gaps.reduce((sum, value) => sum + value, 0) / gaps.length;
        if (maxGap - minGap <= Math.max(2, avgGap * 0.35)) {
          mergeRun(start, end);
          return true;
        }
        let subStart = start;
        let split = false;
        for (let idx = start + 1; idx <= end; idx += 1) {
          const gap = tokens[idx].gapBefore;
          if (gap >= minGap * 1.45 && gap - minGap > 2) {
            split = true;
            tryCommitRun(subStart, idx - 1);
            subStart = idx;
          }
        }
        if (split) {
          tryCommitRun(subStart, end);
          return true;
        }
        for (let idx = start; idx <= end; idx += 1) {
          merged.push(tokens[idx]);
        }
        return false;
      }

      const innerGap = gaps[0];
      const leftToken = start > 0 ? tokens[start - 1] : null;
      const rightToken = end + 1 < tokens.length ? tokens[end + 1] : null;
      const leftGap = tokens[start].gapBefore;
      const rightGap = rightToken ? rightToken.gapBefore : Number.NaN;
      const leftBounded = !leftToken
        || !isSameFontHeight(leftToken.fontHeight, tokens[start].fontHeight)
        || (Number.isFinite(leftGap) && leftGap >= Math.max(innerGap * 1.5, innerGap + 2))
        || /[:：|｜/／]$/u.test(leftToken.text.trim());
      const rightBounded = !rightToken
        || !isSameFontHeight(tokens[end].fontHeight, rightToken.fontHeight)
        || (Number.isFinite(rightGap) && rightGap >= Math.max(innerGap * 1.5, innerGap + 2))
        || /^[:：|｜/／(（]/u.test(rightToken.text.trim());

      if (leftBounded && rightBounded) {
        mergeRun(start, end);
        return true;
      }
      if (deferSecondOnReject) {
        merged.push(tokens[start]);
      } else {
        merged.push(tokens[start], tokens[end]);
      }
      return false;
    };

    let index = 0;
    while (index < tokens.length) {
      if (!isSingleHanToken(tokens[index]) || !(tokens[index].fontHeight > 0)) {
        merged.push(tokens[index]);
        index += 1;
        continue;
      }
      let end = index;
      let crossedTab = false;
      while (end + 1 < tokens.length) {
        if (crossedTab) {
          break;
        }
        const prev = tokens[end];
        const next = tokens[end + 1];
        const refHeight = Math.max(prev.fontHeight, next.fontHeight);
        if (
          !isSingleHanToken(next)
          || !isSameFontHeight(prev.fontHeight, next.fontHeight)
          || (next.sepBefore === "\t" && end > index)
          || !Number.isFinite(next.gapBefore)
          || next.gapBefore < 0
          || next.gapBefore > Math.max(2, refHeight * 2.05)
        ) {
          break;
        }
        if (next.sepBefore === "\t") {
          crossedTab = true;
        }
        end += 1;
      }
      const committed = tryCommitRun(index, end, crossedTab);
      index = crossedTab && !committed ? index + 1 : end + 1;
    }

    return merged;
  }

  function horizontalSeparator(previousText, nextText, gap, fontHeight, lastFontHeight) {
    if (!previousText || !nextText || !Number.isFinite(gap)) {
      return "";
    }

    const refHeight = Math.max(Math.abs(fontHeight || 0), Math.abs(lastFontHeight || 0));

    // 同行大幅横向间隔（两栏、表格单元格、右对齐日期等）：无论是否汉字都用制表符隔开。
    if (refHeight > 0 && gap >= Math.max(8, refHeight * 2)) {
      return "\t";
    }

    if (/\s$/u.test(previousText) || /^\s/u.test(nextText)) {
      return "";
    }

    // 同行中等间隔（字段与内容、并排标签之间，大于约 0.75 倍字高）：中文也要补空格，避免粘连；
    // 标题字距（约 0.5 倍字高）不会误拆。
    if (refHeight > 0 && gap > refHeight * 0.75) {
      return " ";
    }

    const previousCharacter = previousText.at(-1);
    const nextCharacter = nextText.at(0);

    if (isCjkCharacter(previousCharacter) || isCjkCharacter(nextCharacter)) {
      return "";
    }

    return gap > Math.max(1, Math.abs(fontHeight || 0) * 0.08) ? " " : "";
  }

  function extractPageText(items) {
    const lines = [];
    let lineTokens = [];
    let lastY = null;
    let lastItemX = null;
    let lastEndX = null;
    let lastFontHeight = 0;

    const flushLine = () => {
      if (lineTokens.length) {
        const mergedTokens = mergeDistributedHanTokens(lineTokens);
        const segments = [];
        let segment = "";
        for (const token of mergedTokens) {
          if (!segment) {
            segment = token.text;
          } else if (token.sepBefore === "\t") {
            segments.push(segment);
            segment = token.text;
          } else {
            segment += token.sepBefore + token.text;
          }
        }
        if (segment) {
          segments.push(segment);
        }

        const normalized = segments
          .map((part) => normalizeWhitespace(part))
          .filter(Boolean)
          .join("\t");

        if (normalized) {
          lines.push(normalized);
        }
      }

      lineTokens = [];
      lastY = null;
      lastItemX = null;
      lastEndX = null;
      lastFontHeight = 0;
    };

    for (const item of Array.isArray(items) ? items : []) {
      const text = String(item?.str ?? "");

      if (!text.trim()) {
        if (item?.hasEOL) {
          flushLine();
        }
        continue;
      }

      const transform = item?.transform && typeof item.transform.length === "number" ? item.transform : [];
      const x = Number(transform[4]);
      const y = Number(transform[5]);
      const fontHeight = Number(item?.height) || Math.abs(Number(transform[3])) || 0;
      const refHeight = Math.max(fontHeight, lastFontHeight);
      const yThreshold = Math.max(2, fontHeight * 0.35, lastFontHeight * 0.35);
      const hasLine = lineTokens.length > 0;
      const yChanged = Number.isFinite(y) && Number.isFinite(lastY) && Math.abs(y - lastY) > yThreshold;
      const movedLeft = Number.isFinite(x)
        && Number.isFinite(lastEndX)
        && Number.isFinite(lastItemX)
        && (x - lastEndX) < -Math.max(4, refHeight)
        && x < lastItemX - Math.max(2, refHeight * 0.5);

      if (hasLine && (yChanged || movedLeft)) {
        flushLine();
      }

      const gap = Number.isFinite(x) && Number.isFinite(lastEndX) ? x - lastEndX : Number.NaN;
      const itemEndX = Number.isFinite(x) ? x + (Number(item?.width) || 0) : Number.NaN;
      if (lineTokens.length) {
        const previous = lineTokens[lineTokens.length - 1];
        const separator = horizontalSeparator(previous.text, text, gap, fontHeight, lastFontHeight);
        if (separator === "") {
          previous.text += text;
          if (Number.isFinite(itemEndX)) {
            previous.endX = itemEndX;
          }
          if (fontHeight > previous.fontHeight) {
            previous.fontHeight = fontHeight;
          }
        } else {
          lineTokens.push({
            text,
            startX: x,
            endX: itemEndX,
            fontHeight,
            gapBefore: gap,
            sepBefore: separator
          });
        }
      } else {
        lineTokens.push({
          text,
          startX: x,
          endX: itemEndX,
          fontHeight,
          gapBefore: Number.NaN,
          sepBefore: ""
        });
      }

      lastY = Number.isFinite(y) ? y : lastY;
      lastItemX = Number.isFinite(x) ? x : lastItemX;
      lastEndX = Number.isFinite(x) ? itemEndX : null;
      lastFontHeight = fontHeight;

      if (item?.hasEOL) {
        flushLine();
      }
    }

    flushLine();
    return lines.join("\n").trim();
  }

  async function extractPdfText(pdfjsLib, arrayBuffer, documentOptions = {}) {
    if (!pdfjsLib || typeof pdfjsLib.getDocument !== "function") {
      throw new Error("未找到 PDF 解析库。");
    }

    const data = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
    const loadingTask = pdfjsLib.getDocument({
      ...documentOptions,
      data
    });

    try {
      const document = await loadingTask.promise;
      const pages = [];

      for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
        const page = await document.getPage(pageNumber);
        const textContent = await page.getTextContent({ includeMarkedContent: false });
        const pageText = extractPageText(textContent.items);

        if (pageText) {
          pages.push(pageText);
        }

        page.cleanup?.();
      }

      document.cleanup?.();
      return pages.join("\n\n").trim();
    } finally {
      await loadingTask.destroy?.();
    }
  }

  function getPdfExtractionErrorMessage(error) {
    const name = String(error?.name ?? "");
    const message = String(error?.message ?? "").trim();

    if (name === "PasswordException") {
      return "PDF 已加密，暂时无法读取。请先移除密码，或改用 Word / TXT 简历。";
    }

    if (name === "InvalidPDFException" || name === "MissingPDFException") {
      return "PDF 文件无效或已损坏，请重新导出 PDF，或改用 Word / TXT 简历。";
    }

    if (/worker|dynamically imported module|module script|cmap|fetch/iu.test(message)) {
      return "PDF 解析组件加载失败，请在扩展管理页重新加载后重试。";
    }

    return "PDF 解析失败，请确认文件可以正常打开，或改用 Word / TXT 简历。";
  }

  function parseVersion(value) {
    const match = String(value ?? "")
      .trim()
      .match(/^v?(\d+(?:\.\d+){0,3})(?:-([0-9A-Za-z.-]+))?$/u);

    if (!match) {
      return null;
    }

    return {
      numbers: match[1].split(".").map(Number),
      prerelease: match[2] ? match[2].split(".") : []
    };
  }

  function comparePrerelease(left, right) {
    if (!left.length && !right.length) {
      return 0;
    }
    if (!left.length) {
      return 1;
    }
    if (!right.length) {
      return -1;
    }

    const length = Math.max(left.length, right.length);
    for (let index = 0; index < length; index += 1) {
      if (left[index] === undefined) return -1;
      if (right[index] === undefined) return 1;
      if (left[index] === right[index]) continue;

      const leftNumeric = /^\d+$/u.test(left[index]);
      const rightNumeric = /^\d+$/u.test(right[index]);

      if (leftNumeric && rightNumeric) {
        return Number(left[index]) > Number(right[index]) ? 1 : -1;
      }
      if (leftNumeric !== rightNumeric) {
        return leftNumeric ? -1 : 1;
      }
      return left[index].localeCompare(right[index], "en") > 0 ? 1 : -1;
    }

    return 0;
  }

  function compareVersions(leftValue, rightValue) {
    const left = parseVersion(leftValue);
    const right = parseVersion(rightValue);

    if (!left || !right) {
      throw new Error("版本号格式无效。");
    }

    const length = Math.max(left.numbers.length, right.numbers.length);
    for (let index = 0; index < length; index += 1) {
      const leftNumber = left.numbers[index] || 0;
      const rightNumber = right.numbers[index] || 0;

      if (leftNumber !== rightNumber) {
        return leftNumber > rightNumber ? 1 : -1;
      }
    }

    return comparePrerelease(left.prerelease, right.prerelease);
  }

  function isTrustedReleaseUrl(value) {
    try {
      const url = new URL(String(value ?? ""));
      const lowerPath = url.pathname.toLowerCase();
      return url.protocol === "https:"
        && url.hostname === "github.com"
        && !url.port
        && !url.username
        && !url.password
        && !lowerPath.includes("%2e")
        && !lowerPath.includes("%2f")
        && !lowerPath.includes("%5c")
        && RELEASE_PATH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
    } catch {
      return false;
    }
  }

  function summarizeReleaseBody(value) {
    const firstLine = String(value ?? "")
      .split(/\r?\n/u)
      .map((line) => line.replace(/^[#>*\-\s]+/u, "").trim())
      .find(Boolean);

    if (!firstLine) {
      return "包含功能改进和问题修复。";
    }

    return firstLine.length > 120 ? `${firstLine.slice(0, 117)}...` : firstLine;
  }

  function normalizeRelease(payload) {
    if (!payload || typeof payload !== "object" || payload.draft || payload.prerelease) {
      return null;
    }

    const version = String(payload.tag_name ?? "").trim();
    if (!/^v\d+\.\d+\.\d+$/u.test(version) || !isTrustedReleaseUrl(payload.html_url)) {
      return null;
    }

    return {
      version,
      url: payload.html_url,
      summary: summarizeReleaseBody(payload.body || payload.name)
    };
  }

  function latestPluginRelease(payload) {
    if (!Array.isArray(payload)) {
      throw new Error("GitHub Release 列表无效");
    }
    let latest = null;
    for (const item of payload) {
      const release = normalizeRelease(item);
      if (release && (!latest || compareVersions(release.version, latest.version) > 0)) {
        latest = release;
      }
    }
    return latest;
  }

  function shouldUseUpdateCache(checkedAt, now = Date.now(), intervalMs = 24 * 60 * 60 * 1000) {
    const timestamp = Number(checkedAt);
    return Number.isFinite(timestamp) && timestamp > 0 && now - timestamp >= 0 && now - timestamp < intervalMs;
  }

  function formatAiError(status, detail) {
    const suffix = normalizeWhitespace(detail);
    const messages = {
      400: "AI 请求格式或模型配置无效",
      401: "API Key 无效或无权访问该模型",
      402: "AI 账户余额不足",
      404: "AI 接口或模型未找到，请检查 API URL、模型名称或中转服务路由",
      429: "AI 请求过于频繁，请稍后重试"
    };
    const prefix = messages[status] || (status >= 500
      ? "AI 服务暂时不可用，请稍后重试"
      : `AI 请求失败（HTTP ${status}）`);

    return suffix && !suffix.startsWith("HTTP ") ? `${prefix}：${suffix}` : `${prefix}。`;
  }

  return {
    compareVersions,
    extractPageText,
    extractPdfText,
    formatAiError,
    getPdfExtractionErrorMessage,
    latestPluginRelease,
    normalizeRelease,
    parseVersion,
    shouldUseUpdateCache
  };
});
