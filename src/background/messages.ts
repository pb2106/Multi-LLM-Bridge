import {
  SelectorSlot,
  SiteSelectorOverrides,
} from '../adapters/selector-overrides.js';
import {
  AdapterErrorResult,
  ExecutionState,
  MediaItem,
  ModelId,
  ProjectHandoff,
  SchedulerSettings,
} from '../core/types.js';

// ---- Messages: Background -> Content Script ----

export type ContentRequest =
  | { type: 'CONTENT_HEALTH_CHECK' }
  | { type: 'CONTENT_FILL'; text: string }
  | { type: 'CONTENT_SEND' }
  | {
      type: 'CONTENT_POLL';
      promptTag: string;
      assistantCountBefore: number;
    }
  | { type: 'CONTENT_CHECK_ALREADY_SENT'; promptTag: string }
  | { type: 'CONTENT_AUTO_DETECT_SELECTORS' }
  | { type: 'CONTENT_START_PICKER'; promptLabel: string };

export interface ContentPollResponse {
  hasStarted: boolean;
  isDone: boolean;
  reply?: { text: string; media: MediaItem[]; truncated?: boolean };
  error?: AdapterErrorResult;
}

export interface ContentCheckSentResponse {
  found: boolean;
  done: boolean;
  reply?: { text: string; media: MediaItem[]; truncated?: boolean };
  error?: AdapterErrorResult;
}

// ---- Messages: Side Panel -> Background ----

export interface TabStatusInfo {
  model: ModelId;
  tabId: number | null;
  connected: boolean;
  url?: string;
}

export interface HubSnapshot {
  state: ExecutionState;
  settings: SchedulerSettings;
  handoff: ProjectHandoff;
  tabs: Record<ModelId, TabStatusInfo>;
}

export type PanelRequest =
  | { type: 'PANEL_GET_SNAPSHOT' }
  | { type: 'PANEL_RUN_FLOW'; flowText: string; inputText?: string }
  | {
      type: 'PANEL_RUN_DIRECT_STEPS';
      steps: Array<{ model: ModelId; prompt: string; outputName?: string }>;
    }
  | { type: 'PANEL_STOP_ALL' }
  | { type: 'PANEL_NEW_SESSION' }
  | { type: 'PANEL_OPEN_MODEL_TAB'; model: ModelId }
  | { type: 'PANEL_UPDATE_SETTINGS'; settings: Partial<SchedulerSettings> }
  | { type: 'PANEL_UPDATE_HANDOFF'; handoff: Partial<ProjectHandoff> }
  | { type: 'PANEL_RETRY_STEP'; stepId: string }
  | { type: 'PANEL_CHECK_TAB_STEP'; stepId: string }
  | { type: 'PANEL_SKIP_STEP'; stepId: string }
  | { type: 'PANEL_PASTE_MANUAL'; stepId: string; text: string }
  | {
      type: 'PANEL_REASSIGN_STEP';
      stepId: string;
      model: ModelId;
      includeHandoff?: boolean;
    }
  | { type: 'PANEL_CONFIRM_OVER_LIMIT'; stepId: string }
  | { type: 'PANEL_CONFIRM_TOOL'; stepId: string }
  | { type: 'PANEL_CONFIRM_MEDIA'; stepId: string }
  | { type: 'PANEL_EDIT_AND_RERUN'; stepId: string; newReply: string }
  | { type: 'PANEL_AUTO_DETECT_SELECTORS'; model: ModelId }
  | { type: 'PANEL_PICK_SELECTOR'; model: ModelId; slot: SelectorSlot }
  | { type: 'PANEL_GET_SELECTOR_OVERRIDES' }
  | {
      type: 'PANEL_SAVE_SELECTOR_OVERRIDES';
      model: ModelId;
      overrides: SiteSelectorOverrides;
    }
  | { type: 'PANEL_RESET_SELECTOR_OVERRIDES'; model: ModelId };

// ---- Messages: Background -> Side Panel ----

export type BackgroundEvent = {
  type: 'BG_SNAPSHOT_UPDATED';
  snapshot: HubSnapshot;
};
