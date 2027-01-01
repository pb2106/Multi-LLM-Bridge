import {
  BackgroundEvent,
  HubSnapshot,
  PanelRequest,
} from '../background/messages.js';
import {
  expandPresetCommand,
  extractDraftFlowForReview,
  formatHandoffBrief,
  MODEL_IDS,
  MODEL_LABELS,
  ModelId,
  ProjectHandoff,
  RoleAlias,
  Step,
  ToolAvailabilityConfig,
  ValidationError,
} from '../core/index.js';
import { renderSanitisedMarkdown } from './sanitize.js';
import { WorkflowController } from './workflow-ui.js';

const modelBarEl = document.getElementById('model-bar')!;
const folderBarEl = document.getElementById('folder-bar')!;
const workflowPanelEl = document.getElementById('workflow-panel')!;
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
const btnViewMode = document.getElementById('btn-view-mode')!;

// Settings drawer
const btnSettings = document.getElementById('btn-settings')!;
const settingsDrawer = document.getElementById('settings-drawer')!;
const setAutoModeEl = document.getElementById('set-auto-mode') as HTMLInputElement;
const autoModeWarningEl = document.getElementById('auto-mode-warning')!;
const setGrokFallbackEl = document.getElementById(
  'set-grok-fallback'
) as HTMLInputElement;
const setMaxPromptEl = document.getElementById('set-max-prompt') as HTMLInputElement;
const setStabilitySecEl = document.getElementById('set-stability-sec') as HTMLInputElement;
const setTimeoutSecEl = document.getElementById('set-timeout-sec') as HTMLInputElement;
const setToolTimeoutSecEl = document.getElementById(
  'set-tool-timeout-sec'
) as HTMLInputElement;
const aliasesEditorEl = document.getElementById('aliases-editor')!;
const toolsEditorEl = document.getElementById('tools-editor')!;
const setPreambleEnabledEl = document.getElementById(
  'set-preamble-enabled'
) as HTMLInputElement;
const setPreambleTextEl = document.getElementById(
  'set-preamble-text'
) as HTMLTextAreaElement;
const btnSaveSettings = document.getElementById('btn-save-settings')!;

// Handoff drawer
const btnHandoff = document.getElementById('btn-handoff')!;
const handoffDrawer = document.getElementById('handoff-drawer')!;
const hoGoalEl = document.getElementById('ho-goal') as HTMLInputElement;
const hoDecisionsEl = document.getElementById('ho-decisions') as HTMLTextAreaElement;
const hoTaskEl = document.getElementById('ho-task') as HTMLTextAreaElement;
const hoIssuesEl = document.getElementById('ho-issues') as HTMLTextAreaElement;
const hoLastReplyEl = document.getElementById('ho-last-reply') as HTMLTextAreaElement;
const btnCopyHandoff = document.getElementById('btn-copy-handoff')!;
const btnSendHandoff = document.getElementById('btn-send-handoff')!;
const btnSaveHandoff = document.getElementById('btn-save-handoff')!;

