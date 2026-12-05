import type { Invoke } from "./api.ts";
import { must } from "./dom.ts";

export function mountDiscoveryCities(invoke: Invoke, onChange: () => void) {
  const root = must("discovery-city");
  const trigger = must<HTMLButtonElement>("discovery-city-trigger");
  const caption = must("discovery-city-caption");
  const panel = must("discovery-city-panel");
  const query = must<HTMLInputElement>("discovery-city-query");
  const options = must("discovery-city-options");
  const message = must("discovery-city-message");
  const count = must("discovery-city-count");
  const clear = must<HTMLButtonElement>("discovery-city-clear");
  const selected = new Set<string>();
  const collator = new Intl.Collator("zh-CN");
  let cities: string[] = [];
  let loading = false;
  let failed = false;
  let allowCustom = false;
  let generation = 0;

  function renderSummary() {
    const names = [...selected].sort(collator.compare);
    const summary = names.length === 0 ? "全部城市"
      : names.length <= 4 ? names.join("、") : `已选 ${names.length} 城`;
    caption.textContent = summary;
    trigger.setAttribute("aria-label", `城市筛选，${summary}`);
    trigger.dataset.selected = String(names.length > 0);
    trigger.title = names.length ? names.join("、") : summary;
    count.textContent = names.length ? `已选 ${names.length} 城` : "全部城市";
    clear.disabled = names.length === 0;
  }

  function renderOptions() {
    const typed = query.value.trim();
    const term = typed.toLowerCase();
    const matches = [...new Set([...cities, ...selected])]
      .filter(city => city.toLowerCase().includes(term))
      .sort(collator.compare);
    if (allowCustom && /^[\p{L}][\p{L} .-]{1,31}$/u.test(typed) && !matches.length) {
      matches.push(typed);
    }
    options.replaceChildren(...matches.map(city => {
      const label = document.createElement("label");
      label.className = "discovery-city-option";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = selected.has(city);
      label.classList.toggle("is-selected", box.checked);
      box.addEventListener("change", () => {
        if (box.checked) selected.add(city);
        else selected.delete(city);
        label.classList.toggle("is-selected", box.checked);
        renderSummary();
        onChange();
      });
      label.append(box, city);
      return label;
    }));
    message.hidden = matches.length > 0;
    message.textContent = loading ? "正在读取城市…" : failed ? "无法读取城市" : "没有匹配的城市";
  }

  function close(focus = false) {
    panel.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (focus) trigger.focus();
  }

  function reset() {
    selected.clear();
    renderSummary();
    if (!panel.hidden) renderOptions();
  }

  trigger.addEventListener("click", () => {
    if (!panel.hidden) {
      close(true);
      return;
    }
    query.value = "";
    renderOptions();
    panel.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    query.focus();
  });
  query.addEventListener("input", renderOptions);
  query.addEventListener("keydown", event => {
    if (event.isComposing || (event.key !== "Enter" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    const first = options.querySelector<HTMLInputElement>("input");
    if (event.key === "Enter") first?.click();
    else first?.focus();
  });
  root.addEventListener("keydown", event => {
    if (event.key === "Escape" && !panel.hidden) {
      event.preventDefault();
      close(true);
    }
  });
  document.addEventListener("pointerdown", event => {
    if (!panel.hidden && event.target instanceof Node && !root.contains(event.target)) close();
  });
  root.addEventListener("focusout", event => {
    if (event.relatedTarget instanceof Node && !root.contains(event.relatedTarget)) close();
  });
  clear.addEventListener("click", () => { reset(); query.focus(); onChange(); });
  must("discovery-city-done").addEventListener("click", () => close(true));

  async function refresh() {
    const request = ++generation;
    loading = true;
    failed = false;
    if (!panel.hidden) renderOptions();
    try {
      const result = await invoke<string[]>("discovery_cities_cmd");
      if (request === generation) cities = result;
    } catch {
      if (request === generation) failed = true;
    } finally {
      if (request === generation) {
        loading = false;
        if (!panel.hidden) renderOptions();
      }
    }
  }

  function setAllowCustom(value: boolean) {
    allowCustom = value;
    if (!panel.hidden) renderOptions();
  }

  return { values: () => [...selected], reset, refresh, setAllowCustom };
}
