import { HubSnapshot, PanelRequest } from '../background/messages.js';
import {
  anonymizeProposals,
  appendReportFooter,
  buildBlindRankingPrompt,
  buildChangeDraftPrompt,
  buildChangeFinalizePrompt,
  buildChangeReviewPrompt,
  buildDraftTaskPrompt,
  buildFinalizeTaskPrompt,
  buildProposalPrompt,
  buildSinglePassReviewPrompt,
  BuildWorkflowState,
  ChangeWorkflowState,
  checkReportFreshness,
  createBuildWorkflow,
  MODEL_IDS,
  MODEL_LABELS,
  ModelId,
  Step,
} from '../core/index.js';
import {
  getProjectFolderStatus,
  loadFallbackAgentFiles,
  pickProjectFolder,
  ProjectFolderStatus,
  readAgentDirectory,
  regrantProjectFolderPermission,
  writeAgentTaskFile,
} from './fs-access.js';

const WORKFLOW_STORAGE_KEY = 'bridge_active_workflow';

type ActiveWorkflow =
  | { kind: 'build'; state: BuildWorkflowState }
  | { kind: 'change'; state: ChangeWorkflowState }
  | null;

export class WorkflowController {
  private active: ActiveWorkflow = null;
  private folderStatus: ProjectFolderStatus = {
    supported: true,
    selected: false,
    name: null,
    hasPermission: false,
  };
  private approvalDraft = '';
  private advancing = false;

  constructor(
    private readonly folderBarEl: HTMLElement,
    private readonly workflowPanelEl: HTMLElement,
    private readonly sendMessage: <T = unknown>(msg: PanelRequest) => Promise<T>,
    private readonly showError: (msg: string) => void
  ) {}

  public async init(): Promise<void> {
    this.folderStatus = await getProjectFolderStatus();
    try {
      const stored = await chrome.storage.local.get(WORKFLOW_STORAGE_KEY);
      if (stored[WORKFLOW_STORAGE_KEY]) {
        this.active = stored[WORKFLOW_STORAGE_KEY] as ActiveWorkflow;
      }
    } catch {
      this.active = null;
    }
    this.renderFolderBar();
    this.renderWorkflowPanel();
  }

  private async persist(): Promise<void> {
    await chrome.storage.local.set({ [WORKFLOW_STORAGE_KEY]: this.active });
  }

  public async reset(): Promise<void> {
    this.active = null;
    this.approvalDraft = '';
    await this.persist();
    this.renderWorkflowPanel();
  }

  public async startBuild(request: string, snapshot: HubSnapshot): Promise<void> {
    const connected = MODEL_IDS.filter((m) => snapshot.tabs[m].connected);
    const state = createBuildWorkflow(request, connected);
    this.active = { kind: 'build', state };
    this.approvalDraft = '';
    await this.persist();

    if (state.stage === 'proposing') {
      await this.dispatchBuildProposals(state);
    } else {
      this.renderWorkflowPanel();
    }
  }

  public async startChange(request: string, snapshot: HubSnapshot): Promise<void> {
    this.folderStatus = await getProjectFolderStatus();
    if (!this.folderStatus.selected || !this.folderStatus.hasPermission) {
      this.showError(
        this.folderStatus.supported
          ? 'Select a project folder (or re-grant folder access) before running /change so we can read .agent/task-NNN.md and .agent/report.md.'
          : 'Click "Load .agent Folder" first so /change can read your existing .agent/task-NNN.md and .agent/report.md.'
      );
      this.renderFolderBar();
      return;
    }

    let dir;
    try {
      dir = await readAgentDirectory();
    } catch (err) {
      this.showError(err instanceof Error ? err.message : String(err));
      return;
    }

    const freshness = checkReportFreshness(dir.latestTask, dir.report);
    const connected = MODEL_IDS.filter((m) => snapshot.tabs[m].connected);
    const drafter: ModelId = connected.includes('claude')
      ? 'claude'
      : connected[0] ?? 'claude';
    const reviewer: ModelId =
      connected.find((m) => m !== drafter) ??
      (drafter === 'chatgpt' ? 'gemini' : 'chatgpt');

    const state: ChangeWorkflowState = {
      id: `change-${Date.now()}`,
      request: request.trim(),
      stage: freshness.ok ? 'drafting' : 'report_warning',
      drafter,
      reviewer,
      latestTask: dir.latestTask,
      report: dir.report,
      nextTaskFilename: dir.nextTaskFilename,
      reportWarning: freshness.warning,
    };

    this.active = { kind: 'change', state };
    this.approvalDraft = '';
    await this.persist();

    if (state.stage === 'drafting') {
      await this.dispatchChangeDrafting(state);
    } else {
      this.renderWorkflowPanel();
    }
  }

