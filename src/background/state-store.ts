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
} as const;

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
    ]);

    const settings: SchedulerSettings = {
      ...DEFAULT_SCHEDULER_SETTINGS,
      ...((stored[STORAGE_KEYS.SETTINGS] as Partial<SchedulerSettings>) ?? {}),
    };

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
