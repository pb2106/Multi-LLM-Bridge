import {
  BackgroundEvent,
  HubSnapshot,
  PanelRequest,
} from '../background/messages.js';
import {
  MODEL_IDS,
  MODEL_LABELS,
  ModelId,
  RoleAlias,
  Step,
  ValidationError,
} from '../core/types.js';
import { renderSanitisedMarkdown } from './sanitize.js';

const modelBarEl = document.getElementById('model-bar')!;
const chatStreamEl = document.getElementById('chat-stream')!;
const modeBadgeEl = document.getElementById('mode-badge')!;
const validationErrorsEl = document.getElementById('validation-errors')!;
const flowInputEl = document.getElementById('flow-input') as HTMLTextAreaElement;
const inputTextEl = document.getElementById('input-text') as HTMLTextAreaElement;
const inputFileEl = document.getElementById('input-file') as HTMLInputElement;
const inputIndicatorEl = document.getElementById('input-indicator')!;
const defaultModelSelect = document.getElementById(
  'default-model-select'
) as HTMLSelectElement;

const btnRun = document.getElementById('btn-run')!;
const btnStopAll = document.getElementById('btn-stop-all')!;
const btnNewSession = document.getElementById('btn-new-session')!;
const btnClearInput = document.getElementById('btn-clear-input')!;
const btnSettings = document.getElementById('btn-settings')!;
const settingsDrawer = document.getElementById('settings-drawer')!;
const setMaxPromptEl = document.getElementById('set-max-prompt') as HTMLInputElement;
const setStabilitySecEl = document.getElementById('set-stability-sec') as HTMLInputElement;
const setTimeoutSecEl = document.getElementById('set-timeout-sec') as HTMLInputElement;
const aliasesEditorEl = document.getElementById('aliases-editor')!;
const btnSaveSettings = document.getElementById('btn-save-settings')!;

let currentSnapshot: HubSnapshot | null = null;
const manualPasteOpen = new Set<string>();
const manualPasteDrafts = new Map<string, string>();

async function sendPanelMessage<T = unknown>(message: PanelRequest): Promise<T> {
  return (await chrome.runtime.sendMessage(message)) as T;
}

function showValidationErrors(errors: ValidationError[] | string[]): void {
  if (errors.length === 0) {
    validationErrorsEl.classList.add('hidden');
    validationErrorsEl.textContent = '';
    return;
  }
  validationErrorsEl.textContent = errors
    .map((e) => (typeof e === 'string' ? e : e.message))
    .join('\n');
  validationErrorsEl.classList.remove('hidden');
}

function updateInputIndicator(): void {
  const len = inputTextEl.value.trim().length;
  inputIndicatorEl.textContent = len > 0 ? `(${len} chars attached)` : '';
}

function describePauseReason(step: Step): string {
  switch (step.pauseReason) {
    case 'fill_only_confirm':
      return `Filled in ${MODEL_LABELS[step.model]}. Press Send in the ${MODEL_LABELS[step.model]} tab — the bridge will capture the reply automatically.`;
    case 'rate_limit':
      return step.error ?? `${MODEL_LABELS[step.model]} hit a usage limit.`;
    case 'missing_selector':
      return step.error ?? `Could not locate ${MODEL_LABELS[step.model]} page elements.`;
    case 'login_required':
      return step.error ?? `Please log in to ${MODEL_LABELS[step.model]} in its tab.`;
    case 'captcha':
      return step.error ?? `Captcha detected in ${MODEL_LABELS[step.model]} tab. Solve it manually, then click Retry.`;
    case 'prompt_too_long':
      return step.error ?? 'Prompt exceeds configured length limit.';
    case 'dependency_skipped':
      return step.error ?? 'Paused because an upstream step was skipped.';
    case 'tool_confirm':
      return `Enable tool "${step.tool}" in the ${MODEL_LABELS[step.model]} tab, then click Confirm.`;
    case 'media_attach':
      return `Attach the downloaded media file in the ${MODEL_LABELS[step.model]} tab, then click Confirm.`;
    default:
      return step.error ?? 'Step paused.';
  }
}

