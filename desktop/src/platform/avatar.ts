const presets: Record<string, string> = { mountain: "▲", leaf: "◆", moon: "☾" };

export function avatarGlyph(name: string, preset?: string | null) {
  return presets[preset ?? ""] ?? (Array.from(name.trim())[0] || "人");
}
