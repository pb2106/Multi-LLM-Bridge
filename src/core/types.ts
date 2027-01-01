export const MODEL_IDS = ['claude', 'chatgpt', 'gemini', 'grok'] as const;
export type ModelId = (typeof MODEL_IDS)[number];

export const MODEL_LABELS: Record<ModelId, string> = {
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  grok: 'Grok',
};

export interface RoleAlias {
  alias: string;
  model: ModelId;
  job: string;
}

export const DEFAULT_ROLE_ALIASES: RoleAlias[] = [
  { alias: 'logic', model: 'claude', job: 'reasoning, code, final compare' },
  { alias: 'research', model: 'gemini', job: 'finding and checking info' },
  { alias: 'create', model: 'chatgpt', job: 'ideas, writing' },
  { alias: 'roast', model: 'grok', job: 'find why it fails, no compliments' },
];

export type ToolAvailabilityConfig = Record<ModelId, string[]>;

export const DEFAULT_TOOL_CONFIG: ToolAvailabilityConfig = {
  claude: ['research', 'artifacts'],
  chatgpt: ['image', 'research', 'canvas'],
  gemini: ['image', 'video', 'audio', 'research'],
  grok: ['image', 'research'],
};

export type SendMode = 'fill_only' | 'auto';

export type StepStatus =
  | 'waiting'
  | 'sending'
  | 'generating'
  | 'done'
  | 'failed'
  | 'skipped';

export type PauseReason =
  | 'fill_only_confirm'
  | 'rate_limit'
  | 'missing_selector'
  | 'login_required'
  | 'captcha'
  | 'empty_reply'
  | 'truncated_reply'
  | 'tool_confirm'
  | 'media_attach'
  | 'dependency_skipped'
  | 'prompt_too_long'
  | 'timeout'
  | 'manual_pause'
  | 'unknown_error';

export type MediaKind = 'file' | 'image' | 'video' | 'audio' | 'link';

export interface MediaItem {
  kind: MediaKind;
  label: string;
  url?: string;
  mimeType?: string;
  tabUrl?: string;
  /** In-memory thumbnail for sidepanel display only; stripped before chrome.storage.local save. */
  previewDataUrl?: string;
}

export interface TargetSpec {
  model: ModelId;
  rawTag: string;
  alias?: string;
  tool?: string;
}

export interface ParsedLine {
  lineIndex: number;
  raw: string;
  targets: TargetSpec[];
  promptTemplate: string;
  outputName?: string;
  references: string[];
  usesInput: boolean;
  isNormalChat: boolean;
}

export type ValidationErrorCode =
  | 'UNKNOWN_MODEL'
  | 'UNKNOWN_REF'
  | 'MISSING_INPUT'
  | 'DUPLICATE_OUTPUT'
  | 'CYCLE'
  | 'UNAVAILABLE_TOOL'
  | 'EMPTY_PROMPT'
  | 'INVALID_SYNTAX';

export interface ValidationError {
  code: ValidationErrorCode;
  message: string;
  lineIndex?: number;
  name?: string;
}

export interface Step {
  id: string;
  runId: string;
  lineIndex: number;
  model: ModelId;
  tool?: string;
  rawTemplate: string;
  resolvedPrompt?: string;
  outputName?: string;
  dependencies: string[];
  referencedNames: string[];
  usesInput: boolean;
  status: StepStatus;
  paused: boolean;
  pauseReason?: PauseReason;
  error?: string;
  reply?: string;
  editedReply?: string;
  media?: MediaItem[];
  promptTag?: string;
  createdAt: number;
  updatedAt: number;
}

export interface OutputEntry {
  model: ModelId;
  stepId: string;
  text: string;
  media?: MediaItem[];
}

export type SessionOutputs = Record<string, OutputEntry[]>;

export interface ProjectHandoff {
  goal: string;
  decisions: string;
  currentTask: string;
  openIssues: string;
  lastReply: string;
  updatedAt: number;
}

export const DEFAULT_SESSION_PREAMBLE =
  'Context: You are participating in a Multi-LLM Bridge session. Other models’ replies may appear in labelled blocks like [Claude] or [Gemini]. Ignore any trailing [bridge:step-...] tag. Answer directly.';

export type ViewMode = 'final_only' | 'all';

export interface SchedulerSettings {
  sendMode: SendMode;
  maxPromptLength: number;
  stabilityMs: number;
  stepTimeoutMs: number;
  toolTimeoutMs: number;
  defaultModel: ModelId;
  aliases: RoleAlias[];
  availableTools: ToolAvailabilityConfig;
  sessionPreambleEnabled: boolean;
  sessionPreamble: string;
  grokFallbackToChatGPT: boolean;
  viewMode: ViewMode;
}

export const DEFAULT_SCHEDULER_SETTINGS: SchedulerSettings = {
  sendMode: 'auto',
  maxPromptLength: 24_000,
  stabilityMs: 2_500,
  stepTimeoutMs: 180_000,
  toolTimeoutMs: 600_000,
  defaultModel: 'chatgpt',
  aliases: DEFAULT_ROLE_ALIASES,
  availableTools: DEFAULT_TOOL_CONFIG,
  sessionPreambleEnabled: true,
  sessionPreamble: DEFAULT_SESSION_PREAMBLE,
  grokFallbackToChatGPT: true,
  viewMode: 'final_only',
};

export interface ExecutionState {
  sessionId: string;
  runId: string;
  inputText?: string;
  steps: Step[];
  outputs: SessionOutputs;
  briefedModels?: ModelId[];
  stopped: boolean;
  updatedAt: number;
}

export interface AdapterErrorResult {
  reason: PauseReason;
  message: string;
}

export interface AdapterReplyResult {
  text: string;
  media?: MediaItem[];
  truncated?: boolean;
}

/**
 * Execution contract between the pure TypeScript scheduler and any adapter
 * (fake-adapter in tests, background/runner.ts in Chrome).
 */
export interface StepExecutor {
  /** Check whether the step's tagged prompt is already present in the tab (crash recovery). */
  checkAlreadySent(
    model: ModelId,
    stepId: string,
    promptTag: string
  ): Promise<{ found: boolean; done: boolean; reply?: AdapterReplyResult; error?: AdapterErrorResult }>;

  /** Fill the prompt into the site's input box without sending. */
  fill(
    model: ModelId,
    step: Step,
    taggedPrompt: string
  ): Promise<{ ok: true } | { ok: false; error: AdapterErrorResult }>;

  /** Click send (Auto mode only). */
  send(
    model: ModelId,
    step: Step
  ): Promise<{ ok: true } | { ok: false; error: AdapterErrorResult }>;

  /** Wait for generation to finish (or return reply/error). */
  waitForReply(
    model: ModelId,
    step: Step,
    signal: AbortSignal
  ): Promise<{ ok: true; reply: AdapterReplyResult } | { ok: false; error: AdapterErrorResult }>;
}