function renderModelBar(snapshot: HubSnapshot): void {
  modelBarEl.textContent = '';
  for (const model of MODEL_IDS) {
    const info = snapshot.tabs[model];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'model-chip';
    btn.title = info.connected
      ? `Focus ${MODEL_LABELS[model]} tab`
      : `Open ${MODEL_LABELS[model]}`;

    const label = document.createElement('span');
    label.textContent = MODEL_LABELS[model];

    const dot = document.createElement('span');
    dot.className = `dot${info.connected ? ' connected' : ''}`;

    btn.append(label, dot);
    btn.addEventListener('click', () => {
      void sendPanelMessage({ type: 'PANEL_OPEN_MODEL_TAB', model });
    });
    modelBarEl.appendChild(btn);
  }
}

function renderStepCard(step: Step): HTMLElement {
  const card = document.createElement('article');
  card.className = 'step-card';
  card.dataset.stepId = step.id;

  // Header
  const header = document.createElement('div');
  header.className = 'step-header';

  const meta = document.createElement('div');
  meta.className = 'step-meta';

  const badge = document.createElement('span');
  badge.className = `model-badge ${step.model}`;
  badge.textContent = step.tool
    ? `${MODEL_LABELS[step.model]}:${step.tool}`
    : MODEL_LABELS[step.model];
  meta.appendChild(badge);

  if (step.outputName) {
    const out = document.createElement('span');
    out.className = 'output-badge';
    out.textContent = `-> ${step.outputName}`;
    meta.appendChild(out);
  }

  const statusPill = document.createElement('span');
  statusPill.className = `status-pill ${step.status}`;
  statusPill.textContent = step.paused ? `${step.status} (paused)` : step.status;

  header.append(meta, statusPill);
  card.appendChild(header);

  // Prompt preview
  const promptEl = document.createElement('div');
  promptEl.className = 'step-prompt';
  promptEl.textContent = step.resolvedPrompt ?? step.rawTemplate;
  card.appendChild(promptEl);

  // Pause banner & controls
  if (step.paused) {
    const banner = document.createElement('div');
    banner.className = 'pause-banner';

    const msg = document.createElement('div');
    const timeStr = new Date(step.updatedAt).toLocaleTimeString();
    msg.textContent =
      step.pauseReason === 'fill_only_confirm'
        ? describePauseReason(step)
        : `${describePauseReason(step)} (${timeStr})`;
    banner.appendChild(msg);

    const actions = document.createElement('div');
    actions.className = 'pause-actions';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className =
      step.pauseReason === 'fill_only_confirm'
        ? 'btn btn-primary btn-sm'
        : 'btn btn-secondary btn-sm';
    openBtn.textContent = `Open ${MODEL_LABELS[step.model]} tab`;
    openBtn.addEventListener('click', () => {
      void sendPanelMessage({ type: 'PANEL_OPEN_MODEL_TAB', model: step.model });
    });
    actions.appendChild(openBtn);

    if (step.pauseReason === 'prompt_too_long') {
      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'btn btn-primary btn-sm';
      confirmBtn.textContent = 'Send Anyway';
      confirmBtn.addEventListener('click', () => {
        void sendPanelMessage({ type: 'PANEL_CONFIRM_OVER_LIMIT', stepId: step.id });
      });
      actions.appendChild(confirmBtn);
    }

    if (step.pauseReason !== 'fill_only_confirm') {
      const checkBtn = document.createElement('button');
      checkBtn.type = 'button';
      checkBtn.className = 'btn btn-secondary btn-sm';
      checkBtn.textContent = 'Check Tab';
      checkBtn.title = 'Check if reply is already in the tab without resending';
      checkBtn.addEventListener('click', async () => {
        checkBtn.textContent = 'Checking...';
        checkBtn.disabled = true;
        const res = await sendPanelMessage<{ ok: boolean; recovered?: boolean }>({
          type: 'PANEL_CHECK_TAB_STEP',
          stepId: step.id,
        });
        if (!res?.recovered) {
          checkBtn.textContent = 'Not found in tab';
          setTimeout(() => {
            checkBtn.textContent = 'Check Tab';
            checkBtn.disabled = false;
          }, 1500);
        }
      });
      actions.appendChild(checkBtn);

      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'btn btn-primary btn-sm';
      retryBtn.textContent = 'Retry';
      retryBtn.title = 'Re-fill this prompt into the open tab';
      retryBtn.addEventListener('click', () => {
        retryBtn.textContent = 'Retrying...';
        retryBtn.disabled = true;
        void sendPanelMessage({ type: 'PANEL_RETRY_STEP', stepId: step.id });
      });
      actions.appendChild(retryBtn);
    }

    const pasteBtn = document.createElement('button');
    pasteBtn.type = 'button';
    pasteBtn.className = 'btn btn-secondary btn-sm';
    pasteBtn.textContent = 'Paste manually';
    pasteBtn.addEventListener('click', () => {
      if (manualPasteOpen.has(step.id)) {
        manualPasteOpen.delete(step.id);
      } else {
        manualPasteOpen.add(step.id);
      }
      if (currentSnapshot) render(currentSnapshot);
    });
    actions.appendChild(pasteBtn);

    const skipBtn = document.createElement('button');
    skipBtn.type = 'button';
    skipBtn.className = 'btn btn-ghost btn-sm';
    skipBtn.textContent = 'Skip';
    skipBtn.addEventListener('click', () => {
      void sendPanelMessage({ type: 'PANEL_SKIP_STEP', stepId: step.id });
    });
    actions.appendChild(skipBtn);

    banner.appendChild(actions);

    if (manualPasteOpen.has(step.id)) {
      const pasteBox = document.createElement('div');
      pasteBox.className = 'manual-paste-box';

      const ta = document.createElement('textarea');
      ta.rows = 3;
      ta.placeholder = 'Paste the model reply here...';
      ta.value = manualPasteDrafts.get(step.id) ?? '';
      ta.addEventListener('input', () => {
        manualPasteDrafts.set(step.id, ta.value);
      });

      const submitBtn = document.createElement('button');
      submitBtn.type = 'button';
      submitBtn.className = 'btn btn-primary btn-sm';
      submitBtn.textContent = 'Save Pasted Reply';
      submitBtn.addEventListener('click', () => {
        const text = ta.value.trim();
        if (!text) return;
        manualPasteOpen.delete(step.id);
        manualPasteDrafts.delete(step.id);
        void sendPanelMessage({
          type: 'PANEL_PASTE_MANUAL',
          stepId: step.id,
          text,
        });
      });

      pasteBox.append(ta, submitBtn);
      banner.appendChild(pasteBox);
    }

    card.appendChild(banner);
  }

  // Reply (sanitised Markdown, never raw HTML)
  if (step.reply) {
    const replyEl = document.createElement('div');
    replyEl.className = 'step-reply';
    replyEl.innerHTML = renderSanitisedMarkdown(step.editedReply ?? step.reply);
    card.appendChild(replyEl);
  }

  return card;
}