  /**
   * Called whenever a new HubSnapshot arrives from the background service worker.
   * Automatically advances completed /build or /change stages.
   */
  public async onSnapshot(snapshot: HubSnapshot): Promise<void> {
    if (!this.active || this.advancing) {
      this.renderWorkflowPanel();
      return;
    }

    this.advancing = true;
    try {
      const stepsById = new Map<string, Step>(
        snapshot.state.steps.map((s) => [s.id, s])
      );

      if (this.active.kind === 'build') {
        await this.advanceBuild(this.active.state, stepsById);
      } else {
        await this.advanceChange(this.active.state, stepsById);
      }
    } finally {
      this.advancing = false;
      this.renderWorkflowPanel();
    }
  }

  private async dispatchBuildProposals(state: BuildWorkflowState): Promise<void> {
    state.stage = 'proposing';
    const prompt = buildProposalPrompt(state.request);
    const res = await this.sendMessage<{ ok: boolean; stepIds?: string[] }>({
      type: 'PANEL_RUN_DIRECT_STEPS',
      steps: state.participants.map((model) => ({ model, prompt })),
    });
    if (res.ok && res.stepIds) {
      state.participants.forEach((m, idx) => {
        state.proposalStepIds[m] = res.stepIds![idx];
      });
    }
    await this.persist();
    this.renderWorkflowPanel();
  }

  private async dispatchChangeDrafting(state: ChangeWorkflowState): Promise<void> {
    state.stage = 'drafting';
    const draftPrompt = buildChangeDraftPrompt(
      state.request,
      state.latestTask,
      state.report
    );
    const reviewPrompt = buildChangeReviewPrompt(
      state.request,
      state.latestTask,
      state.report
    );
    const res = await this.sendMessage<{ ok: boolean; stepIds?: string[] }>({
      type: 'PANEL_RUN_DIRECT_STEPS',
      steps: [
        { model: state.drafter, prompt: draftPrompt },
        { model: state.reviewer, prompt: reviewPrompt },
      ],
    });
    if (res.ok && res.stepIds) {
      state.draftStepId = res.stepIds[0];
      state.reviewStepId = res.stepIds[1];
    }
    await this.persist();
    this.renderWorkflowPanel();
  }