let currentSnapshot: HubSnapshot | null = null;
const manualPasteOpen = new Set<string>();
const manualPasteDrafts = new Map<string, string>();
const editReplyOpen = new Set<string>();
const editReplyDrafts = new Map<string, string>();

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
      return (
        step.error ??
        `${MODEL_LABELS[step.model]} hit a usage limit. Reassign to another model or resume later (state is saved).`
      );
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

  if (step.editedReply) {
    const edited = document.createElement('span');
    edited.className = 'edited-tag';
    edited.textContent = '(edited)';
    meta.appendChild(edited);
  }

  const statusPill = document.createElement('span');
  statusPill.className = `status-pill ${step.status}`;
  statusPill.textContent = step.paused ? `${step.status} (paused)` : step.status;

  header.append(meta, statusPill);
  card.appendChild(header);

  // Compact collapsible prompt preview on completed steps so final replies stay prominent
  const promptText = step.resolvedPrompt ?? step.rawTemplate;
  if (step.status === 'done' && promptText.length > 90) {
    const promptDetails = document.createElement('details');
    promptDetails.className = 'step-prompt-details';
    const summary = document.createElement('summary');
    summary.textContent = `Prompt: ${promptText.slice(0, 72)}…`;
    const body = document.createElement('div');
    body.className = 'step-prompt';
    body.textContent = promptText;
    promptDetails.append(summary, body);
    card.appendChild(promptDetails);
  } else {
    const promptEl = document.createElement('div');
    promptEl.className = 'step-prompt';
    promptEl.textContent = promptText;
    card.appendChild(promptEl);
  }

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

    if (step.pauseReason === 'tool_confirm') {
      const confirmToolBtn = document.createElement('button');
      confirmToolBtn.type = 'button';
      confirmToolBtn.className = 'btn btn-primary btn-sm';
      confirmToolBtn.textContent = `Confirm "${step.tool}" Enabled`;
      confirmToolBtn.addEventListener('click', () => {
        void sendPanelMessage({ type: 'PANEL_CONFIRM_TOOL', stepId: step.id });
      });
      actions.appendChild(confirmToolBtn);
    }

    if (step.pauseReason === 'media_attach') {
      const confirmMediaBtn = document.createElement('button');
      confirmMediaBtn.type = 'button';
      confirmMediaBtn.className = 'btn btn-primary btn-sm';
      confirmMediaBtn.textContent = 'Confirm File Attached';
      confirmMediaBtn.addEventListener('click', () => {
        void sendPanelMessage({ type: 'PANEL_CONFIRM_MEDIA', stepId: step.id });
      });
      actions.appendChild(confirmMediaBtn);
    }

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
      retryBtn.textContent = step.pauseReason === 'rate_limit' ? 'Resume / Retry' : 'Retry';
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

    // Reassign to another model (usage-limit or any failed/paused step)
    if (step.pauseReason !== 'fill_only_confirm') {
      const reassignRow = document.createElement('div');
      reassignRow.className = 'reassign-row';

      const select = document.createElement('select');
      for (const m of MODEL_IDS) {
        if (m === step.model) continue;
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = `Reassign → ${MODEL_LABELS[m]}`;
        select.appendChild(opt);
      }

      const handoffLabel = document.createElement('label');
      handoffLabel.className = 'inline-check';
      handoffLabel.style.fontSize = '11px';
      const handoffCheck = document.createElement('input');
      handoffCheck.type = 'checkbox';
      handoffCheck.checked = step.pauseReason === 'rate_limit';
      handoffLabel.append(handoffCheck, document.createTextNode('with Handoff'));

      const reassignBtn = document.createElement('button');
      reassignBtn.type = 'button';
      reassignBtn.className = 'btn btn-secondary btn-sm';
      reassignBtn.textContent = 'Reassign';
      reassignBtn.addEventListener('click', () => {
        void sendPanelMessage({
          type: 'PANEL_REASSIGN_STEP',
          stepId: step.id,
          model: select.value as ModelId,
          includeHandoff: handoffCheck.checked,
        });
      });

      reassignRow.append(select, handoffLabel, reassignBtn);
      banner.appendChild(reassignRow);
    }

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
    const displayText = step.editedReply ?? step.reply;
    const replyEl = document.createElement('div');
    replyEl.className = 'step-reply';
    replyEl.innerHTML = renderSanitisedMarkdown(displayText);
    card.appendChild(replyEl);

    if (step.status === 'done') {
      const footerActions = document.createElement('div');
      footerActions.className = 'step-footer-actions';

      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'btn btn-secondary btn-sm';
      editBtn.textContent = editReplyOpen.has(step.id)
        ? 'Cancel Edit'
        : 'Edit & Rerun Dependents';
      editBtn.addEventListener('click', () => {
        if (editReplyOpen.has(step.id)) {
          editReplyOpen.delete(step.id);
        } else {
          editReplyOpen.add(step.id);
          if (!editReplyDrafts.has(step.id)) {
            editReplyDrafts.set(step.id, displayText);
          }
        }
        if (currentSnapshot) render(currentSnapshot);
      });
      footerActions.appendChild(editBtn);

      // If this reply came from a /flow plain-English draft, offer "Load into Composer" for user approval
      if (step.rawTemplate.startsWith('Convert the user request below into Multi-LLM Bridge flow lines.')) {
        const loadFlowBtn = document.createElement('button');
        loadFlowBtn.type = 'button';
        loadFlowBtn.className = 'btn btn-primary btn-sm';
        loadFlowBtn.textContent = 'Load Draft into Composer (Review & Run)';
        loadFlowBtn.addEventListener('click', () => {
          flowInputEl.value = extractDraftFlowForReview(displayText);
          flowInputEl.focus();
        });
        footerActions.appendChild(loadFlowBtn);
      }

      card.appendChild(footerActions);

      if (editReplyOpen.has(step.id)) {
        const editBox = document.createElement('div');
        editBox.className = 'manual-paste-box';

        const ta = document.createElement('textarea');
        ta.rows = 4;
        ta.value = editReplyDrafts.get(step.id) ?? displayText;
        ta.addEventListener('input', () => {
          editReplyDrafts.set(step.id, ta.value);
        });

        const saveBtn = document.createElement('button');
        saveBtn.type = 'button';
        saveBtn.className = 'btn btn-primary btn-sm';
        saveBtn.textContent = 'Save Edit & Rerun Dependents';
        saveBtn.addEventListener('click', () => {
          const updated = ta.value.trim();
          if (!updated) return;
          editReplyOpen.delete(step.id);
          editReplyDrafts.delete(step.id);
          void sendPanelMessage({
            type: 'PANEL_EDIT_AND_RERUN',
            stepId: step.id,
            newReply: updated,
          });
        });

        editBox.append(ta, saveBtn);
        card.appendChild(editBox);
      }
    }
  }

  // Media result cards (metadata only — user downloads on the site)
  if (step.media && step.media.length > 0) {
    const mediaWrap = document.createElement('div');
    mediaWrap.className = 'media-cards';

    for (const item of step.media) {
      const mc = document.createElement('div');
      mc.className = 'media-card';

      const info = document.createElement('div');
      info.className = 'media-card-info';

      const kind = document.createElement('span');
      kind.className = 'media-kind-badge';
      kind.textContent = item.kind;

      const label = document.createElement('span');
      label.className = 'media-label';
      label.textContent = item.label;

      info.append(kind, label);

      const openTabBtn = document.createElement('button');
      openTabBtn.type = 'button';
      openTabBtn.className = 'btn btn-secondary btn-sm';
      openTabBtn.textContent = 'Open in tab';
      openTabBtn.addEventListener('click', () => {
        void sendPanelMessage({ type: 'PANEL_OPEN_MODEL_TAB', model: step.model });
      });

      mc.append(info, openTabBtn);
      mediaWrap.appendChild(mc);
    }

    card.appendChild(mediaWrap);
  }

  return card;
}

