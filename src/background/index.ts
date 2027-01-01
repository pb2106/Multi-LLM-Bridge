import {
  AllSelectorOverrides,
  SELECTOR_OVERRIDES_STORAGE_KEY,
  SELECTOR_SLOT_LABELS,
} from '../adapters/selector-overrides.js';
import {
  buildStepsFromLines,
  createEmptyHandoff,
  DEFAULT_SCHEDULER_SETTINGS,
  ExecutionState,
  FlowScheduler,
  formatHandoffBrief,
  MODEL_LABELS,
  parseFlow,
  ProjectHandoff,
  SchedulerSettings,
  updateHandoffLastReply,
  validateFlow,
} from '../core/index.js';
import { BackgroundEvent, HubSnapshot, PanelRequest } from './messages.js';
import { ChromeStepExecutor } from './runner.js';
import { createEmptyExecutionState, StateStore } from './state-store.js';
import { TabManager } from './tab-manager.js';

const HEARTBEAT_ALARM = 'bridge-heartbeat';

const store = new StateStore();
const tabManager = new TabManager();

let settings: SchedulerSettings = { ...DEFAULT_SCHEDULER_SETTINGS };
let currentState: ExecutionState = createEmptyExecutionState();
let handoff: ProjectHandoff = createEmptyHandoff();
let scheduler: FlowScheduler | null = null;
let initPromise: Promise<void> | null = null;

const executor = new ChromeStepExecutor({
  tabManager,
  getSettings: () => ({
    stabilityMs: settings.stabilityMs,
    stepTimeoutMs: settings.stepTimeoutMs,
    toolTimeoutMs: settings.toolTimeoutMs,
  }),
  onGenerating: (stepId) => {
    scheduler?.markGenerating(stepId);
  },
});

function hasActiveSteps(state: ExecutionState): boolean {
  return (
    !state.stopped &&
    state.steps.some(
      (s) =>
        s.status === 'sending' ||
        s.status === 'generating' ||
        (s.status === 'waiting' && !s.paused)
    )
  );
}

async function syncHeartbeatAlarm(): Promise<void> {
  if (!chrome.alarms) return;
  if (hasActiveSteps(currentState)) {
    const existing = await chrome.alarms.get(HEARTBEAT_ALARM);
    if (!existing) {
      chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: 0.5 });
    }
  } else {
    await chrome.alarms.clear(HEARTBEAT_ALARM);
  }
}

async function persistState(): Promise<void> {
  await store.save({
    state: currentState,
    settings,
    boundTabs: tabManager.getBoundTabIds(),
    handoff,
  });
  await syncHeartbeatAlarm();
}

async function buildSnapshot(): Promise<HubSnapshot> {
  const tabs = await tabManager.getAllTabStatuses();
  return {
    state: currentState,
    settings,
    handoff,
    tabs,
  };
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

function attachScheduler(state: ExecutionState): FlowScheduler {
  const prevDoneIds = new Set(
    state.steps.filter((s) => s.status === 'done').map((s) => s.id)
  );

  const next = new FlowScheduler(state, {
    executor,
    settings,
    onStateChange: (snapshot) => {
      for (const step of snapshot.steps) {
        if (step.status === 'done' && !prevDoneIds.has(step.id)) {
          prevDoneIds.add(step.id);
          const replyText = step.editedReply ?? step.reply ?? '';
          if (replyText) {
            handoff = updateHandoffLastReply(handoff, step.model, replyText);
          }
        }
      }
      currentState = snapshot;
      void persistState();
      void broadcastSnapshot();
    },
  });
  scheduler = next;
  return next;
}

/**
 * Loads persisted state from chrome.storage.local on service worker startup/wakeup.
 * If the worker was killed mid-run, resumes via resumeFromCrash() (checks tabs
 * before ever resending!).
 */
function ensureInitialized(): Promise<void> {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const loaded = await store.load();
    settings = loaded.settings;
    currentState = loaded.state;
    handoff = loaded.handoff;
    tabManager.restoreBoundTabIds(loaded.boundTabs);

    const needsRecovery =
      !currentState.stopped &&
      currentState.steps.some(
        (s) => s.status === 'sending' || s.status === 'generating'
      );

    if (needsRecovery) {
      const active = attachScheduler(currentState);
      void active.resumeFromCrash();
    }

    await syncHeartbeatAlarm();
  })();

  return initPromise;
}

// Open side panel when clicking the extension toolbar icon
chrome.sidePanel
  ?.setPanelBehavior?.({ openPanelOnActionClick: true })
  .catch(() => {});

// Wake & recover on browser startup or alarm heartbeat
chrome.runtime.onStartup?.addListener(() => {
  void ensureInitialized();
});

chrome.alarms?.onAlarm?.addListener((alarm) => {
  if (alarm.name === HEARTBEAT_ALARM) {
    void ensureInitialized().then(() => broadcastSnapshot());
  }
});