  private async advanceBuild(
    state: BuildWorkflowState,
    stepsById: Map<string, Step>
  ): Promise<void> {
    if (state.stage === 'proposing') {
      const ids = state.participants.map((m) => state.proposalStepIds[m]);
      if (ids.some((id) => !id)) return;
      const finished = ids.every((id) => {
        const st = stepsById.get(id!)?.status;
        return st === 'done' || st === 'skipped';
      });
      if (!finished) return;

      for (const m of state.participants) {
        const s = stepsById.get(state.proposalStepIds[m]!);
        if (s?.status === 'done') {
          state.proposals[m] = s.editedReply ?? s.reply ?? '';
        }
      }

      const activeParticipants = state.participants.filter((m) =>
        Boolean(state.proposals[m]?.trim())
      );
      state.anonymized = anonymizeProposals(activeParticipants, state.proposals);
      if (state.anonymized.length <= 1) {
        state.stage = 'tiebreak';
        await this.persist();
        return;
      }

      state.stage = 'ranking';
      const rankSteps = activeParticipants.map((model) => ({
        model,
        prompt: buildBlindRankingPrompt(state.request, model, state.anonymized),
      }));
      const res = await this.sendMessage<{ ok: boolean; stepIds?: string[] }>({
        type: 'PANEL_RUN_DIRECT_STEPS',
        steps: rankSteps,
      });
      if (res.ok && res.stepIds) {
        activeParticipants.forEach((m, idx) => {
          state.rankingStepIds[m] = res.stepIds![idx];
        });
      }
      await this.persist();
      return;
    }

    if (state.stage === 'ranking') {
      const rankers = state.participants.filter((m) => Boolean(state.rankingStepIds[m]));
      if (rankers.length === 0) return;
      const finished = rankers.every((m) => {
        const st = stepsById.get(state.rankingStepIds[m]!)?.status;
        return st === 'done' || st === 'skipped';
      });
      if (!finished) return;

      for (const m of rankers) {
        const s = stepsById.get(state.rankingStepIds[m]!);
        if (s?.status === 'done') {
          state.rankings[m] = s.editedReply ?? s.reply ?? '';
        }
      }
      state.stage = 'tiebreak';
      await this.persist();
      return;
    }

    if (state.stage === 'drafting' && state.draftStepId) {
      const s = stepsById.get(state.draftStepId);
      if (!s || s.status !== 'done') return;
      state.draftText = s.editedReply ?? s.reply ?? '';

      const reviewers = state.participants.filter((m) => m !== state.drafter);
      if (reviewers.length === 0) {
        state.finalText = state.draftText;
        this.approvalDraft = state.finalText;
        state.stage = 'approval';
        await this.persist();
        return;
      }

      state.stage = 'reviewing';
      const reviewPrompt = buildSinglePassReviewPrompt(state.draftText);
      const res = await this.sendMessage<{ ok: boolean; stepIds?: string[] }>({
        type: 'PANEL_RUN_DIRECT_STEPS',
        steps: reviewers.map((model) => ({ model, prompt: reviewPrompt })),
      });
      if (res.ok && res.stepIds) {
        reviewers.forEach((m, idx) => {
          state.reviewStepIds[m] = res.stepIds![idx];
        });
      }
      await this.persist();
      return;
    }

    if (state.stage === 'reviewing') {
      const reviewers = state.participants.filter((m) => Boolean(state.reviewStepIds[m]));
      if (reviewers.length === 0) return;
      const finished = reviewers.every((m) => {
        const st = stepsById.get(state.reviewStepIds[m]!)?.status;
        return st === 'done' || st === 'skipped';
      });
      if (!finished) return;

      for (const m of reviewers) {
        const s = stepsById.get(state.reviewStepIds[m]!);
        if (s?.status === 'done') {
          state.reviews[m] = s.editedReply ?? s.reply ?? '';
        }
      }

      state.stage = 'finalizing';
      const finalPrompt = buildFinalizeTaskPrompt(
        state.draftText ?? '',
        state.reviews
      );
      const res = await this.sendMessage<{ ok: boolean; stepIds?: string[] }>({
        type: 'PANEL_RUN_DIRECT_STEPS',
        steps: [{ model: state.drafter, prompt: finalPrompt }],
      });
      if (res.ok && res.stepIds) {
        state.finalStepId = res.stepIds[0];
      }
      await this.persist();
      return;
    }

    if (state.stage === 'finalizing' && state.finalStepId) {
      const s = stepsById.get(state.finalStepId);
      if (!s || s.status !== 'done') return;
      state.finalText = s.editedReply ?? s.reply ?? '';
      this.approvalDraft = state.finalText;
      state.stage = 'approval';
      await this.persist();
    }
  }