function render(snapshot: HubSnapshot): void {
  currentSnapshot = snapshot;

  modeBadgeEl.textContent =
    snapshot.settings.sendMode === 'auto' ? 'Auto mode' : 'Fill-only mode';
  defaultModelSelect.value = snapshot.settings.defaultModel;

  if (settingsDrawer.classList.contains('hidden')) {
    setMaxPromptEl.value = String(snapshot.settings.maxPromptLength);
    setStabilitySecEl.value = String(snapshot.settings.stabilityMs / 1000);
    setTimeoutSecEl.value = String(snapshot.settings.stepTimeoutMs / 1000);
  }

  renderModelBar(snapshot);

  chatStreamEl.textContent = '';
  if (snapshot.state.steps.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = `
      <p>Type a flow or normal chat below. Example:</p>
      <pre>@claude audit this: {input} -&gt; a
@claude summarize {a}</pre>
      <p>In <strong>Fill-only mode</strong>, the bridge fills the prompt in your tab and captures the reply after you press Send.</p>
    `;
    chatStreamEl.appendChild(empty);
    return;
  }

  for (const step of snapshot.state.steps) {
    chatStreamEl.appendChild(renderStepCard(step));
  }
  chatStreamEl.scrollTop = chatStreamEl.scrollHeight;
}

// ---- Event Listeners ----

btnRun.addEventListener('click', async () => {
  const flowText = flowInputEl.value.trim();
  if (!flowText) return;
  showValidationErrors([]);

  const res = await sendPanelMessage<
    | { ok: true; snapshot: HubSnapshot }
    | { ok: false; errors?: ValidationError[]; error?: string }
  >({
    type: 'PANEL_RUN_FLOW',
    flowText,
    inputText: inputTextEl.value.trim() ? inputTextEl.value : undefined,
  });

  if (!res.ok) {
    if (res.errors && res.errors.length > 0) {
      showValidationErrors(res.errors);
    } else if (res.error) {
      showValidationErrors([res.error]);
    }
    return;
  }

  flowInputEl.value = '';
  render(res.snapshot);
});