// Update tab status immediately when a bound model tab is closed
chrome.tabs?.onRemoved?.addListener(() => {
  void ensureInitialized().then(() => broadcastSnapshot());
});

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

    case 'PANEL_UPDATE_HANDOFF': {
      handoff = {
        ...handoff,
        ...message.handoff,
        updatedAt: Date.now(),
      };
      await persistState();
      await broadcastSnapshot();
      return { ok: true, snapshot: await buildSnapshot() };
    }

    case 'PANEL_NEW_SESSION': {
      scheduler?.stopAll();
      scheduler = null;
      tabManager.clearSessionTabs();
      currentState = createEmptyExecutionState();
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

      const nextOutputs = { ...currentState.outputs };
      for (const step of newSteps) {
        if (step.outputName) {
          delete nextOutputs[step.outputName];
        }
      }

      currentState = {
        sessionId: currentState.sessionId,
        runId,
        inputText: message.inputText,
        steps: [...currentState.steps, ...newSteps],
        outputs: nextOutputs,
        briefedModels: [...(currentState.briefedModels ?? [])],
        stopped: false,
        updatedAt: now,
      };

      const active = attachScheduler(currentState);
      await persistState();
      await broadcastSnapshot();

      void active.start();

      return { ok: true, snapshot: await buildSnapshot() };
    }

    case 'PANEL_RUN_DIRECT_STEPS': {
      const now = Date.now();
      const runId = `wf-${now}`;
      const newSteps = message.steps.map((spec, idx) => ({
        id: `${runId}-S${idx + 1}-${spec.model}`,
        runId,
        lineIndex: idx,
        model: spec.model,
        rawTemplate: spec.prompt,
        outputName: spec.outputName,
        dependencies: [],
        referencedNames: [],
        usesInput: false,
        status: 'waiting' as const,
        paused: false,
        createdAt: now,
        updatedAt: now,
      }));

      currentState = {
        sessionId: currentState.sessionId,
        runId,
        inputText: currentState.inputText,
        steps: [...currentState.steps, ...newSteps],
        outputs: { ...currentState.outputs },
        briefedModels: [...(currentState.briefedModels ?? [])],
        stopped: false,
        updatedAt: now,
      };

      const active = attachScheduler(currentState);
      await persistState();
      await broadcastSnapshot();

      void active.start();

      return {
        ok: true,
        stepIds: newSteps.map((s) => s.id),
        snapshot: await buildSnapshot(),
      };
    }

    case 'PANEL_RETRY_STEP': {
      const active = scheduler ?? attachScheduler(currentState);
      active.retryStep(message.stepId);
      return { ok: true };
    }

    case 'PANEL_CHECK_TAB_STEP': {
      const active = scheduler ?? attachScheduler(currentState);
      const recovered = await active.checkAndRecoverStep(message.stepId);
      return { ok: true, recovered };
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
      const brief = message.includeHandoff ? formatHandoffBrief(handoff) : undefined;
      active.reassignStep(message.stepId, message.model, brief);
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

    case 'PANEL_GET_SELECTOR_OVERRIDES': {
      const res = await chrome.storage.local.get(SELECTOR_OVERRIDES_STORAGE_KEY);
      const overrides =
        (res[SELECTOR_OVERRIDES_STORAGE_KEY] as AllSelectorOverrides | undefined) ?? {};
      return { ok: true, overrides };
    }

    case 'PANEL_SAVE_SELECTOR_OVERRIDES': {
      const res = await chrome.storage.local.get(SELECTOR_OVERRIDES_STORAGE_KEY);
      const all =
        (res[SELECTOR_OVERRIDES_STORAGE_KEY] as AllSelectorOverrides | undefined) ?? {};
      const cleaned: Record<string, string> = {};
      for (const [k, v] of Object.entries(message.overrides)) {
        if (typeof v === 'string' && v.trim()) {
          cleaned[k] = v.trim();
        }
      }
      if (Object.keys(cleaned).length > 0) {
        all[message.model] = cleaned;
      } else {
        delete all[message.model];
      }
      await chrome.storage.local.set({ [SELECTOR_OVERRIDES_STORAGE_KEY]: all });
      return { ok: true, overrides: all };
    }

    case 'PANEL_RESET_SELECTOR_OVERRIDES': {
      const res = await chrome.storage.local.get(SELECTOR_OVERRIDES_STORAGE_KEY);
      const all =
        (res[SELECTOR_OVERRIDES_STORAGE_KEY] as AllSelectorOverrides | undefined) ?? {};
      delete all[message.model];
      await chrome.storage.local.set({ [SELECTOR_OVERRIDES_STORAGE_KEY]: all });
      return { ok: true, overrides: all };
    }

    case 'PANEL_AUTO_DETECT_SELECTORS': {
      await tabManager.openOrFocusTab(message.model);
      await new Promise((r) => setTimeout(r, 350));
      const res = await tabManager.sendToModelTab<{
        detected: Record<string, string>;
        notes: Record<string, string>;
      }>(message.model, { type: 'CONTENT_AUTO_DETECT_SELECTORS' });
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      return { ok: true, detected: res.data.detected, notes: res.data.notes };
    }

    case 'PANEL_PICK_SELECTOR': {
      await tabManager.openOrFocusTab(message.model);
      await new Promise((r) => setTimeout(r, 350));
      const promptLabel = `${MODEL_LABELS[message.model]} ${SELECTOR_SLOT_LABELS[message.slot]}`;
      const res = await tabManager.sendToModelTab<{
        ok: boolean;
        selector?: string;
        cancelled?: boolean;
      }>(message.model, { type: 'CONTENT_START_PICKER', promptLabel });
      if (!res.ok) {
        return { ok: false, error: res.error };
      }
      if (!res.data.ok || !res.data.selector) {
        return { ok: false, cancelled: true };
      }
      // Save immediately as runtime override for that slot
      const stored = await chrome.storage.local.get(SELECTOR_OVERRIDES_STORAGE_KEY);
      const all =
        (stored[SELECTOR_OVERRIDES_STORAGE_KEY] as AllSelectorOverrides | undefined) ?? {};
      all[message.model] = {
        ...(all[message.model] ?? {}),
        [message.slot]: res.data.selector,
      };
      await chrome.storage.local.set({ [SELECTOR_OVERRIDES_STORAGE_KEY]: all });
      return { ok: true, selector: res.data.selector, overrides: all };
    }
  }
}

// Kick off initialization immediately when the service worker wakes
void ensureInitialized();