  private async advanceChange(
    state: ChangeWorkflowState,
    stepsById: Map<string, Step>
  ): Promise<void> {
    if (state.stage === 'drafting' && state.draftStepId && state.reviewStepId) {
      const draftStep = stepsById.get(state.draftStepId);
      const revStep = stepsById.get(state.reviewStepId);
      if (draftStep?.status !== 'done' || revStep?.status !== 'done') return;

      state.draftText = draftStep.editedReply ?? draftStep.reply ?? '';
      state.reviewText = revStep.editedReply ?? revStep.reply ?? '';
      state.stage = 'finalizing';

      const finalPrompt = buildChangeFinalizePrompt(
        state.draftText,
        state.reviewer,
        state.reviewText
      );
      const res = await this.sendMessage<{ ok: boolean; stepIds?: string[] }>({
        type: 'PANEL_RUN_DIRECT_STEPS',
        steps: [{ model: state.drafter, prompt: finalPrompt }],
      });
      if (res.ok && res.stepIds) {
        state.finalStepId = res.stepIds[0];
      }
      await this.persist();
      return;
    }

    if (state.stage === 'finalizing' && state.finalStepId) {
      const s = stepsById.get(state.finalStepId);
      if (!s || s.status !== 'done') return;
      state.finalText = s.editedReply ?? s.reply ?? '';
      this.approvalDraft = state.finalText;
      state.stage = 'approval';
      await this.persist();
    }
  }

  public renderFolderBar(): void {
    this.folderBarEl.textContent = '';

    const info = document.createElement('div');
    info.className = 'folder-info';

    const iconWrap = document.createElement('span');
    iconWrap.style.display = 'inline-flex';
    iconWrap.innerHTML =
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';

    const label = document.createElement('span');
    label.className = 'folder-label';
    if (!this.folderStatus.supported) {
      label.textContent = this.folderStatus.selected
        ? `${this.folderStatus.name} (.agent loaded)`
        : 'Task export: Download mode';
    } else if (!this.folderStatus.selected) {
      label.textContent = 'No project folder selected';
    } else if (this.folderStatus.hasPermission) {
      label.textContent = this.folderStatus.name ?? 'Project folder';
    } else {
      label.textContent = `${this.folderStatus.name} · permission needed`;
    }

    info.append(iconWrap, label);

    const actions = document.createElement('div');
    actions.className = 'folder-actions';

    if (!this.folderStatus.supported) {
      const uploadLabel = document.createElement('label');
      uploadLabel.className = 'btn btn-ghost btn-sm file-label';
      uploadLabel.title = 'Load an existing .agent folder for /change';
      uploadLabel.innerHTML =
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg><span>Load .agent</span>';
      const input = document.createElement('input');
      input.type = 'file';
      input.hidden = true;
      input.multiple = true;
      input.setAttribute('webkitdirectory', '');
      input.addEventListener('change', async () => {
        if (!input.files || input.files.length === 0) return;
        this.folderStatus = await loadFallbackAgentFiles(input.files);
        this.renderFolderBar();
      });
      uploadLabel.appendChild(input);
      actions.appendChild(uploadLabel);
      this.folderBarEl.append(info, actions);
      return;
    }

    if (this.folderStatus.selected && !this.folderStatus.hasPermission) {
      const regrantBtn = document.createElement('button');
      regrantBtn.type = 'button';
      regrantBtn.className = 'btn btn-primary btn-sm';
      regrantBtn.textContent = 'Re-grant';
      regrantBtn.addEventListener('click', async () => {
        try {
          this.folderStatus = await regrantProjectFolderPermission();
          this.renderFolderBar();
        } catch (err) {
          this.showError(err instanceof Error ? err.message : String(err));
        }
      });
      actions.appendChild(regrantBtn);
    }

    const pickBtn = document.createElement('button');
    pickBtn.type = 'button';
    pickBtn.className = 'btn btn-ghost btn-sm';
    pickBtn.textContent = this.folderStatus.selected ? 'Change' : 'Select folder';
    pickBtn.addEventListener('click', async () => {
      try {
        this.folderStatus = await pickProjectFolder();
        this.renderFolderBar();
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        this.showError(err instanceof Error ? err.message : String(err));
      }
    });
    actions.appendChild(pickBtn);

    this.folderBarEl.append(info, actions);
  }

