// PDF 简历的版式：每个版式把一个 person（people.mjs）排成一份 HTML，交给 Chromium 打印。
// 返回 { html, pdf }：pdf 是 Page.printToPDF 的额外参数（页眉页脚模板等），没有就是 {}。
//
// 版式故意用了网页简历常见的几种写法，它们在 PDF 里的文字顺序不一样（Chromium 按绘制顺序写文字，pdf.js 按这个顺序读）：
// - flex / grid 一行：标题和日期在同一行，按顺序画，读出来是一行；
// - float:right 的日期：浮动元素先于正文画，整页的日期会跑到页首；
// - position:absolute 的块：最后才画，跑到页尾；
// - grid 里按 DOM 顺序画，但位置由 grid-area 决定：DOM 顺序打乱（设计工具按图层导出）时，读出来的顺序就乱了。
import { fmtDate, fmtRange } from "./people.mjs";

export const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const LABELS = {
  zh: { education: "教育背景", work: null, project: "项目经历", research: "科研经历", campus: "校园经历", paper: "论文发表", patent: "专利", award: "获奖情况",
    skill: "专业技能", cert: "证书", summary: "自我评价", gpa: "GPA：", rank: "专业排名：", courses: "主修课程：" },
  en: { education: "Education", work: "Experience", project: "Projects", research: "Research", campus: "Activities", paper: "Publications", patent: "Patents",
    award: "Awards", skill: "Skills", cert: "Certifications", summary: "Summary", gpa: "GPA: ", rank: "Rank: ", courses: "Coursework: " },
  mixed: { education: "教育背景 Education", work: "实习经历 Internships", project: "项目经历 Projects", research: "科研经历 Research", campus: "校园经历 Activities",
    paper: "论文 Publications", patent: "专利 Patents", award: "获奖 Awards", skill: "技能 Skills", cert: "证书 Certificates", summary: "自我评价 Summary",
    gpa: "GPA：", rank: "排名 Rank：", courses: "主修课程：" },
};
const labels = (p) => LABELS[p.lang] || LABELS.zh;
const workLabel = (p) => labels(p).work || p.workGroup;

/** 基本信息里的几项，[标签, 值]；只放这个人有的。 */
export function contactPairs(p) {
  const en = p.lang === "en";
  return [
    [en ? "Phone" : "手机", p.phone], [en ? "Email" : "邮箱", p.email], [en ? "Location" : "现居地", p.city], [en ? "Website" : "个人主页", p.website],
  ].filter(([, v]) => v);
}
export function personalPairs(p) {
  return [["性别", p.gender], ["出生年月", p.birth?.value], ["政治面貌", p.politics], ["籍贯", p.hometown], ["身份证号", p.idNumber],
    ...(p.basicExtra || []).map((x) => [x.label || x.key, x.value])].filter(([, v]) => v);
}

/**
 * 各节的 HTML。head(title, sub, dates) 由版式决定经历标题行怎么排；只排这个人有的节。
 * 返回 [{ key, label, html }]，版式自己决定放哪一栏。
 */
