import { vi } from "vitest";

// main.ts creates its own React roots, so Testing Library does not own their
// cleanup. Track the real mounts after each vi.resetModules() and unmount
// before removing their containers or letting jsdom tear down window.
export async function trackMainRoots() {
  const { act } = await import("@testing-library/react/pure");
  const mounts = vi.spyOn(await import("./react/mount.tsx"), "mountReact");
  return async () => {
    await act(async () => {
      for (const result of mounts.mock.results.slice().reverse()) {
        if (result.type === "return") result.value.unmount();
      }
    });
    mounts.mockRestore();
  };
}