  public renderWorkflowPanel(): void {
    if (!this.active) {
      this.workflowPanelEl.classList.add('hidden');
      this.workflowPanelEl.textContent = '';
      return;
    }

    this.workflowPanelEl.classList.remove('hidden');
    this.workflowPanelEl.textContent = '';

    const header = document.createElement('div');
    header.className = 'wf-header';
    const title = document.createElement('strong');
    title.textContent =
      this.active.kind === 'build'
        ? `/build — Stage: ${this.active.state.stage}`
        : `/change — Stage: ${this.active.state.stage}`;

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'btn btn-ghost btn-sm';
    cancelBtn.textContent = 'Dismiss';
    cancelBtn.addEventListener('click', () => {
      void this.reset();
    });
    header.append(title, cancelBtn);
    this.workflowPanelEl.appendChild(header);

    if (this.active.kind === 'build') {
      this.renderBuildBody(this.active.state);
    } else {
      this.renderChangeBody(this.active.state);
    }
  }

  private renderBuildBody(state: BuildWorkflowState): void {
    if (state.stage === 'availability_check') {
      const p = document.createElement('p');
      p.className = 'wf-note';
      p.textContent = `Unavailable models (no open tab): ${state.unavailableModels
        .map((m) => MODEL_LABELS[m])
        .join(', ')}. Wait to open their tabs, or continue with: ${state.participants
        .map((m) => MODEL_LABELS[m])
        .join(', ')}.`;
      this.workflowPanelEl.appendChild(p);

      const row = document.createElement('div');
      row.className = 'pause-actions';

      const drafterSel = document.createElement('select');
      for (const m of state.participants) {
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = `Drafter: ${MODEL_LABELS[m]}`;
        if (m === state.drafter) opt.selected = true;
        drafterSel.appendChild(opt);
      }
      drafterSel.addEventListener('change', () => {
        state.drafter = drafterSel.value as ModelId;
      });

      const contBtn = document.createElement('button');
      contBtn.type = 'button';
      contBtn.className = 'btn btn-primary btn-sm';
      contBtn.textContent = `Continue with ${state.participants.length} model(s)`;
      contBtn.addEventListener('click', () => {
        void this.dispatchBuildProposals(state);
      });

      row.append(drafterSel, contBtn);
      this.workflowPanelEl.appendChild(row);
      return;
    }

    if (state.stage === 'tiebreak') {
      const note = document.createElement('p');
      note.className = 'wf-note';
      note.textContent =
        'Peer ranking finished. Remember: a majority is not proof it is correct. Review the proposals & rankings below and pick the winner:';
      this.workflowPanelEl.appendChild(note);

      const drafterSel = document.createElement('select');
      for (const m of state.participants) {
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = `Task Drafter: ${MODEL_LABELS[m]}`;
        if (m === state.drafter) opt.selected = true;
        drafterSel.appendChild(opt);
      }
      drafterSel.addEventListener('change', () => {
        state.drafter = drafterSel.value as ModelId;
      });
      this.workflowPanelEl.appendChild(drafterSel);

      const btns = document.createElement('div');
      btns.className = 'pause-actions';
      for (const prop of state.anonymized) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-primary btn-sm';
        b.textContent = `Pick ${prop.label} (${MODEL_LABELS[prop.model]})`;
        b.addEventListener('click', async () => {
          state.winnerLabel = prop.label;
          state.winnerModel = prop.model;
          state.stage = 'drafting';
          const draftPrompt = buildDraftTaskPrompt(
            state.request,
            prop,
            state.rankings
          );
          const res = await this.sendMessage<{ ok: boolean; stepIds?: string[] }>({
            type: 'PANEL_RUN_DIRECT_STEPS',
            steps: [{ model: state.drafter, prompt: draftPrompt }],
          });
          if (res.ok && res.stepIds) {
            state.draftStepId = res.stepIds[0];
          }
          await this.persist();
          this.renderWorkflowPanel();
        });
        btns.appendChild(b);
      }
      this.workflowPanelEl.appendChild(btns);
      return;
    }

    if (state.stage === 'approval') {
      this.renderApprovalEditor(state.finalText ?? '', async (approvedText) => {
        const withFooter = appendReportFooter(approvedText);
        const written = await writeAgentTaskFile(withFooter);
        state.writtenFilename = `.agent/${written.filename}`;
        state.stage = 'done';
        await this.persist();
        this.renderWorkflowPanel();
      });
      return;
    }

    if (state.stage === 'done') {
      const p = document.createElement('p');
      p.className = 'wf-done';
      p.textContent = `Saved ${state.writtenFilename}. Tell your Antigravity agent to implement it (it will write .agent/report.md when done).`;
      this.workflowPanelEl.appendChild(p);
      return;
    }