export function sections(p, { head, bulletTag = "ul", paperStyle = "full" }) {
  const L = labels(p);
  const out = [];
  const range = (x) => (x.start && x.end ? fmtRange(p, x.start, x.end) : "");
  const list = (items) => (items.length ? `<${bulletTag} class="bl">${items.map((t) => `<li>${esc(t)}</li>`).join("")}</${bulletTag}>` : "");
  if (p.education?.length) {
    out.push({ key: "education", label: L.education, html: p.education.map((e) => {
      const sub = p.lang === "en" ? `${e.degree} in ${e.major}` : `${e.major}｜${e.degree}`;
      const detail = [e.gpa && `${L.gpa}${e.gpa}`, e.rank && `${L.rank}${e.rank}`].filter(Boolean).join("　");
      return `<div class="entry">${head(e.school, sub, range(e))}${detail ? `<p class="dt">${esc(detail)}</p>` : ""}${e.courses ? `<p class="dt">${esc(L.courses + e.courses)}</p>` : ""}</div>`;
    }).join("") });
  }
  if (p.work?.length) {
    out.push({ key: "work", label: workLabel(p), html: p.work.map((w) => `<div class="entry">${head(w.company, w.title, range(w))}${list(w.bullets)}</div>`).join("") });
  }
  for (const [key, field] of [["research", "research"], ["project", "projects"], ["campus", "campus"]]) {
    if (!p[field]?.length) continue;
    out.push({ key, label: L[key], html: p[field].map((x) => `<div class="entry">${head(x.name || x.org, x.role, range(x))}${x.desc ? `<p class="ds">${esc(x.desc)}</p>` : ""}</div>`).join("") });
  }
  if (p.papers?.length) {
    out.push({ key: "paper", label: L.paper, html: `<ol class="pp">${p.papers.map((x) => paperStyle === "full"
      ? `<li>${esc(x.authors)}. ${esc(x.title)}. <i>${esc(x.venue)}</i>, ${x.year}${x.tail ? `, ${esc(x.tail)}` : ""}.</li>`
      : `<li>${esc(x.title)}，${esc(x.venue)}，${x.year}</li>`).join("")}</ol>` });
  }
  if (p.patents?.length) out.push({ key: "patent", label: L.patent, html: `<ol class="pp">${p.patents.map((x) => `<li>${esc(x.title)}，申请号：${esc(x.number)}</li>`).join("")}</ol>` });
  if (p.awards?.length) out.push({ key: "award", label: L.award, html: `<ul class="aw">${p.awards.map((a) => `<li>${a.date ? `<span class="ad">${esc(fmtDate(a.date, p.dateStyle))}</span>　` : ""}${esc(a.name)}</li>`).join("")}</ul>` });
  if (p.skills?.length) out.push({ key: "skill", label: L.skill, html: `<ul class="sk">${p.skills.map((s) => `<li><b>${esc(s.label)}${p.lang === "en" ? ":" : "："}</b>${esc(s.display ?? s.value)}</li>`).join("")}</ul>` });
  if (p.certificates?.length) out.push({ key: "cert", label: L.cert, html: `<ul class="sk">${p.certificates.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` });
  if (p.summary) out.push({ key: "summary", label: L.summary, html: `<p class="ds">${esc(p.summary)}</p>` });
  return out;
}

const FONTS = {
  yahei: `"Microsoft YaHei", "微软雅黑", Arial, sans-serif`,
  noto: `"Source Han Sans SC", "Noto Sans SC", sans-serif`,
  deng: `"DengXian", "等线", sans-serif`,
  simsun: `"SimSun", "宋体", "Times New Roman", serif`,
  calibri: `Calibri, "Segoe UI", Arial, sans-serif`,
  georgia: `Georgia, "Times New Roman", serif`,
  mixed: `Arial, "Microsoft YaHei", sans-serif`,
  times: `"Times New Roman", "SimSun", serif`,
};
const page = (css, body, { lang = "zh", font }) => `<!doctype html><html lang="${lang === "en" ? "en" : "zh-CN"}"><head><meta charset="utf-8"><style>
@page { size: A4; margin: 14mm 15mm; }
* { box-sizing: border-box; }
html, body { margin: 0; }
body { font-family: ${FONTS[font] || font}; font-size: 10pt; line-height: 1.5; color: #222; }
h1, h2, h3, p, ul, ol { margin: 0; }
ul, ol { padding-left: 1.4em; }
.entry { margin: 0 0 6px; }
.dt, .ds { color: #333; }
${css}
</style></head><body>${body}</body></html>`;

const flexHead = (title, sub, dates) => `<div class="eh"><span><b>${esc(title)}</b>${sub ? `　${esc(sub)}` : ""}</span><span class="date">${esc(dates)}</span></div>`;

