import { ModelId } from '../core/types.js';

export type SelectorSlot =
  | 'inputBox'
  | 'sendButton'
  | 'stopButton'
  | 'assistantMessage'
  | 'userMessage';

export const SELECTOR_SLOTS: readonly SelectorSlot[] = [
  'inputBox',
  'sendButton',
  'stopButton',
  'assistantMessage',
  'userMessage',
] as const;

export const SELECTOR_SLOT_LABELS: Record<SelectorSlot, string> = {
  inputBox: 'Input Box',
  sendButton: 'Send Button',
  stopButton: 'Stop Button',
  assistantMessage: 'Assistant Reply',
  userMessage: 'User Message',
};

export type SiteSelectorOverrides = Partial<Record<SelectorSlot, string>>;
export type AllSelectorOverrides = Partial<Record<ModelId, SiteSelectorOverrides>>;

export const SELECTOR_OVERRIDES_STORAGE_KEY = 'bridge_selector_overrides';

let cachedOverrides: AllSelectorOverrides = {};
let initialized = false;

export function initSelectorOverridesListener(): void {
  if (initialized) return;
  initialized = true;

  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return;
  }

  void chrome.storage.local
    .get(SELECTOR_OVERRIDES_STORAGE_KEY)
    .then((res) => {
      const stored = res[SELECTOR_OVERRIDES_STORAGE_KEY] as
        | AllSelectorOverrides
        | undefined;
      if (stored && typeof stored === 'object') {
        cachedOverrides = stored;
      }
    })
    .catch(() => {});

  chrome.storage.onChanged?.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    const change = changes[SELECTOR_OVERRIDES_STORAGE_KEY];
    if (!change) return;
    cachedOverrides = (change.newValue as AllSelectorOverrides | undefined) ?? {};
  });
}

export function setCachedSelectorOverrides(overrides: AllSelectorOverrides): void {
  cachedOverrides = overrides;
}

export function getSiteSelectorOverrides(model: ModelId): SiteSelectorOverrides {
  return cachedOverrides[model] ?? {};
}

/**
 * Pure helper: prepends a runtime override selector (if present and non-empty)
 * ahead of static site selectors.
 */
export function mergeSelectors(
  override: string | undefined,
  defaults: readonly string[]
): string[] {
  const cleaned = override?.trim();
  if (!cleaned) return [...defaults];
  return [cleaned, ...defaults.filter((s) => s !== cleaned)];
}

export function withOverride(
  model: ModelId,
  slot: SelectorSlot,
  defaults: readonly string[]
): string[] {
  return mergeSelectors(cachedOverrides[model]?.[slot], defaults);
}
