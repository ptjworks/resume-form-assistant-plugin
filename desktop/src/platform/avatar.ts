const presets: Record<string, string> = { mountain: "▲", leaf: "◆", moon: "☾" };
const presetSvgs: Record<string, string> = {
  mountain: '<svg class="platform-preset-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="m4 18 6-10 4 6 2-3 4 7z"/></svg>',
  leaf: '<svg class="platform-preset-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3c4.5 3.5 6.5 7.5 5 12-1.5 3-5 5-5 6 0-1-3.5-3-5-6-1.5-4.5.5-8.5 5-12Z"/><path d="M12 7v11"/></svg>',
  moon: '<svg class="platform-preset-svg" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/></svg>',
};

export function avatarGlyph(name: string, preset?: string | null) {
  return presets[preset ?? ""] ?? (Array.from(name.trim())[0] || "人");
}

export function avatarPresetSvg(preset?: string | null): string | null {
  return presetSvgs[preset ?? ""] ?? null;
}