// ---- 1. 单栏 ----
export function single(p, { font = "yahei" } = {}) {
  const contacts = contactPairs(p).map(([k, v]) => `${esc(k)}：${esc(v)}`).join("　|　");
  const personal = personalPairs(p).map(([k, v]) => `${esc(k)}：${esc(v)}`).join("　|　");
  const body = `<header><h1>${esc(p.name)}</h1>${p.intent ? `<p class="intent">求职意向：${esc(p.intent)}</p>` : ""}<p>${personal}</p><p>${contacts}</p></header>
${sections(p, { head: flexHead }).map((s) => `<section><h2>${esc(s.label)}</h2>${s.html}</section>`).join("\n")}`;
  return { html: page(`
header { text-align: center; margin-bottom: 8px; } header h1 { font-size: 20pt; letter-spacing: 4px; } .intent { font-weight: bold; color: #1f4e79; }
h2 { font-size: 12pt; color: #1f4e79; border-bottom: 1.5px solid #1f4e79; margin: 10px 0 5px; }
.eh { display: flex; justify-content: space-between; } .date { color: #555; white-space: nowrap; }
`, body, { font }), pdf: {} };
}

// ---- 2. 左侧栏（grid，DOM 里侧栏在前）----
export function sidebarGrid(p, { font = "noto", sideKeys = ["skill", "cert", "award"] } = {}) {
  const all = sections(p, { head: flexHead });
  const side = all.filter((s) => sideKeys.includes(s.key));
  const main = all.filter((s) => !sideKeys.includes(s.key));
  const body = `<div class="wrap"><aside>
<div class="photo">照片</div><h1>${esc(p.name)}</h1>${p.intent ? `<p class="intent">${esc(p.intent)}</p>` : ""}
<h3>联系方式</h3><ul class="ct">${contactPairs(p).map(([k, v]) => `<li>${esc(k)}：${esc(v)}</li>`).join("")}${personalPairs(p).map(([k, v]) => `<li>${esc(k)}：${esc(v)}</li>`).join("")}</ul>
${side.map((s) => `<h3>${esc(s.label)}</h3>${s.html}`).join("")}
</aside><main>${main.map((s) => `<section><h2>${esc(s.label)}</h2>${s.html}</section>`).join("")}</main></div>`;
  return { html: page(`
@page { margin: 0; }
.wrap { display: grid; grid-template-columns: 64mm 1fr; min-height: 297mm; }
aside { background: #23395d; color: #fff; padding: 14mm 6mm; font-size: 9.5pt; } aside h1 { font-size: 18pt; margin: 6px 0 2px; }
aside h3 { font-size: 11pt; border-bottom: 1px solid #8fa8cc; margin: 12px 0 4px; } aside ul { padding-left: 1em; }
.photo { width: 30mm; height: 38mm; border: 1px solid #8fa8cc; display: flex; align-items: center; justify-content: center; color: #8fa8cc; }
.intent { color: #cfe0f5; } main { padding: 14mm 10mm 14mm 8mm; }
h2 { font-size: 12.5pt; color: #23395d; border-left: 4px solid #23395d; padding-left: 6px; margin: 0 0 6px; } section { margin-bottom: 10px; }
.eh { display: flex; justify-content: space-between; gap: 8px; } .date { color: #666; white-space: nowrap; font-size: 9pt; }
`, body, { font }), pdf: {} };
}

