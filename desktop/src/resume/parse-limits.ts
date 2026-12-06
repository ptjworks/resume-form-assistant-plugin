// 简历解析前端提前拦的几个上限。它们其实是后端已经强制的同一条规则，只是为了不浪费
// 一次 AI 调用（或一次注定存不下的建模板请求）而在界面上提前算一遍——真正的数字定义
// 在 Rust 那边，这里必须和它们相等。`parse-limits.test.ts` 读源码校验这一点，
// 不指望改了一边、记得同时改另一边。

// 与 desktop/src-tauri/src/ai_complete.rs 的 MAX_USER_CHARS 一致：单次发给 AI 的
// 用户内容上限（含前缀）。长简历会先分段，每段都不超过这个上限。
export const MAX_USER_CHARS = 60_000;

// 长简历分段阈值（正文字符数）：不超过这个数走原来的单次请求，超过则按经历分段发送。
export const CHUNK_THRESHOLD_CHARS = 20_000;

// 整份简历的文字上限（字符数）：只用来防止选错文件（如整本电子书或日志）。
export const MAX_RESUME_CHARS = 200_000;

// 与 desktop/crates/archive-store/src/resume.rs 的 MAX_TEMPLATES 一致：到了上限
// 存不进去，就不该先花一次 AI 调用去解析一份注定存不下的模板。
export const MAX_TEMPLATES = 25;

// 与 desktop/crates/archive-store/src/resume.rs 的 MAX_TEMPLATE_BYTES 一致：解析结果超过它
// 存不成模板，界面据此显示还差多少、删减到什么时候才能保存（#301 U1）。
export const MAX_TEMPLATE_BYTES = 24 * 1024;