function populateHandoffInputs(handoff: ProjectHandoff): void {
  hoGoalEl.value = handoff.goal;
  hoDecisionsEl.value = handoff.decisions;
  hoTaskEl.value = handoff.currentTask;
  hoIssuesEl.value = handoff.openIssues;
  hoLastReplyEl.value = handoff.lastReply;
}

function isIntermediateStep(step: Step, allSteps: Step[], latestRunId: string): boolean {
  if (step.status !== 'done' || step.paused) return false;
  // Earlier runs are intermediate once a newer run exists
  if (step.runId !== latestRunId) return true;
  // Any step depended on by another step in the same run is intermediate
  const hasDependent = allSteps.some((other) => other.dependencies.includes(step.id));
  return hasDependent;
}

function render(snapshot: HubSnapshot): void {
  currentSnapshot = snapshot;

  const isAuto = snapshot.settings.sendMode === 'auto';
  modeBadgeEl.textContent = isAuto ? 'Auto mode ⚠' : 'Fill-only mode';
  modeBadgeEl.classList.toggle('auto-active', isAuto);
  defaultModelSelect.value = snapshot.settings.defaultModel;

  const viewMode = snapshot.settings.viewMode ?? 'final_only';
  btnViewMode.textContent = viewMode === 'final_only' ? 'Final Only' : 'All Steps';

  if (settingsDrawer.classList.contains('hidden')) {
    setAutoModeEl.checked = isAuto;
    autoModeWarningEl.classList.toggle('hidden', !isAuto);
    setGrokFallbackEl.checked = snapshot.settings.grokFallbackToChatGPT ?? true;
    setMaxPromptEl.value = String(snapshot.settings.maxPromptLength);
    setStabilitySecEl.value = String(snapshot.settings.stabilityMs / 1000);
    setTimeoutSecEl.value = String(snapshot.settings.stepTimeoutMs / 1000);
    setToolTimeoutSecEl.value = String(
      (snapshot.settings.toolTimeoutMs ?? 600_000) / 1000
    );
    setPreambleEnabledEl.checked = snapshot.settings.sessionPreambleEnabled;
    setPreambleTextEl.value = snapshot.settings.sessionPreamble;
  }

  if (handoffDrawer.classList.contains('hidden')) {
    populateHandoffInputs(snapshot.handoff);
  }

  renderModelBar(snapshot);

  chatStreamEl.textContent = '';
  const steps = snapshot.state.steps;
  if (steps.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = `
      <p>Type a flow, preset (<code>/build</code>, <code>/change</code>, <code>/audit</code>, <code>/brainstorm</code>, <code>/flow</code>), or normal chat below. Example:</p>
      <pre>@claude audit this: {input} -&gt; a
@chatgpt poke holes in {a} -&gt; b
@claude compare {a} {b}</pre>
      <p>Toggle <strong>Final Only</strong> / <strong>All Steps</strong> or switch to <strong>Auto mode</strong> in Settings.</p>
    `;
    chatStreamEl.appendChild(empty);
    return;
  }

  if (viewMode === 'final_only') {
    const latestRunId = steps[steps.length - 1]!.runId;
    const intermediate: Step[] = [];
    const prominent: Step[] = [];

    for (const step of steps) {
      if (isIntermediateStep(step, steps, latestRunId)) {
        intermediate.push(step);
      } else {
        prominent.push(step);
      }
    }

    if (intermediate.length > 0) {
      const details = document.createElement('details');
      details.className = 'intermediate-summary';
      const summary = document.createElement('summary');
      summary.textContent = `${intermediate.length} intermediate step${intermediate.length === 1 ? '' : 's'} collapsed (click to inspect)`;
      const list = document.createElement('div');
      list.className = 'intermediate-list';
      for (const s of intermediate) {
        list.appendChild(renderStepCard(s));
      }
      details.append(summary, list);
      chatStreamEl.appendChild(details);
    }

    for (const step of prominent) {
      chatStreamEl.appendChild(renderStepCard(step));
    }
  } else {
    for (const step of steps) {
      chatStreamEl.appendChild(renderStepCard(step));
    }
  }

  chatStreamEl.scrollTop = chatStreamEl.scrollHeight;
  void workflow.onSnapshot(snapshot);
}