// ---- 3. 网页简历生成器式：日期 float:right、图标、技能条、二维码、水印 ----
export function builderFloat(p, { font = "noto", watermark = "", qr = "", photo = "" } = {}) {
  const floatHead = (title, sub, dates) => `<div class="eh"><span class="date">${esc(dates)}</span><b>${esc(title)}</b>${sub ? `<span class="role">${esc(sub)}</span>` : ""}</div>`;
  const all = sections(p, { head: floatHead });
  const icons = { 手机: "☎", 邮箱: "✉", 现居地: "⌂", 个人主页: "☍" };
  const body = `${watermark ? `<div class="wm">${esc(watermark)}</div>` : ""}
<header><div class="who"><h1>${esc(p.name)}</h1><p class="intent">求职意向：${esc(p.intent || "")}</p>
<p class="ct">${contactPairs(p).map(([k, v]) => `<span>${icons[k] || "•"} ${esc(v)}</span>`).join("")}</p>
<p class="ct">${personalPairs(p).map(([k, v]) => `<span>${esc(k)}：${esc(v)}</span>`).join("")}</p></div>
${photo ? `<div class="photo">${esc(photo)}</div>` : ""}</header>
${all.map((s) => `<section><h2><span>▍</span>${esc(s.label)}</h2>${s.html}</section>`).join("\n")}
${qr ? `<div class="qr"><div class="code"></div><p>${esc(qr)}</p></div>` : ""}`;
  return { html: page(`
.wm { position: fixed; top: 120mm; left: 10mm; transform: rotate(-30deg); font-size: 26pt; color: rgba(0,0,0,0.06); white-space: nowrap; }
header { display: flex; justify-content: space-between; border-bottom: 2px solid #e0703a; padding-bottom: 6px; margin-bottom: 8px; }
h1 { font-size: 22pt; color: #e0703a; } .intent { font-weight: bold; } .ct span { margin-right: 14px; }
.photo { width: 26mm; height: 34mm; border: 1px dashed #bbb; color: #999; font-size: 8pt; display: flex; align-items: center; justify-content: center; text-align: center; }
h2 { font-size: 12pt; margin: 10px 0 4px; } h2 span { color: #e0703a; margin-right: 4px; }
.eh { overflow: hidden; } .eh .date { float: right; color: #666; } .eh .role { margin-left: 12px; color: #555; }
.qr { margin-top: 10px; display: flex; align-items: center; gap: 8px; } .qr .code { width: 18mm; height: 18mm; background: repeating-linear-gradient(45deg,#333 0 2px,#fff 2px 4px); }
`, body, { font }), pdf: {} };
}

// ---- 4. 表格简历（像 Word 表格模板直接打印）----
export function tablePdf(p, { font = "simsun" } = {}) {
  const range = (x) => fmtRange(p, x.start, x.end);
  const row = (label, cells) => `<tr><th>${esc(label)}</th>${cells}</tr>`;
  const info = [["姓名", p.name], ...personalPairs(p).slice(0, 1)];
  const rest = personalPairs(p).slice(1);
  const body = `<h1>个 人 简 历</h1><table class="t">
<colgroup><col style="width:18%"><col style="width:26%"><col style="width:16%"><col style="width:22%"><col style="width:18%"></colgroup>
<tr><th>${esc(info[0][0])}</th><td>${esc(info[0][1])}</td><th>${esc(info[1]?.[0] || "")}</th><td>${esc(info[1]?.[1] || "")}</td><td rowspan="4" class="photo">照片</td></tr>
${[0, 2, 4].map((i) => (rest[i] ? `<tr><th>${esc(rest[i][0])}</th><td>${esc(rest[i][1])}</td><th>${esc(rest[i + 1]?.[0] || "")}</th><td>${esc(rest[i + 1]?.[1] || "")}</td></tr>` : "<tr><th></th><td></td><th></th><td></td></tr>")).join("")}
<tr><th>手机</th><td>${esc(p.phone)}</td><th>邮箱</th><td colspan="2">${esc(p.email)}</td></tr>
${p.city ? `<tr><th>现居地</th><td colspan="4">${esc(p.city)}</td></tr>` : ""}
${p.intent ? `<tr><th>求职意向</th><td colspan="4">${esc(p.intent)}</td></tr>` : ""}
<tr><th rowspan="${p.education.length + 1}">教育背景</th><td class="h">起止时间</td><td class="h" colspan="2">学校</td><td class="h">专业 / 学历</td></tr>
${p.education.map((e) => `<tr><td>${esc(range(e))}</td><td colspan="2">${esc(e.school)}${e.gpa ? `<br>GPA：${esc(e.gpa)}` : ""}${e.rank ? `　排名：${esc(e.rank)}` : ""}</td><td>${esc(e.major)}<br>${esc(e.degree)}</td></tr>`).join("")}
${p.work.map((w, i) => `<tr>${i === 0 ? `<th rowspan="${p.work.length * 2}">${esc(p.workGroup)}</th>` : ""}<td>${esc(range(w))}</td><td colspan="2">${esc(w.company)}</td><td>${esc(w.title)}</td></tr>
<tr><td colspan="4" class="long">${w.bullets.map((b, k) => `${k + 1}. ${esc(b)}`).join("<br>")}</td></tr>`).join("")}
${(p.projects || []).map((x, i) => `<tr>${i === 0 ? `<th rowspan="${p.projects.length}">项目经历</th>` : ""}<td colspan="4" class="long"><b>${esc(x.name)}</b>（${esc(x.role)}，${esc(range(x))}）<br>${esc(x.desc)}</td></tr>`).join("")}
${p.awards?.length ? row("获奖情况", `<td colspan="4" class="long">${p.awards.map((a) => `${a.date ? esc(fmtDate(a.date, p.dateStyle)) + "　" : ""}${esc(a.name)}`).join("<br>")}</td>`) : ""}
${p.skills?.length ? row("技能特长", `<td colspan="4" class="long">${p.skills.map((s) => `${esc(s.label)}：${esc(s.value)}`).join("<br>")}</td>`) : ""}
${p.certificates?.length ? row("证书", `<td colspan="4" class="long">${p.certificates.map(esc).join("；")}</td>`) : ""}
${p.summary ? row("自我评价", `<td colspan="4" class="long">${esc(p.summary)}</td>`) : ""}
</table>`;
  return { html: page(`
h1 { text-align: center; font-size: 18pt; margin-bottom: 8px; font-family: "SimHei", sans-serif; }
table.t { width: 100%; border-collapse: collapse; } .t th, .t td { border: 1px solid #000; padding: 4px 5px; vertical-align: middle; font-size: 10pt; }
.t th { font-weight: bold; text-align: center; background: #f2f2f2; } .t td.h { text-align: center; font-weight: bold; }
.t td.photo { text-align: center; color: #888; } .t td.long { text-align: left; line-height: 1.6; }
`, body, { font }), pdf: {} };
}

