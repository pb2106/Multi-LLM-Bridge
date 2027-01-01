import {
  buildStepsFromLines,
  DEFAULT_SCHEDULER_SETTINGS,
  ExecutionState,
  FlowScheduler,
  parseFlow,
  SchedulerSettings,
  validateFlow,
} from '../core/index.js';
import { BackgroundEvent, HubSnapshot, PanelRequest } from './messages.js';
import { ChromeStepExecutor } from './runner.js';
import { TabManager } from './tab-manager.js';

const STORAGE_KEYS = {
  STATE: 'bridge_execution_state',
  SETTINGS: 'bridge_settings',
  BOUND_TABS: 'bridge_bound_tabs',
} as const;

function createEmptyState(): ExecutionState {
  const now = Date.now();
  return {
    sessionId: `sess-${now}`,
    runId: `run-${now}`,
    steps: [],
    outputs: {},
    stopped: false,
    updatedAt: now,
  };
}

const tabManager = new TabManager();
let settings: SchedulerSettings = { ...DEFAULT_SCHEDULER_SETTINGS };
let currentState: ExecutionState = createEmptyState();
let scheduler: FlowScheduler | null = null;
let initialized = false;

const executor = new ChromeStepExecutor({
  tabManager,
  onGenerating: (stepId) => {
    scheduler?.markGenerating(stepId);
  },
});

async function persistState(): Promise<void> {
  await chrome.storage.local.set({
    [STORAGE_KEYS.STATE]: currentState,
    [STORAGE_KEYS.SETTINGS]: settings,
    [STORAGE_KEYS.BOUND_TABS]: tabManager.getBoundTabIds(),
  });
}

async function broadcastSnapshot(): Promise<void> {
  const snapshot = await buildSnapshot();
  const event: BackgroundEvent = {
    type: 'BG_SNAPSHOT_UPDATED',
    snapshot,
  };
  chrome.runtime.sendMessage(event).catch(() => {
    // Side panel may be closed — ignore receiving-end errors
  });
}

async function buildSnapshot(): Promise<HubSnapshot> {
  const tabs = await tabManager.getAllTabStatuses();
  return {
    state: currentState,
    settings,
    tabs,
  };
}

async function ensureInitialized(): Promise<void> {
  if (initialized) return;
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.STATE,
    STORAGE_KEYS.SETTINGS,
    STORAGE_KEYS.BOUND_TABS,
  ]);
  if (stored[STORAGE_KEYS.SETTINGS]) {
    settings = {
      ...DEFAULT_SCHEDULER_SETTINGS,
      ...(stored[STORAGE_KEYS.SETTINGS] as Partial<SchedulerSettings>),
    };
  }
  if (stored[STORAGE_KEYS.STATE]) {
    currentState = stored[STORAGE_KEYS.STATE] as ExecutionState;
  }
  if (stored[STORAGE_KEYS.BOUND_TABS]) {
    tabManager.restoreBoundTabIds(stored[STORAGE_KEYS.BOUND_TABS]);
  }
  initialized = true;
}

function attachScheduler(state: ExecutionState): FlowScheduler {
  const next = new FlowScheduler(state, {
    executor,
    settings,
    onStateChange: (snapshot) => {
      currentState = snapshot;
      void persistState();
      void broadcastSnapshot();
    },
  });
  scheduler = next;
  return next;
}

// Open side panel when clicking the extension toolbar icon
chrome.sidePanel
  ?.setPanelBehavior?.({ openPanelOnActionClick: true })
  .catch(() => {});

chrome.runtime.onMessage.addListener(
  (message: PanelRequest, _sender, sendResponse) => {
    if (!message || typeof message !== 'object' || !('type' in message)) {
      return false;
    }

    if (!message.type.startsWith('PANEL_')) {
      return false;
    }

    handlePanelMessage(message)
      .then((res) => sendResponse(res))
      .catch((err) => {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      });

    return true;
  }
);

