import { MODEL_IDS, ModelId } from '../core/types.js';
import { ContentRequest, TabStatusInfo } from './messages.js';

export const MODEL_SITE_URLS: Record<ModelId, { home: string; match: string; script: string }> = {
  claude: {
    home: 'https://claude.ai/new',
    match: 'https://claude.ai/*',
    script: 'content-claude.js',
  },
  chatgpt: {
    home: 'https://chatgpt.com/',
    match: 'https://chatgpt.com/*',
    script: 'content-chatgpt.js',
  },
  gemini: {
    home: 'https://gemini.google.com/app',
    match: 'https://gemini.google.com/*',
    script: 'content-gemini.js',
  },
  grok: {
    home: 'https://grok.com/',
    match: 'https://grok.com/*',
    script: 'content-grok.js',
  },
};

export class TabManager {
  private readonly boundTabs = new Map<ModelId, number>();

  public getBoundTabIds(): Partial<Record<ModelId, number>> {
    const out: Partial<Record<ModelId, number>> = {};
    for (const [m, id] of this.boundTabs.entries()) {
      out[m] = id;
    }
    return out;
  }

  public restoreBoundTabIds(saved: Partial<Record<ModelId, number>>): void {
    this.boundTabs.clear();
    for (const model of MODEL_IDS) {
      const id = saved[model];
      if (typeof id === 'number') {
        this.boundTabs.set(model, id);
      }
    }
  }

  public clearSessionTabs(): void {
    this.boundTabs.clear();
  }

  public async findOrBindTab(model: ModelId): Promise<chrome.tabs.Tab | null> {
    const existingId = this.boundTabs.get(model);
    if (existingId !== undefined) {
      try {
        const tab = await chrome.tabs.get(existingId);
        if (tab.id !== undefined) {
          return tab;
        }
      } catch {
        this.boundTabs.delete(model);
      }
    }

    const { match } = MODEL_SITE_URLS[model];
    const currentWinTabs = await chrome.tabs.query({
      url: match,
      currentWindow: true,
    });
    const allTabs =
      currentWinTabs.length > 0
        ? currentWinTabs
        : await chrome.tabs.query({ url: match });

    const chosen =
      allTabs.find((t) => t.active && !t.discarded) ??
      allTabs.find((t) => !t.discarded) ??
      allTabs[0];

    if (chosen && chosen.id !== undefined) {
      this.boundTabs.set(model, chosen.id);
      return chosen;
    }

    return null;
  }

  public async openOrFocusTab(model: ModelId): Promise<chrome.tabs.Tab> {
    const existing = await this.findOrBindTab(model);
    if (existing && existing.id !== undefined) {
      await chrome.tabs.update(existing.id, { active: true });
      if (existing.windowId !== undefined) {
        await chrome.windows.update(existing.windowId, { focused: true });
      }
      return existing;
    }

    const created = await chrome.tabs.create({
      url: MODEL_SITE_URLS[model].home,
      active: true,
    });
    if (created.id !== undefined) {
      this.boundTabs.set(model, created.id);
    }
    return created;
  }

  public async getAllTabStatuses(): Promise<Record<ModelId, TabStatusInfo>> {
    const result = {} as Record<ModelId, TabStatusInfo>;
    for (const model of MODEL_IDS) {
      const tab = await this.findOrBindTab(model);
      result[model] = {
        model,
        tabId: tab?.id ?? null,
        connected: Boolean(tab?.id),
        url: tab?.url,
      };
    }
    return result;
  }

  /**
   * Sends a message to the model's bound tab. If the tab was open before the
   * extension loaded, injects the site's content script once and retries.
   */
  public async sendToModelTab<TResponse>(
    model: ModelId,
    message: ContentRequest
  ): Promise<{ ok: true; data: TResponse; tabId: number } | { ok: false; error: string }> {
    const tab = await this.findOrBindTab(model);
    if (!tab || tab.id === undefined) {
      return {
        ok: false,
        error: `No open ${model} tab found. Click "Open ${model}" to open it and log in.`,
      };
    }

    const tabId = tab.id;
    try {
      const data = (await chrome.tabs.sendMessage(tabId, message)) as TResponse;
      return { ok: true, data, tabId };
    } catch {
      // Content script might not be injected yet (e.g. tab existed before extension reload)
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: [MODEL_SITE_URLS[model].script],
        });
        const data = (await chrome.tabs.sendMessage(tabId, message)) as TResponse;
        return { ok: true, data, tabId };
      } catch (err) {
        return {
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : `Could not communicate with ${model} tab.`,
        };
      }
    }
  }
}
