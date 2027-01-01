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

const BRIDGE_GROUP_TITLE = 'Bridge';

export class TabManager {
  private readonly boundTabs = new Map<ModelId, number>();
  private readonly groupLockByWindow = new Map<number, Promise<void>>();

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

  private withWindowGroupLock<T>(windowId: number, fn: () => Promise<T>): Promise<T> {
    const prev = this.groupLockByWindow.get(windowId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.groupLockByWindow.set(windowId, prev.then(() => next));

    return prev
      .then(fn)
      .finally(() => {
        release();
      });
  }

  /**
   * Ensures `tabId` belongs to the single "Bridge" tab group in `windowId`.
   * If `collapse` is true, collapses the group unless the window's active tab
   * is currently inside the group.
   */
  public async ensureInBridgeGroup(
    tabId: number,
    windowId: number,
    collapse: boolean
  ): Promise<void> {
    if (!chrome.tabGroups) return;

    await this.withWindowGroupLock(windowId, async () => {
      try {
        const tab = await chrome.tabs.get(tabId);
        const existingGroups = await chrome.tabGroups.query({
          windowId,
          title: BRIDGE_GROUP_TITLE,
        });
        let groupId = existingGroups[0]?.id;

        if (groupId !== undefined) {
          if (tab.groupId !== groupId) {
            await chrome.tabs.group({ groupId, tabIds: [tabId] });
          }
        } else {
          groupId = await chrome.tabs.group({
            createProperties: { windowId },
            tabIds: [tabId],
          });
          await chrome.tabGroups.update(groupId, {
            title: BRIDGE_GROUP_TITLE,
            color: 'grey',
          });
        }

        if (collapse) {
          const [activeTab] = await chrome.tabs.query({ windowId, active: true });
          const activeInsideGroup = activeTab?.groupId === groupId;
          if (!activeInsideGroup) {
            await chrome.tabGroups.update(groupId, { collapsed: true });
          }
        } else {
          await chrome.tabGroups.update(groupId, { collapsed: false });
        }
      } catch {
        // Ignore if tab/window closed mid-operation or browser lacks tabGroups support
      }
    });
  }

  /**
   * Collapses the "Bridge" tab group in `windowId` if the user's active tab is
   * outside that group.
   */
  public async collapseBridgeGroup(windowId: number): Promise<void> {
    if (!chrome.tabGroups) return;

    await this.withWindowGroupLock(windowId, async () => {
      try {
        const groups = await chrome.tabGroups.query({
          windowId,
          title: BRIDGE_GROUP_TITLE,
        });
        const groupId = groups[0]?.id;
        if (groupId === undefined) return;

        const [activeTab] = await chrome.tabs.query({ windowId, active: true });
        if (activeTab?.groupId !== groupId) {
          await chrome.tabGroups.update(groupId, { collapsed: true });
        }
      } catch {
        // Ignore transient tabGroup errors
      }
    });
  }

  private async waitForTabLoad(tabId: number, timeoutMs = 15_000): Promise<void> {
    try {
      const current = await chrome.tabs.get(tabId);
      if (current.status === 'complete') {
        await new Promise((r) => setTimeout(r, 600));
        return;
      }
    } catch {
      return;
    }

    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        chrome.tabs.onRemoved.removeListener(onRemoved);
        resolve();
      };

      const onUpdated = (
        updatedId: number,
        changeInfo: chrome.tabs.TabChangeInfo
      ): void => {
        if (updatedId === tabId && changeInfo.status === 'complete') {
          setTimeout(finish, 600);
        }
      };

      const onRemoved = (removedId: number): void => {
        if (removedId === tabId) finish();
      };

      const timer = setTimeout(finish, timeoutMs);
      chrome.tabs.onUpdated.addListener(onUpdated);
      chrome.tabs.onRemoved.addListener(onRemoved);
    });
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

  /**
   * Polls CONTENT_HEALTH_CHECK until the SPA composer is mounted (or login/captcha
   * is detected). If a background tab is throttled and still hasn't hydrated after
   * 3.5s, briefly activates it once, then restores the user's previous active tab
   * and re-collapses the Bridge group.
   */
  private async waitForTabReady(
    tabId: number,
    model: ModelId,
    windowId: number | undefined,
    timeoutMs = 12_000
  ): Promise<void> {
    const start = Date.now();
    let injected = false;
    let nudged = false;

    while (Date.now() - start < timeoutMs) {
      try {
        const res = (await chrome.tabs.sendMessage(tabId, {
          type: 'CONTENT_HEALTH_CHECK',
        })) as { ok: boolean; error?: { reason: string } } | undefined;

        if (res?.ok) return;
        if (
          res?.error &&
          (res.error.reason === 'login_required' || res.error.reason === 'captcha')
        ) {
          return;
        }
      } catch {
        if (!injected) {
          injected = true;
          try {
            await chrome.scripting.executeScript({
              target: { tabId },
              files: [MODEL_SITE_URLS[model].script],
            });
          } catch {
            // Tab may still be transitioning; keep polling
          }
        }
      }

      if (!nudged && windowId !== undefined && Date.now() - start >= 3500) {
        nudged = true;
        try {
          const [prevActive] = await chrome.tabs.query({ windowId, active: true });
          await chrome.tabs.update(tabId, { active: true });
          await new Promise((r) => setTimeout(r, 900));
          if (prevActive?.id !== undefined && prevActive.id !== tabId) {
            await chrome.tabs.update(prevActive.id, { active: true }).catch(() => {});
          }
          await this.collapseBridgeGroup(windowId);
        } catch {
          // Ignore tab nudge errors
        }
      } else {
        await new Promise((r) => setTimeout(r, 600));
      }
    }
  }

  /**
   * Opens the model's site in a background tab inside the collapsed "Bridge"
   * tab group and waits for it to finish loading and hydrating its composer.
   */
  public async ensureBackgroundTab(model: ModelId): Promise<chrome.tabs.Tab | null> {
    const existing = await this.findOrBindTab(model);
    if (existing && existing.id !== undefined) {
      if (existing.windowId !== undefined && !existing.active) {
        await this.ensureInBridgeGroup(existing.id, existing.windowId, true);
      }
      return existing;
    }

    const created = await chrome.tabs.create({
      url: MODEL_SITE_URLS[model].home,
      active: false,
    });
    if (created.id === undefined) return null;

    this.boundTabs.set(model, created.id);
    if (created.windowId !== undefined) {
      await this.ensureInBridgeGroup(created.id, created.windowId, true);
    }
    await this.waitForTabLoad(created.id);
    await this.waitForTabReady(created.id, model, created.windowId);
    try {
      return await chrome.tabs.get(created.id);
    } catch {
      return null;
    }
  }

  public async openOrFocusTab(model: ModelId): Promise<chrome.tabs.Tab> {
    const existing = await this.findOrBindTab(model);
    if (existing && existing.id !== undefined) {
      if (existing.windowId !== undefined) {
        await this.ensureInBridgeGroup(existing.id, existing.windowId, false);
        await chrome.windows.update(existing.windowId, { focused: true });
      }
      await chrome.tabs.update(existing.id, { active: true });
      return existing;
    }

    const created = await chrome.tabs.create({
      url: MODEL_SITE_URLS[model].home,
      active: true,
    });
    if (created.id !== undefined) {
      this.boundTabs.set(model, created.id);
      if (created.windowId !== undefined) {
        await this.ensureInBridgeGroup(created.id, created.windowId, false);
      }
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
   * Sends a message to the model's bound tab. If `autoOpen` is true and no tab
   * is open yet, silently opens it in the background inside the collapsed
   * "Bridge" tab group. If the tab was open before the extension loaded,
   * injects the site's content script once and retries.
   */
  public async sendToModelTab<TResponse>(
    model: ModelId,
    message: ContentRequest,
    options?: { autoOpen?: boolean }
  ): Promise<{ ok: true; data: TResponse; tabId: number } | { ok: false; error: string }> {
    const tab = options?.autoOpen
      ? await this.ensureBackgroundTab(model)
      : await this.findOrBindTab(model);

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
