import { createEmptyHandoff } from '../core/handoff.js';
import {
  DEFAULT_SCHEDULER_SETTINGS,
  ExecutionState,
  ModelId,
  ProjectHandoff,
  SchedulerSettings,
} from '../core/types.js';

const STORAGE_KEYS = {
  STATE: 'bridge_execution_state',
  SETTINGS: 'bridge_settings',
  BOUND_TABS: 'bridge_bound_tabs',
  HANDOFF: 'bridge_project_handoff',
  SCHEMA_VERSION: 'bridge_settings_schema_v',
} as const;

const CURRENT_SCHEMA_VERSION = 3;

export interface PersistedHubData {
  state: ExecutionState;
  settings: SchedulerSettings;
  boundTabs: Partial<Record<ModelId, number>>;
  handoff: ProjectHandoff;
}

export function createEmptyExecutionState(): ExecutionState {
  const now = Date.now();
  return {
    sessionId: `sess-${now}`,
    runId: `run-${now}`,
    steps: [],
    outputs: {},
    briefedModels: [],
    stopped: false,
    updatedAt: now,
  };
}

/**
 * Serializes all writes to chrome.storage.local so rapid step state transitions
 * are persisted strictly in order without races.
 */
export class StateStore {
  private writeQueue: Promise<void> = Promise.resolve();

  public async load(): Promise<PersistedHubData> {
    const stored = await chrome.storage.local.get([
      STORAGE_KEYS.STATE,
      STORAGE_KEYS.SETTINGS,
      STORAGE_KEYS.BOUND_TABS,
      STORAGE_KEYS.HANDOFF,
      STORAGE_KEYS.SCHEMA_VERSION,
    ]);

    const savedSchemaVersion =
      (stored[STORAGE_KEYS.SCHEMA_VERSION] as number | undefined) ?? 1;

    const settings: SchedulerSettings = {
      ...DEFAULT_SCHEDULER_SETTINGS,
      ...((stored[STORAGE_KEYS.SETTINGS] as Partial<SchedulerSettings>) ?? {}),
    };

    if (savedSchemaVersion < CURRENT_SCHEMA_VERSION) {
      if (savedSchemaVersion < 2) {
        settings.sendMode = 'auto';
        settings.viewMode = 'final_only';
        settings.grokFallbackToChatGPT = true;
      }
      if (savedSchemaVersion < 3) {
        settings.defaultModel = 'chatgpt';
      }
      await chrome.storage.local.set({
        [STORAGE_KEYS.SETTINGS]: settings,
        [STORAGE_KEYS.SCHEMA_VERSION]: CURRENT_SCHEMA_VERSION,
      });
    }

    const state: ExecutionState =
      (stored[STORAGE_KEYS.STATE] as ExecutionState | undefined) ??
      createEmptyExecutionState();

    const boundTabs: Partial<Record<ModelId, number>> =
      (stored[STORAGE_KEYS.BOUND_TABS] as Partial<Record<ModelId, number>>) ?? {};

    const handoff: ProjectHandoff =
      (stored[STORAGE_KEYS.HANDOFF] as ProjectHandoff | undefined) ??
      createEmptyHandoff();

    return { state, settings, boundTabs, handoff };
  }

  public save(data: PersistedHubData): Promise<void> {
    const snapshot = JSON.parse(JSON.stringify(data)) as PersistedHubData;
    // Never persist image/media bytes in chrome.storage.local — metadata only
    for (const step of snapshot.state.steps) {
      if (step.media) {
        for (const item of step.media) {
          delete item.previewDataUrl;
        }
      }
    }
    this.writeQueue = this.writeQueue
      .catch(() => {})
      .then(async () => {
        await chrome.storage.local.set({
          [STORAGE_KEYS.STATE]: snapshot.state,
          [STORAGE_KEYS.SETTINGS]: snapshot.settings,
          [STORAGE_KEYS.BOUND_TABS]: snapshot.boundTabs,
          [STORAGE_KEYS.HANDOFF]: snapshot.handoff,
        });
      });
    return this.writeQueue;
  }
}