const workflow = new WorkflowController(
  folderBarEl,
  workflowPanelEl,
  sendPanelMessage,
  (msg) => showValidationErrors([msg])
);

// ---- Event Listeners ----

// Preset chips
for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>('.chip-btn'))) {
  btn.addEventListener('click', () => {
    const preset = btn.dataset.preset ?? '';
    flowInputEl.value = preset;
    flowInputEl.focus();
  });
}

btnRun.addEventListener('click', async () => {
  const rawInput = flowInputEl.value.trim();
  if (!rawInput) return;
  showValidationErrors([]);

  // Explicit /build <request> (never auto-detected)
  if (rawInput.startsWith('/build')) {
    const request = rawInput.slice('/build'.length).trim();
    if (!request) {
      showValidationErrors(['Usage: /build <describe what to build>']);
      return;
    }
    if (!currentSnapshot) return;
    flowInputEl.value = '';
    await workflow.startBuild(request, currentSnapshot);
    return;
  }

  // Explicit /change <request> (never auto-detected)
  if (rawInput.startsWith('/change')) {
    const request = rawInput.slice('/change'.length).trim();
    if (!request) {
      showValidationErrors(['Usage: /change <describe what to change>']);
      return;
    }
    if (!currentSnapshot) return;
    flowInputEl.value = '';
    await workflow.startChange(request, currentSnapshot);
    return;
  }

  const preset = expandPresetCommand(rawInput);
  const flowText = preset ? preset.flowText : rawInput;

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

// Handoff drawer
btnHandoff.addEventListener('click', () => {
  settingsDrawer.classList.add('hidden');
  handoffDrawer.classList.toggle('hidden');
  if (!handoffDrawer.classList.contains('hidden') && currentSnapshot) {
    populateHandoffInputs(currentSnapshot.handoff);
  }
});

function readHandoffForm(): Partial<ProjectHandoff> {
  return {
    goal: hoGoalEl.value,
    decisions: hoDecisionsEl.value,
    currentTask: hoTaskEl.value,
    openIssues: hoIssuesEl.value,
    lastReply: hoLastReplyEl.value,
  };
}

btnSaveHandoff.addEventListener('click', async () => {
  await sendPanelMessage({
    type: 'PANEL_UPDATE_HANDOFF',
    handoff: readHandoffForm(),
  });
  handoffDrawer.classList.add('hidden');
});

btnCopyHandoff.addEventListener('click', async () => {
  const draft: ProjectHandoff = {
    goal: hoGoalEl.value,
    decisions: hoDecisionsEl.value,
    currentTask: hoTaskEl.value,
    openIssues: hoIssuesEl.value,
    lastReply: hoLastReplyEl.value,
    updatedAt: Date.now(),
  };
  await navigator.clipboard.writeText(formatHandoffBrief(draft));
  btnCopyHandoff.textContent = 'Copied!';
  setTimeout(() => {
    btnCopyHandoff.textContent = 'Copy Brief';
  }, 1200);
});

btnSendHandoff.addEventListener('click', () => {
  const draft: ProjectHandoff = {
    goal: hoGoalEl.value,
    decisions: hoDecisionsEl.value,
    currentTask: hoTaskEl.value,
    openIssues: hoIssuesEl.value,
    lastReply: hoLastReplyEl.value,
    updatedAt: Date.now(),
  };
  const brief = formatHandoffBrief(draft).replace(/\n+/g, ' ');
  const model = defaultModelSelect.value;
  flowInputEl.value = `@${model} ${brief}`;
  handoffDrawer.classList.add('hidden');
  flowInputEl.focus();
});

// Settings drawer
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

function renderToolsEditor(availableTools: ToolAvailabilityConfig): void {
  toolsEditorEl.textContent = '';
  for (const model of MODEL_IDS) {
    const row = document.createElement('div');
    row.className = 'tool-row';

    const label = document.createElement('span');
    label.textContent = MODEL_LABELS[model];

    const input = document.createElement('input');
    input.type = 'text';
    input.dataset.model = model;
    input.value = (availableTools[model] ?? []).join(', ');
    input.placeholder = 'e.g. image, video, audio, research';

    row.append(label, input);
    toolsEditorEl.appendChild(row);
  }
}

function openSettingsDrawer(): void {
  handoffDrawer.classList.add('hidden');
  settingsDrawer.classList.toggle('hidden');
  if (!settingsDrawer.classList.contains('hidden') && currentSnapshot) {
    const s = currentSnapshot.settings;
    setAutoModeEl.checked = s.sendMode === 'auto';
    autoModeWarningEl.classList.toggle('hidden', s.sendMode !== 'auto');
    setGrokFallbackEl.checked = s.grokFallbackToChatGPT ?? true;
    setMaxPromptEl.value = String(s.maxPromptLength);
    setStabilitySecEl.value = String(s.stabilityMs / 1000);
    setTimeoutSecEl.value = String(s.stepTimeoutMs / 1000);
    setToolTimeoutSecEl.value = String((s.toolTimeoutMs ?? 600_000) / 1000);
    setPreambleEnabledEl.checked = s.sessionPreambleEnabled;
    setPreambleTextEl.value = s.sessionPreamble;
    renderAliasesEditor(s.aliases);
    renderToolsEditor(s.availableTools);
  }
}

btnSettings.addEventListener('click', openSettingsDrawer);
modeBadgeEl.addEventListener('click', openSettingsDrawer);

setAutoModeEl.addEventListener('change', () => {
  autoModeWarningEl.classList.toggle('hidden', !setAutoModeEl.checked);
});

btnViewMode.addEventListener('click', () => {
  if (!currentSnapshot) return;
  const nextMode =
    (currentSnapshot.settings.viewMode ?? 'final_only') === 'final_only'
      ? 'all'
      : 'final_only';
  void sendPanelMessage({
    type: 'PANEL_UPDATE_SETTINGS',
    settings: { viewMode: nextMode },
  });
});

btnSaveSettings.addEventListener('click', async () => {
  const maxPromptLength = Math.max(100, Number(setMaxPromptEl.value) || 24000);
  const stabilityMs = Math.max(500, Math.round((Number(setStabilitySecEl.value) || 2.5) * 1000));
  const stepTimeoutMs = Math.max(15000, Math.round((Number(setTimeoutSecEl.value) || 180) * 1000));
  const toolTimeoutMs = Math.max(
    60000,
    Math.round((Number(setToolTimeoutSecEl.value) || 600) * 1000)
  );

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

  const availableTools: ToolAvailabilityConfig = {
    claude: [],
    chatgpt: [],
    gemini: [],
    grok: [],
  };
  for (const input of Array.from(
    toolsEditorEl.querySelectorAll<HTMLInputElement>('input[data-model]')
  )) {
    const m = input.dataset.model as ModelId;
    availableTools[m] = input.value
      .split(',')
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
  }

  await sendPanelMessage({
    type: 'PANEL_UPDATE_SETTINGS',
    settings: {
      sendMode: setAutoModeEl.checked ? 'auto' : 'fill_only',
      grokFallbackToChatGPT: setGrokFallbackEl.checked,
      maxPromptLength,
      stabilityMs,
      stepTimeoutMs,
      toolTimeoutMs,
      availableTools,
      sessionPreambleEnabled: setPreambleEnabledEl.checked,
      sessionPreamble: setPreambleTextEl.value.trim(),
      ...(aliases.length > 0 ? { aliases } : {}),
    },
  });
  settingsDrawer.classList.add('hidden');
});

btnNewSession.addEventListener('click', () => {
  manualPasteOpen.clear();
  manualPasteDrafts.clear();
  editReplyOpen.clear();
  editReplyDrafts.clear();
  showValidationErrors([]);
  void workflow.reset();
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
void workflow.init().then(() =>
  sendPanelMessage<{ ok: true; snapshot: HubSnapshot }>({
    type: 'PANEL_GET_SNAPSHOT',
  }).then((res) => {
    if (res?.ok && res.snapshot) {
      render(res.snapshot);
    }
  })
);
