import {
  AllSelectorOverrides,
  SELECTOR_SLOT_LABELS,
  SELECTOR_SLOTS,
  SelectorSlot,
  SiteSelectorOverrides,
} from '../adapters/selector-overrides.js';
import {
  BackgroundEvent,
  HubSnapshot,
  PanelRequest,
} from '../background/messages.js';
import {
  COMPOSER_MODE_PLACEHOLDERS,
  ComposerMode,
  DEFAULT_ROLE_ALIASES,
  expandCouncilMode,
  expandPresetCommand,
  extractDraftFlowForReview,
  formatHandoffBrief,
  getActiveTeamModels,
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
const inputPopoverEl = document.getElementById('input-popover')!;
const btnToggleInputText = document.getElementById('btn-toggle-input-text')!;
const btnCloseInputPopover = document.getElementById('btn-close-input-popover')!;
const composerCardEl = document.getElementById('composer-card')!;
const dropOverlayEl = document.getElementById('drop-overlay')!;
const attachmentTrayEl = document.getElementById('attachment-tray')!;
const aliasBarEl = document.getElementById('alias-bar')!;
const defaultModelSelect = document.getElementById(
  'default-model-select'
) as HTMLSelectElement;

const btnRun = document.getElementById('btn-run')!;
const btnStopAll = document.getElementById('btn-stop-all')!;
const btnNewSession = document.getElementById('btn-new-session')!;
const btnViewFinal = document.getElementById('btn-view-final')!;
const btnViewAll = document.getElementById('btn-view-all')!;

// Guide drawer
const btnGuide = document.getElementById('btn-guide')!;
const guideDrawer = document.getElementById('guide-drawer')!;
const guideAliasesEl = document.getElementById('guide-aliases')!;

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
const btnAddAlias = document.getElementById('btn-add-alias')!;
const btnResetAliases = document.getElementById('btn-reset-aliases')!;
const toolsEditorEl = document.getElementById('tools-editor')!;
const setPreambleEnabledEl = document.getElementById(
  'set-preamble-enabled'
) as HTMLInputElement;
const setPreambleTextEl = document.getElementById(
  'set-preamble-text'
) as HTMLTextAreaElement;
const selModelEl = document.getElementById('sel-model') as HTMLSelectElement;
const btnAutoDetectSel = document.getElementById('btn-auto-detect-sel')!;
const btnResetSel = document.getElementById('btn-reset-sel')!;
const btnSaveSel = document.getElementById('btn-save-sel')!;
const selectorsEditorEl = document.getElementById('selectors-editor')!;
const selStatusEl = document.getElementById('sel-status')!;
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
let attachedFileName: string | null = null;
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

function formatSize(chars: number): string {
  if (chars < 1000) return `${chars} chars`;
  return `${(chars / 1024).toFixed(1)} KB`;
}

function renderAttachmentTray(): void {
  const len = inputTextEl.value.trim().length;
  attachmentTrayEl.textContent = '';
  if (len === 0) {
    attachedFileName = null;
    attachmentTrayEl.classList.add('hidden');
    btnToggleInputText.classList.remove('active');
    return;
  }

  attachmentTrayEl.classList.remove('hidden');
  btnToggleInputText.classList.add('active');

  const pill = document.createElement('span');
  pill.className = 'attach-pill';

  const icon = document.createElement('span');
  icon.style.display = 'inline-flex';
  icon.innerHTML =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';

  const title = document.createElement('span');
  title.textContent = attachedFileName ?? '{input} text';

  const meta = document.createElement('span');
  meta.className = 'attach-pill-meta';
  meta.textContent = formatSize(len);

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'attach-pill-remove';
  removeBtn.title = 'Remove {input} attachment';
  removeBtn.textContent = '×';
  removeBtn.addEventListener('click', () => {
    inputTextEl.value = '';
    attachedFileName = null;
    inputPopoverEl.classList.add('hidden');
    renderAttachmentTray();
  });

  pill.append(icon, title, meta, removeBtn);
  attachmentTrayEl.appendChild(pill);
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

  const modelTag = document.createElement('span');
  modelTag.className = 'model-tag';
  const modelDot = document.createElement('span');
  modelDot.className = `model-dot ${step.model}`;
  const modelName = document.createElement('span');
  modelName.textContent = step.tool
    ? `${MODEL_LABELS[step.model]}:${step.tool}`
    : MODEL_LABELS[step.model];
  modelTag.append(modelDot, modelName);
  meta.appendChild(modelTag);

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

    if (step.pauseReason === 'missing_selector') {
      const autoBtn = document.createElement('button');
      autoBtn.type = 'button';
      autoBtn.className = 'btn btn-secondary btn-sm';
      autoBtn.textContent = 'Auto-Detect';
      autoBtn.addEventListener('click', async () => {
        autoBtn.textContent = 'Scanning…';
        const res = await sendPanelMessage<{
          ok: boolean;
          detected?: SiteSelectorOverrides;
          error?: string;
        }>({ type: 'PANEL_AUTO_DETECT_SELECTORS', model: step.model });
        if (res.ok && res.detected && Object.keys(res.detected).length > 0) {
          await sendPanelMessage({
            type: 'PANEL_SAVE_SELECTOR_OVERRIDES',
            model: step.model,
            overrides: res.detected,
          });
          autoBtn.textContent = 'Saved — Retrying…';
          void sendPanelMessage({ type: 'PANEL_RETRY_STEP', stepId: step.id });
        } else {
          autoBtn.textContent = 'Auto-Detect';
          showValidationErrors([
            res.error ?? `Could not auto-detect ${MODEL_LABELS[step.model]} selectors. Try "Pick Input".`,
          ]);
        }
      });

      const pickBtn = document.createElement('button');
      pickBtn.type = 'button';
      pickBtn.className = 'btn btn-secondary btn-sm';
      pickBtn.textContent = 'Pick Input';
      pickBtn.addEventListener('click', async () => {
        pickBtn.textContent = 'Click in tab…';
        const res = await sendPanelMessage<{
          ok: boolean;
          selector?: string;
          error?: string;
        }>({ type: 'PANEL_PICK_SELECTOR', model: step.model, slot: 'inputBox' });
        if (res.ok && res.selector) {
          pickBtn.textContent = 'Saved — Retrying…';
          void sendPanelMessage({ type: 'PANEL_RETRY_STEP', stepId: step.id });
        } else {
          pickBtn.textContent = 'Pick Input';
        }
      });

      actions.append(autoBtn, pickBtn);
    }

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

  // Media result cards (metadata persisted; optional in-memory preview thumbnail)
  if (step.media && step.media.length > 0) {
    const mediaWrap = document.createElement('div');
    mediaWrap.className = 'media-cards';

    for (const item of step.media) {
      const mc = document.createElement('div');
      mc.className = 'media-card';

      const previewSrc =
        item.kind === 'image'
          ? item.previewDataUrl ||
            (item.url && /^https?:\/\//i.test(item.url) ? item.url : undefined)
          : undefined;

      if (previewSrc) {
        const img = document.createElement('img');
        img.className = 'media-preview-img';
        img.src = previewSrc;
        img.alt = item.label;
        img.title = 'Click to open in tab';
        img.addEventListener('error', () => {
          img.remove();
        });
        img.addEventListener('click', () => {
          void sendPanelMessage({ type: 'PANEL_OPEN_MODEL_TAB', model: step.model });
        });
        mc.appendChild(img);
      }

      const row = document.createElement('div');
      row.className = 'media-card-row';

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

      row.append(info, openTabBtn);
      mc.appendChild(row);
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

function insertIntoComposer(text: string): void {
  const cur = flowInputEl.value;
  if (!cur.trim()) {
    flowInputEl.value = text;
  } else {
    const needsSpace = !cur.endsWith(' ') && !cur.endsWith('\n');
    flowInputEl.value = `${cur}${needsSpace ? ' ' : ''}${text}`;
  }
  flowInputEl.focus();
}

function renderAliasChips(aliases: RoleAlias[]): void {
  aliasBarEl.textContent = '';
  guideAliasesEl.textContent = '';

  for (const item of aliases) {
    // Composer quick-insert pill
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'alias-chip';
    chip.title = `@${item.alias} → ${MODEL_LABELS[item.model]}${item.job ? ` (${item.job})` : ''}`;

    const dot = document.createElement('span');
    dot.className = `model-dot dot-${item.model}`;

    const label = document.createElement('span');
    label.textContent = `@${item.alias}`;

    chip.append(dot, label);
    chip.addEventListener('click', () => {
      insertIntoComposer(`@${item.alias} `);
    });
    aliasBarEl.appendChild(chip);

    // Guide drawer row
    const row = document.createElement('div');
    row.className = 'guide-alias-row';

    const left = document.createElement('div');
    left.className = 'guide-alias-info';

    const gDot = document.createElement('span');
    gDot.className = `model-dot dot-${item.model}`;

    const tag = document.createElement('code');
    tag.textContent = `@${item.alias}`;

    const meta = document.createElement('span');
    meta.className = 'guide-alias-meta';
    meta.textContent = `${MODEL_LABELS[item.model]}${item.job ? ` · ${item.job}` : ''}`;

    left.append(gDot, tag, meta);

    const insBtn = document.createElement('button');
    insBtn.type = 'button';
    insBtn.className = 'btn btn-ghost btn-sm';
    insBtn.textContent = 'Insert';
    insBtn.addEventListener('click', () => {
      insertIntoComposer(`@${item.alias} `);
      guideDrawer.classList.add('hidden');
      btnGuide.classList.remove('active');
    });

    row.append(left, insBtn);
    guideAliasesEl.appendChild(row);
  }
}

function render(snapshot: HubSnapshot): void {
  currentSnapshot = snapshot;

  const isAuto = snapshot.settings.sendMode === 'auto';
  modeBadgeEl.textContent = isAuto ? 'Auto' : 'Fill-only';
  modeBadgeEl.classList.toggle('auto-active', isAuto);
  defaultModelSelect.value = snapshot.settings.defaultModel;

  const viewMode = snapshot.settings.viewMode ?? 'final_only';
  btnViewFinal.classList.toggle('active', viewMode === 'final_only');
  btnViewAll.classList.toggle('active', viewMode === 'all');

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
  renderAliasChips(snapshot.settings.aliases);

  chatStreamEl.textContent = '';
  const steps = snapshot.state.steps;
  if (steps.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = `
      <div class="empty-title">Orchestrate Claude, ChatGPT, Gemini &amp; Grok</div>
      <div class="empty-sub">Pick <strong>Council</strong> (parallel + synthesis), <strong>Team</strong> (AI work split + discussion), or <strong>Build</strong> below and type in plain English — no syntax required.</div>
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

// 1-click Orchestration Modes (Chat | Council | Team | Build)
const MODE_STORAGE_KEY = 'bridge_composer_mode';
let activeMode: ComposerMode = (() => {
  try {
    const saved = localStorage.getItem(MODE_STORAGE_KEY) as ComposerMode | null;
    if (saved && saved in COMPOSER_MODE_PLACEHOLDERS) return saved;
  } catch {
    // Ignore storage access errors
  }
  return 'council';
})();

const modeTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.mode-tab'));

function setActiveMode(mode: ComposerMode): void {
  activeMode = mode;
  for (const tab of modeTabs) {
    tab.classList.toggle('active', tab.dataset.mode === mode);
  }
  flowInputEl.placeholder = COMPOSER_MODE_PLACEHOLDERS[mode];
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage access errors
  }
}

setActiveMode(activeMode);

for (const tab of modeTabs) {
  tab.addEventListener('click', () => {
    const m = tab.dataset.mode as ComposerMode | undefined;
    if (m && m in COMPOSER_MODE_PLACEHOLDERS) {
      setActiveMode(m);
      flowInputEl.focus();
    }
  });
}

function hasExplicitFlowSyntax(text: string): boolean {
  return /(?:^|\s)@[a-zA-Z][\w-]*/m.test(text) || /\s->\s*[a-zA-Z_][\w-]*/.test(text);
}

btnRun.addEventListener('click', async () => {
  const rawInput = flowInputEl.value.trim();
  if (!rawInput) return;
  showValidationErrors([]);

  const contextText = inputTextEl.value.trim() ? inputTextEl.value : undefined;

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
    await workflow.startChange(request, currentSnapshot, contextText);
    return;
  }

  const preset = expandPresetCommand(rawInput);
  let flowText: string;

  if (preset) {
    flowText = preset.flowText;
  } else if (hasExplicitFlowSyntax(rawInput)) {
    // Power user typed explicit @model / -> name flow syntax
    flowText = rawInput;
  } else if (activeMode === 'team') {
    if (!currentSnapshot) return;
    flowInputEl.value = '';
    await workflow.startTeam(rawInput, currentSnapshot, contextText);
    return;
  } else if (activeMode === 'build') {
    if (!currentSnapshot) return;
    flowInputEl.value = '';
    await workflow.startBuild(rawInput, currentSnapshot);
    return;
  } else if (activeMode === 'council') {
    const participants = getActiveTeamModels(
      currentSnapshot?.settings.grokFallbackToChatGPT ?? true
    );
    flowText = expandCouncilMode(rawInput, participants, Boolean(contextText));
  } else {
    flowText = rawInput;
  }

  const res = await sendPanelMessage<
    | { ok: true; snapshot: HubSnapshot }
    | { ok: false; errors?: ValidationError[]; error?: string }
  >({
    type: 'PANEL_RUN_FLOW',
    flowText,
    inputText: contextText,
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
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    btnRun.click();
  }
});

btnStopAll.addEventListener('click', () => {
  void sendPanelMessage({ type: 'PANEL_STOP_ALL' });
});

// Guide drawer
btnGuide.addEventListener('click', () => {
  settingsDrawer.classList.add('hidden');
  btnSettings.classList.remove('active');
  handoffDrawer.classList.add('hidden');
  btnHandoff.classList.remove('active');
  guideDrawer.classList.toggle('hidden');
  btnGuide.classList.toggle('active', !guideDrawer.classList.contains('hidden'));
});

for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>('.guide-insert-btn'))) {
  btn.addEventListener('click', () => {
    const snippet = btn.dataset.insert ?? '';
    flowInputEl.value = snippet;
    guideDrawer.classList.add('hidden');
    btnGuide.classList.remove('active');
    flowInputEl.focus();
  });
}

// Handoff drawer
btnHandoff.addEventListener('click', () => {
  guideDrawer.classList.add('hidden');
  btnGuide.classList.remove('active');
  settingsDrawer.classList.add('hidden');
  btnSettings.classList.remove('active');
  handoffDrawer.classList.toggle('hidden');
  const isOpen = !handoffDrawer.classList.contains('hidden');
  btnHandoff.classList.toggle('active', isOpen);
  if (isOpen && currentSnapshot) {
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
  btnHandoff.classList.remove('active');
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
  btnHandoff.classList.remove('active');
  flowInputEl.focus();
});

// Settings drawer
function createAliasRowElement(item: RoleAlias): HTMLDivElement {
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
  jobInput.placeholder = 'role / job description';
  jobInput.dataset.field = 'job';

  const removeBtn = document.createElement('button');
  removeBtn.type = 'button';
  removeBtn.className = 'icon-btn icon-btn-xs alias-remove-btn';
  removeBtn.title = 'Remove alias';
  removeBtn.setAttribute('aria-label', 'Remove alias');
  removeBtn.innerHTML =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';
  removeBtn.addEventListener('click', () => {
    row.remove();
  });

  row.append(aliasInput, modelSelect, jobInput, removeBtn);
  return row;
}

function renderAliasesEditor(aliases: RoleAlias[]): void {
  aliasesEditorEl.textContent = '';
  for (const item of aliases) {
    aliasesEditorEl.appendChild(createAliasRowElement(item));
  }
}

btnAddAlias.addEventListener('click', () => {
  const row = createAliasRowElement({ alias: '', model: 'claude', job: '' });
  aliasesEditorEl.appendChild(row);
  row.querySelector<HTMLInputElement>('[data-field="alias"]')?.focus();
});

btnResetAliases.addEventListener('click', () => {
  renderAliasesEditor(DEFAULT_ROLE_ALIASES);
});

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

let cachedAllSelectorOverrides: AllSelectorOverrides = {};

function showSelectorStatus(msg: string): void {
  if (!msg) {
    selStatusEl.classList.add('hidden');
    selStatusEl.textContent = '';
    return;
  }
  selStatusEl.textContent = msg;
  selStatusEl.classList.remove('hidden');
}

function renderSelectorsEditor(
  model: ModelId,
  overrides: SiteSelectorOverrides,
  notes?: Partial<Record<SelectorSlot, string>>
): void {
  selectorsEditorEl.textContent = '';
  for (const slot of SELECTOR_SLOTS) {
    const row = document.createElement('div');
    row.className = 'selector-row';

    const label = document.createElement('span');
    label.className = 'selector-slot-label';
    label.textContent = SELECTOR_SLOT_LABELS[slot];

    const input = document.createElement('input');
    input.type = 'text';
    input.dataset.slot = slot;
    input.value = overrides[slot] ?? '';
    input.placeholder = notes?.[slot] ?? 'Default (built-in)';

    const pickBtn = document.createElement('button');
    pickBtn.type = 'button';
    pickBtn.className = 'btn btn-ghost btn-sm';
    pickBtn.textContent = 'Pick';
    pickBtn.title = `Click to pick ${MODEL_LABELS[model]} ${SELECTOR_SLOT_LABELS[slot]} in the tab`;
    pickBtn.addEventListener('click', async () => {
      pickBtn.textContent = '…';
      showSelectorStatus(`Click the ${MODEL_LABELS[model]} ${SELECTOR_SLOT_LABELS[slot]} in the tab (Esc to cancel)`);
      const res = await sendPanelMessage<{
        ok: boolean;
        selector?: string;
        overrides?: AllSelectorOverrides;
        cancelled?: boolean;
        error?: string;
      }>({ type: 'PANEL_PICK_SELECTOR', model, slot });
      pickBtn.textContent = 'Pick';
      if (res.ok && res.selector) {
        input.value = res.selector;
        if (res.overrides) cachedAllSelectorOverrides = res.overrides;
        showSelectorStatus(`Saved ${SELECTOR_SLOT_LABELS[slot]} override: ${res.selector}`);
      } else if (res.cancelled) {
        showSelectorStatus('Picker cancelled.');
      } else {
        showSelectorStatus(res.error ?? 'Could not start picker.');
      }
    });

    row.append(label, input, pickBtn);
    selectorsEditorEl.appendChild(row);
  }
}

async function loadSelectorsEditor(): Promise<void> {
  const res = await sendPanelMessage<{
    ok: boolean;
    overrides?: AllSelectorOverrides;
  }>({ type: 'PANEL_GET_SELECTOR_OVERRIDES' });
  if (res?.ok && res.overrides) {
    cachedAllSelectorOverrides = res.overrides;
  }
  const model = selModelEl.value as ModelId;
  renderSelectorsEditor(model, cachedAllSelectorOverrides[model] ?? {});
  showSelectorStatus('');
}

selModelEl.addEventListener('change', () => {
  const model = selModelEl.value as ModelId;
  renderSelectorsEditor(model, cachedAllSelectorOverrides[model] ?? {});
  showSelectorStatus('');
});

btnAutoDetectSel.addEventListener('click', async () => {
  const model = selModelEl.value as ModelId;
  showSelectorStatus(`Scanning ${MODEL_LABELS[model]} tab…`);
  const res = await sendPanelMessage<{
    ok: boolean;
    detected?: SiteSelectorOverrides;
    notes?: Partial<Record<SelectorSlot, string>>;
    error?: string;
  }>({ type: 'PANEL_AUTO_DETECT_SELECTORS', model });

  if (!res.ok || !res.detected) {
    showSelectorStatus(res.error ?? 'Auto-Detect failed.');
    return;
  }

  const merged: SiteSelectorOverrides = {
    ...(cachedAllSelectorOverrides[model] ?? {}),
    ...res.detected,
  };
  renderSelectorsEditor(model, merged, res.notes);
  const count = Object.keys(res.detected).length;
  showSelectorStatus(
    `Detected ${count} element${count === 1 ? '' : 's'} (highlighted in tab). Click "Save Selectors" to apply.`
  );
});

btnSaveSel.addEventListener('click', async () => {
  const model = selModelEl.value as ModelId;
  const overrides: SiteSelectorOverrides = {};
  for (const input of Array.from(
    selectorsEditorEl.querySelectorAll<HTMLInputElement>('input[data-slot]')
  )) {
    const slot = input.dataset.slot as SelectorSlot;
    const val = input.value.trim();
    if (val) overrides[slot] = val;
  }
  const res = await sendPanelMessage<{
    ok: boolean;
    overrides?: AllSelectorOverrides;
  }>({ type: 'PANEL_SAVE_SELECTOR_OVERRIDES', model, overrides });
  if (res.ok && res.overrides) {
    cachedAllSelectorOverrides = res.overrides;
    showSelectorStatus(`Saved runtime selector overrides for ${MODEL_LABELS[model]}.`);
  }
});

btnResetSel.addEventListener('click', async () => {
  const model = selModelEl.value as ModelId;
  const res = await sendPanelMessage<{
    ok: boolean;
    overrides?: AllSelectorOverrides;
  }>({ type: 'PANEL_RESET_SELECTOR_OVERRIDES', model });
  if (res.ok && res.overrides) {
    cachedAllSelectorOverrides = res.overrides;
    renderSelectorsEditor(model, {});
    showSelectorStatus(`Reset ${MODEL_LABELS[model]} selectors to built-in defaults.`);
  }
});

function openSettingsDrawer(): void {
  guideDrawer.classList.add('hidden');
  btnGuide.classList.remove('active');
  handoffDrawer.classList.add('hidden');
  btnHandoff.classList.remove('active');
  settingsDrawer.classList.toggle('hidden');
  const isOpen = !settingsDrawer.classList.contains('hidden');
  btnSettings.classList.toggle('active', isOpen);
  if (isOpen && currentSnapshot) {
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
    void loadSelectorsEditor();
  }
}

btnSettings.addEventListener('click', openSettingsDrawer);
modeBadgeEl.addEventListener('click', openSettingsDrawer);

setAutoModeEl.addEventListener('change', () => {
  autoModeWarningEl.classList.toggle('hidden', !setAutoModeEl.checked);
});

btnViewFinal.addEventListener('click', () => {
  if (!currentSnapshot || currentSnapshot.settings.viewMode === 'final_only') return;
  void sendPanelMessage({
    type: 'PANEL_UPDATE_SETTINGS',
    settings: { viewMode: 'final_only' },
  });
});

btnViewAll.addEventListener('click', () => {
  if (!currentSnapshot || currentSnapshot.settings.viewMode === 'all') return;
  void sendPanelMessage({
    type: 'PANEL_UPDATE_SETTINGS',
    settings: { viewMode: 'all' },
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
  btnSettings.classList.remove('active');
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

// {input} popover & file attachment / drag-and-drop
async function attachFile(file: File): Promise<void> {
  const text = await file.text();
  inputTextEl.value = text;
  attachedFileName = file.name;
  renderAttachmentTray();
}

btnToggleInputText.addEventListener('click', () => {
  inputPopoverEl.classList.toggle('hidden');
  if (!inputPopoverEl.classList.contains('hidden')) {
    inputTextEl.focus();
  }
});

btnCloseInputPopover.addEventListener('click', () => {
  inputPopoverEl.classList.add('hidden');
});

inputTextEl.addEventListener('input', () => {
  attachedFileName = null;
  renderAttachmentTray();
});

inputFileEl.addEventListener('change', async () => {
  const file = inputFileEl.files?.[0];
  if (!file) return;
  await attachFile(file);
  inputFileEl.value = '';
});

let dragDepth = 0;

composerCardEl.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth += 1;
  composerCardEl.classList.add('drag-active');
  dropOverlayEl.classList.remove('hidden');
});

composerCardEl.addEventListener('dragover', (e) => {
  e.preventDefault();
});

composerCardEl.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) {
    composerCardEl.classList.remove('drag-active');
    dropOverlayEl.classList.add('hidden');
  }
});

composerCardEl.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  composerCardEl.classList.remove('drag-active');
  dropOverlayEl.classList.add('hidden');
  const file = e.dataTransfer?.files?.[0];
  if (file) {
    await attachFile(file);
  }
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
