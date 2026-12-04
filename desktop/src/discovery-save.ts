interface DiscoveryApplicationDraft {
  company: string;
  title: string;
  location: string;
  url: string;
}

export type SaveDiscoveryJob = (draft: DiscoveryApplicationDraft) => Promise<string | void>;

export function discoverySaveButton(
  save: SaveDiscoveryJob,
  draft: DiscoveryApplicationDraft,
  status: HTMLElement,
) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "存到待投递";
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      const message = await save(draft);
      if (message) status.textContent = message;
    } catch (error) {
      status.textContent = String(error);
    } finally {
      button.disabled = false;
    }
  });
  return button;
}