async function handlePanelMessage(message: PanelRequest): Promise<unknown> {
  await ensureInitialized();

  switch (message.type) {
    case 'PANEL_GET_SNAPSHOT': {
      return { ok: true, snapshot: await buildSnapshot() };
    }

    case 'PANEL_OPEN_MODEL_TAB': {
      await tabManager.openOrFocusTab(message.model);
      await persistState();
      await broadcastSnapshot();
      return { ok: true, snapshot: await buildSnapshot() };
    }

    case 'PANEL_UPDATE_SETTINGS': {
      settings = { ...settings, ...message.settings };
      scheduler?.updateSettings(settings);
      await persistState();
      await broadcastSnapshot();
      return { ok: true, snapshot: await buildSnapshot() };
    }

    case 'PANEL_NEW_SESSION': {
      scheduler?.stopAll();
      scheduler = null;
      tabManager.clearSessionTabs();
      currentState = createEmptyState();
      await persistState();
      await broadcastSnapshot();
      return { ok: true, snapshot: await buildSnapshot() };
    }

    case 'PANEL_STOP_ALL': {
      scheduler?.stopAll();
      currentState.stopped = true;
      await persistState();
      await broadcastSnapshot();
      return { ok: true, snapshot: await buildSnapshot() };
    }

    case 'PANEL_RUN_FLOW': {
      const { lines, errors: parseErrors } = parseFlow(message.flowText, {
        defaultModel: settings.defaultModel,
        aliases: settings.aliases,
      });
      if (parseErrors.length > 0) {
        return { ok: false, errors: parseErrors };
      }

      const validationErrors = validateFlow(lines, {
        existingSessionNames: Object.keys(currentState.outputs),
        hasInput:
          message.inputText !== undefined && message.inputText.trim().length > 0,
        availableTools: settings.availableTools,
      });
      if (validationErrors.length > 0) {
        return { ok: false, errors: validationErrors };
      }

      const now = Date.now();
      const runId = `run-${now}`;
      const newSteps = buildStepsFromLines(lines, runId, now);

      currentState = {
        sessionId: currentState.sessionId,
        runId,
        inputText: message.inputText,
        steps: [...currentState.steps, ...newSteps],
        outputs: { ...currentState.outputs },
        stopped: false,
        updatedAt: now,
      };

      const active = attachScheduler(currentState);
      await persistState();
      await broadcastSnapshot();

      // Run asynchronously so the UI gets an immediate response
      void active.start();

      return { ok: true, snapshot: await buildSnapshot() };
    }

    case 'PANEL_RETRY_STEP': {
      const active = scheduler ?? attachScheduler(currentState);
      active.retryStep(message.stepId);
      return { ok: true };
    }

    case 'PANEL_SKIP_STEP': {
      const active = scheduler ?? attachScheduler(currentState);
      active.skipStep(message.stepId);
      return { ok: true };
    }

    case 'PANEL_PASTE_MANUAL': {
      const active = scheduler ?? attachScheduler(currentState);
      active.pasteManualReply(message.stepId, message.text);
      return { ok: true };
    }

    case 'PANEL_REASSIGN_STEP': {
      const active = scheduler ?? attachScheduler(currentState);
      active.reassignStep(message.stepId, message.model);
      return { ok: true };
    }

    case 'PANEL_CONFIRM_OVER_LIMIT': {
      const active = scheduler ?? attachScheduler(currentState);
      active.confirmOverLimit(message.stepId);
      return { ok: true };
    }

    case 'PANEL_CONFIRM_TOOL': {
      const active = scheduler ?? attachScheduler(currentState);
      active.confirmToolReady(message.stepId);
      return { ok: true };
    }

    case 'PANEL_CONFIRM_MEDIA': {
      const active = scheduler ?? attachScheduler(currentState);
      active.confirmMediaAttached(message.stepId);
      return { ok: true };
    }

    case 'PANEL_EDIT_AND_RERUN': {
      const active = scheduler ?? attachScheduler(currentState);
      active.editAndRerunFrom(message.stepId, message.newReply);
      return { ok: true };
    }
  }
}