    const status = document.createElement('p');
    status.className = 'wf-note';
    status.textContent = `Running "${state.stage}" steps in the chat stream below...`;
    this.workflowPanelEl.appendChild(status);
  }

  private renderChangeBody(state: ChangeWorkflowState): void {
    if (state.stage === 'report_warning') {
      const warn = document.createElement('p');
      warn.className = 'wf-warn';
      warn.textContent = state.reportWarning ?? 'Report check warning.';
      this.workflowPanelEl.appendChild(warn);

      const row = document.createElement('div');
      row.className = 'pause-actions';

      const revSel = document.createElement('select');
      for (const m of MODEL_IDS) {
        if (m === state.drafter) continue;
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = `Reviewer: ${MODEL_LABELS[m]}`;
        if (m === state.reviewer) opt.selected = true;
        revSel.appendChild(opt);
      }
      revSel.addEventListener('change', () => {
        state.reviewer = revSel.value as ModelId;
      });

      const contBtn = document.createElement('button');
      contBtn.type = 'button';
      contBtn.className = 'btn btn-primary btn-sm';
      contBtn.textContent = 'Continue Anyway';
      contBtn.addEventListener('click', () => {
        void this.dispatchChangeDrafting(state);
      });

      row.append(revSel, contBtn);
      this.workflowPanelEl.appendChild(row);
      return;
    }

    if (state.stage === 'approval') {
      this.renderApprovalEditor(state.finalText ?? '', async (approvedText) => {
        const withFooter = appendReportFooter(approvedText);
        const written = await writeAgentTaskFile(withFooter);
        state.writtenFilename = `.agent/${written.filename}`;
        state.stage = 'done';
        await this.persist();
        this.renderWorkflowPanel();
      });
      return;
    }

    if (state.stage === 'done') {
      const p = document.createElement('p');
      p.className = 'wf-done';
      p.textContent = `Saved delta task ${state.writtenFilename} (previous task files preserved).`;
      this.workflowPanelEl.appendChild(p);
      return;
    }

    const status = document.createElement('p');
    status.className = 'wf-note';
    status.textContent = `Running /change "${state.stage}" steps below...`;
    this.workflowPanelEl.appendChild(status);
  }

  private renderApprovalEditor(
    initialText: string,
    onApprove: (text: string) => Promise<void>
  ): void {
    const note = document.createElement('p');
    note.className = 'wf-note';
    note.textContent =
      'Edit or approve the finalized task below. The .agent/report.md instruction footer is appended automatically on save.';

    const ta = document.createElement('textarea');
    ta.className = 'wf-approval-textarea';
    ta.rows = 8;
    ta.value = this.approvalDraft || initialText;
    ta.addEventListener('input', () => {
      this.approvalDraft = ta.value;
    });

    const btnRow = document.createElement('div');
    btnRow.className = 'pause-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-secondary btn-sm';
    copyBtn.textContent = 'Copy Task';
    copyBtn.addEventListener('click', async () => {
      const content = ta.value.trim();
      if (!content) return;
      await navigator.clipboard.writeText(appendReportFooter(content));
      copyBtn.textContent = 'Copied!';
      setTimeout(() => {
        copyBtn.textContent = 'Copy Task';
      }, 1200);
    });

    const approveBtn = document.createElement('button');
    approveBtn.type = 'button';
    approveBtn.className = 'btn btn-primary btn-sm';
    approveBtn.textContent = this.folderStatus.supported
      ? 'Approve & Write .agent/task-NNN.md'
      : 'Approve & Download task-NNN.md';
    approveBtn.addEventListener('click', async () => {
      const content = ta.value.trim();
      if (!content) return;
      try {
        await onApprove(content);
      } catch (err) {
        this.showError(err instanceof Error ? err.message : String(err));
        this.folderStatus = await getProjectFolderStatus();
        this.renderFolderBar();
      }
    });

    btnRow.append(copyBtn, approveBtn);
    this.workflowPanelEl.append(note, ta, btnRow);
  }
}