flowInputEl.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    btnRun.click();
  }
});

btnStopAll.addEventListener('click', () => {
  void sendPanelMessage({ type: 'PANEL_STOP_ALL' });
});

function renderAliasesEditor(aliases: RoleAlias[]): void {
  aliasesEditorEl.textContent = '';
  for (const item of aliases) {
    const row = document.createElement('div');
    row.className = 'alias-row';

    const aliasInput = document.createElement('input');
    aliasInput.type = 'text';
    aliasInput.value = item.alias;
    aliasInput.placeholder = 'alias';
    aliasInput.dataset.field = 'alias';

    const modelSelect = document.createElement('select');
    modelSelect.dataset.field = 'model';
    for (const m of MODEL_IDS) {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = MODEL_LABELS[m];
      if (m === item.model) opt.selected = true;
      modelSelect.appendChild(opt);
    }

    const jobInput = document.createElement('input');
    jobInput.type = 'text';
    jobInput.value = item.job;
    jobInput.placeholder = 'job description';
    jobInput.dataset.field = 'job';

    row.append(aliasInput, modelSelect, jobInput);
    aliasesEditorEl.appendChild(row);
  }
}

btnSettings.addEventListener('click', () => {
  settingsDrawer.classList.toggle('hidden');
  if (!settingsDrawer.classList.contains('hidden') && currentSnapshot) {
    setMaxPromptEl.value = String(currentSnapshot.settings.maxPromptLength);
    setStabilitySecEl.value = String(currentSnapshot.settings.stabilityMs / 1000);
    setTimeoutSecEl.value = String(currentSnapshot.settings.stepTimeoutMs / 1000);
    renderAliasesEditor(currentSnapshot.settings.aliases);
  }
});

btnSaveSettings.addEventListener('click', async () => {
  const maxPromptLength = Math.max(100, Number(setMaxPromptEl.value) || 24000);
  const stabilityMs = Math.max(500, Math.round((Number(setStabilitySecEl.value) || 2.5) * 1000));
  const stepTimeoutMs = Math.max(15000, Math.round((Number(setTimeoutSecEl.value) || 180) * 1000));

  const aliases: RoleAlias[] = [];
  for (const row of Array.from(aliasesEditorEl.querySelectorAll('.alias-row'))) {
    const alias = (row.querySelector<HTMLInputElement>('[data-field="alias"]')?.value ?? '')
      .trim()
      .replace(/^@+/, '');
    const model = (row.querySelector<HTMLSelectElement>('[data-field="model"]')?.value ??
      'claude') as ModelId;
    const job = (row.querySelector<HTMLInputElement>('[data-field="job"]')?.value ?? '').trim();
    if (alias) {
      aliases.push({ alias, model, job });
    }
  }

  await sendPanelMessage({
    type: 'PANEL_UPDATE_SETTINGS',
    settings: {
      maxPromptLength,
      stabilityMs,
      stepTimeoutMs,
      ...(aliases.length > 0 ? { aliases } : {}),
    },
  });
  settingsDrawer.classList.add('hidden');
});

btnNewSession.addEventListener('click', () => {
  manualPasteOpen.clear();
  manualPasteDrafts.clear();
  showValidationErrors([]);
  void sendPanelMessage({ type: 'PANEL_NEW_SESSION' });
});

defaultModelSelect.addEventListener('change', () => {
  void sendPanelMessage({
    type: 'PANEL_UPDATE_SETTINGS',
    settings: { defaultModel: defaultModelSelect.value as ModelId },
  });
});

inputTextEl.addEventListener('input', updateInputIndicator);

inputFileEl.addEventListener('change', async () => {
  const file = inputFileEl.files?.[0];
  if (!file) return;
  const text = await file.text();
  inputTextEl.value = text;
  updateInputIndicator();
  inputFileEl.value = '';
});

btnClearInput.addEventListener('click', () => {
  inputTextEl.value = '';
  updateInputIndicator();
});

chrome.runtime.onMessage.addListener((message: BackgroundEvent) => {
  if (message?.type === 'BG_SNAPSHOT_UPDATED') {
    render(message.snapshot);
  }
});

// Initial load
sendPanelMessage<{ ok: true; snapshot: HubSnapshot }>({
  type: 'PANEL_GET_SNAPSHOT',
}).then((res) => {
  if (res?.ok && res.snapshot) {
    render(res.snapshot);
  }
});