// ---- 5. 多页、页眉页脚（Chromium 的页眉页脚模板，每页都打）----
export function multipage(p, { font = "deng", header = "", footer = true } = {}) {
  // 个人概述放在最前面（社招简历常见），经历往后推，有几段跨页断开。
  const all = sections(p, { head: flexHead });
  const ordered = [...all.filter((s) => s.key === "summary"), ...all.filter((s) => s.key !== "summary")];
  const body = `<header><h1>${esc(p.name)}</h1><p>${[p.intent && `求职意向：${p.intent}`, ...personalPairs(p).map(([k, v]) => `${k}：${v}`)].filter(Boolean).map(esc).join("　")}</p>
<p>${contactPairs(p).map(([k, v]) => `${esc(k)}：${esc(v)}`).join("　")}</p></header>
${ordered.map((s) => `<section><h2>${esc(s.label)}</h2>${s.html}</section>`).join("\n")}`;
  const tiny = (html) => `<div style="font-family:${esc(FONTS[font])};font-size:8px;color:#666;width:100%;padding:0 15mm;display:flex;justify-content:space-between">${html}</div>`;
  return { html: page(`
@page { margin: 22mm 15mm 18mm; }
body { font-size: 11.5pt; line-height: 1.9; } header { border-bottom: 2px solid #444; padding-bottom: 6px; margin-bottom: 8px; } h1 { font-size: 22pt; }
h2 { font-size: 13pt; background: #eee; padding: 2px 6px; margin: 12px 0 6px; } .entry { margin-bottom: 10px; }
.eh { display: flex; justify-content: space-between; } .bl li { margin-bottom: 3px; }
`, body, { font }), pdf: {
    displayHeaderFooter: true, marginTop: 0.87, marginBottom: 0.71, marginLeft: 0.59, marginRight: 0.59, preferCSSPageSize: false,
    headerTemplate: tiny(`<span>${esc(header)}</span><span>个人简历</span>`),
    footerTemplate: footer ? tiny(`<span>${esc(p.email)}</span><span>第 <span class="pageNumber"></span> 页 / 共 <span class="totalPages"></span> 页</span>`) : tiny(""),
  } };
}

// ---- 6. 英文单栏 ----
export function enSingle(p, { font = "calibri" } = {}) {
  const head = (title, sub, dates) => `<div class="eh"><b>${esc(title)}</b><span>${esc(dates)}</span></div>${sub ? `<div class="sub">${esc(sub)}</div>` : ""}`;
  const body = `<header><h1>${esc(p.name)}</h1>${p.intent ? `<p class="intent">${esc(p.intent)}</p>` : ""}<p>${contactPairs(p).map(([, v]) => esc(v)).join(" · ")}</p></header>
${sections(p, { head }).map((s) => `<section><h2>${esc(s.label)}</h2>${s.html}</section>`).join("\n")}`;
  return { html: page(`
header { text-align: center; } h1 { font-size: 22pt; letter-spacing: 3px; text-transform: uppercase; } .intent { font-style: italic; }
h2 { font-size: 10.5pt; letter-spacing: 3px; text-transform: uppercase; border-bottom: 1px solid #333; margin: 10px 0 4px; }
.eh { display: flex; justify-content: space-between; } .sub { font-style: italic; }
.bl li, .ds { text-align: justify; hyphens: auto; }
`, body, { font, lang: "en" }), pdf: {} };
}

// ---- 7. 英文两栏：右侧栏 position:absolute（最后画），左边时间轴（日期一栏 + 内容一栏）----
export function enSidebarRight(p, { font = "georgia", sideKeys = ["skill", "cert", "award"], languages = [] } = {}) {
  const head = (title, sub, dates) => `<div class="tl"><div class="when">${esc(dates)}</div><div><b>${esc(title)}</b>${sub ? `<div class="sub">${esc(sub)}</div>` : ""}</div></div>`;
  const all = sections(p, { head });
  const side = all.filter((s) => sideKeys.includes(s.key));
  const main = all.filter((s) => !sideKeys.includes(s.key));
  const body = `<div class="page"><main><h1>${esc(p.name)}</h1>${p.intent ? `<p class="intent">${esc(p.intent)}</p>` : ""}
${main.map((s) => `<section><h2>${esc(s.label)}</h2>${s.html}</section>`).join("")}</main>
<aside><h3>Contact</h3><ul>${contactPairs(p).map(([, v]) => `<li>${esc(v)}</li>`).join("")}</ul>
${side.map((s) => `<h3>${esc(s.label)}</h3>${s.html}`).join("")}
${languages.length ? `<h3>Languages</h3><ul>${languages.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : ""}</aside></div>`;
  return { html: page(`
.page { position: relative; } main { width: 122mm; } aside { position: absolute; top: 0; right: 0; width: 52mm; font-size: 9pt; border-left: 1px solid #ccc; padding-left: 5mm; }
aside ul { padding-left: 1em; } aside h3 { font-size: 10pt; text-transform: uppercase; margin: 8px 0 3px; }
h1 { font-size: 24pt; } .intent { color: #555; margin-bottom: 6px; } h2 { font-size: 12pt; color: #7a1f1f; margin: 10px 0 4px; }
.tl { display: grid; grid-template-columns: 34mm 1fr; gap: 3mm; } .when { color: #555; font-size: 9pt; } .sub { font-style: italic; }
.entry .bl, .entry .ds, .entry .dt { margin-left: 37mm; }
`, body, { font, lang: "en" }), pdf: {} };
}

// ---- 8. 学术简历：小字号、编号论文列表、项目表、页眉页脚 ----
export function academic(p, { font = "times", extra = [] } = {}) {
  const head = (title, sub, dates) => `<div class="eh"><span><b>${esc(title)}</b>${sub ? `，${esc(sub)}` : ""}</span><span>${esc(dates)}</span></div>`;
  const range = (x) => fmtRange(p, x.start, x.end);
  const all = sections(p, { head }).filter((s) => s.key !== "research");
  const research = `<section><h2>科研项目</h2><table class="rp"><tr><th>#</th><th>项目名称</th><th>来源 / 编号</th><th>起止</th><th>经费</th><th>角色</th></tr>
${p.research.map((x, i) => `<tr><td>${i + 1}</td><td>${esc(x.name)}<div class="ds">${esc(x.desc)}</div></td><td>${esc(x.fund)}<br>${esc(x.no)}</td><td>${esc(range(x))}</td><td>${x.money} 万元</td><td>${esc(x.role)}</td></tr>`).join("")}</table></section>`;
  const ordered = [...all.filter((s) => ["education", "work"].includes(s.key)), { html: research }, ...all.filter((s) => !["education", "work"].includes(s.key))];
  const body = `<header><h1>${esc(p.name)}</h1><p>${[p.intent, ...[...personalPairs(p), ...contactPairs(p)].map(([k, v]) => `${k}：${v}`)].filter(Boolean).map(esc).join("　|　")}</p></header>
${ordered.map((s) => (s.label ? `<section><h2>${esc(s.label)}</h2>${s.html}</section>` : s.html)).join("\n")}
${extra.map((x) => `<section><h2>${esc(x.label)}</h2><ul class="ex">${x.items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></section>`).join("\n")}`;
  const tiny = (html) => `<div style="font-family:${esc(FONTS[font])};font-size:7.5px;color:#555;width:100%;padding:0 14mm;display:flex;justify-content:space-between">${html}</div>`;
  return { html: page(`
body { font-size: 9pt; line-height: 1.4; } header { text-align: center; margin-bottom: 6px; } h1 { font-size: 18pt; }
h2 { font-size: 11pt; border-bottom: 1px solid #000; margin: 8px 0 4px; } .eh { display: flex; justify-content: space-between; }
.pp li { margin-bottom: 2px; text-align: justify; } table.rp { width: 100%; border-collapse: collapse; font-size: 8.5pt; }
.rp th, .rp td { border: 0.5px solid #666; padding: 2px 3px; vertical-align: top; } .rp .ds { color: #444; }
`, body, { font }), pdf: {
    displayHeaderFooter: true, marginTop: 0.75, marginBottom: 0.65, marginLeft: 0.55, marginRight: 0.55, preferCSSPageSize: false,
    headerTemplate: tiny(`<span>${esc(p.name)} — 学术简历（Curriculum Vitae）</span><span>${esc(p.email)}</span>`),
    footerTemplate: tiny(`<span></span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span>`),
  } };
}

// ---- 9. 设计工具导出式：grid 定位，DOM 按「图层」排（装饰、标题、日期、正文分层），和阅读顺序不一致 ----
export function designTool(p, { font = "noto", layers = ["heading", "title", "date", "body", "side"] } = {}) {
  const blocks = []; // { layer, area, html }
  let row = 1;
  const range = (x) => fmtRange(p, x.start, x.end);
  const sectionBlocks = (label, items) => {
    blocks.push({ layer: "heading", style: `grid-row:${row};grid-column:2 / 4`, html: `<h2>${esc(label)}</h2>` });
    row += 1;
    for (const x of items) {
      blocks.push({ layer: "title", style: `grid-row:${row};grid-column:2`, html: `<b>${esc(x.title)}</b>${x.sub ? `<div class="sub">${esc(x.sub)}</div>` : ""}` });
      blocks.push({ layer: "date", style: `grid-row:${row};grid-column:3`, html: `<span class="date">${esc(x.dates)}</span>` });
      row += 1;
      if (x.body) { blocks.push({ layer: "body", style: `grid-row:${row};grid-column:2 / 4`, html: x.body }); row += 1; }
    }
  };
  const ul = (items) => `<ul>${items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>`;
  sectionBlocks("教育经历", p.education.map((e) => ({ title: e.school, sub: `${e.major}｜${e.degree}`, dates: range(e), body: e.gpa ? `<p>GPA：${esc(e.gpa)}</p>` : "" })));
  sectionBlocks(p.workGroup, p.work.map((w) => ({ title: w.company, sub: w.title, dates: range(w), body: ul(w.bullets) })));
  sectionBlocks("项目经历", (p.projects || []).map((x) => ({ title: x.name, sub: x.role, dates: range(x), body: `<p>${esc(x.desc)}</p>` })));
  if (p.campus?.length) sectionBlocks("校园经历", p.campus.map((x) => ({ title: x.org, sub: x.role, dates: range(x), body: x.desc ? `<p>${esc(x.desc)}</p>` : "" })));
  const rows = row;
  blocks.push({ layer: "heading", style: "grid-row:1 / span 1;grid-column:1", html: `<h1>${esc(p.name)}</h1><p class="intent">${esc(p.intent || "")}</p>` });
  blocks.push({ layer: "side", style: `grid-row:2 / span ${Math.max(1, rows - 2)};grid-column:1`, html: `<div class="side">
<h3>联系方式</h3>${contactPairs(p).map(([k, v]) => `<p>${esc(k)}　${esc(v)}</p>`).join("")}${personalPairs(p).map(([k, v]) => `<p>${esc(k)}　${esc(v)}</p>`).join("")}
${p.skills?.length ? `<h3>技能</h3>${p.skills.map((s) => `<p>${esc(s.label)}：${esc(s.value)}</p>`).join("")}` : ""}
${p.awards?.length ? `<h3>荣誉</h3>${p.awards.map((a) => `<p>${esc(a.name)}</p>`).join("")}` : ""}
${p.certificates?.length ? `<h3>证书</h3>${p.certificates.map((c) => `<p>${esc(c)}</p>`).join("")}` : ""}</div>` });
  const ordered = layers.flatMap((layer) => blocks.filter((b) => b.layer === layer));
  const body = `<div class="canvas">${ordered.map((b) => `<div style="${b.style}">${b.html}</div>`).join("\n")}</div>`;
  return { html: page(`
.canvas { display: grid; grid-template-columns: 58mm 1fr 40mm; column-gap: 5mm; row-gap: 2mm; align-items: start; }
h1 { font-size: 24pt; color: #2b6a5e; } .intent { color: #2b6a5e; } h2 { font-size: 12pt; color: #2b6a5e; border-bottom: 1px solid #2b6a5e; margin-top: 6px; }
.side { background: #eef5f3; padding: 4mm; font-size: 9pt; } .side h3 { font-size: 10pt; color: #2b6a5e; margin: 6px 0 2px; }
.date { color: #666; font-size: 9pt; } .sub { color: #555; font-size: 9pt; }
`, body, { font }), pdf: {} };
}

// ---- 扫描件：把一页排好的简历做成像扫描的图（灰、轻微倾斜、发虚、噪点），再只放这张图打成 PDF ----
// 不用 CSS filter：无头 Chromium 截图时，整页加了 filter 的 body 会被截成左上角一块反复平铺的图。
// 灰和发虚改用强制深灰字色 + 很窄的 text-shadow，噪点是背景图（图里的 SVG 滤镜只画背景，不影响截图）。
export function scanEffect(html) {
  const noise = `url("data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0.10 0"/></filter><rect width="100%" height="100%" filter="url(#n)"/></svg>')}")`;
  return html.replace("</style>", `
html { background: #efece4; } body { width: 210mm; min-height: 297mm; padding: 14mm 15mm; transform: rotate(0.6deg); transform-origin: 30% 10%;
  background: #f6f3ec ${noise}; }
* { color: #2a2a2a !important; border-color: #555 !important; text-shadow: 0 0 0.7px rgba(0, 0, 0, 0.55); }
</style>`);
}

export function imageOnlyPdfHtml(jpeg) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>@page { size: A4; margin: 0; } html, body { margin: 0; }
img { width: 210mm; height: 297mm; display: block; }</style></head><body><img src="data:image/jpeg;base64,${jpeg.toString("base64")}"></body></html>`;
}
