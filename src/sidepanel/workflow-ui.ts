import { HubSnapshot, PanelRequest } from '../background/messages.js';
import {
  anonymizeProposals,
  buildBlindRankingPrompt,
  buildChangeDraftPrompt,
  buildChangeFinalizePrompt,
  buildChangeReviewPrompt,
  buildDraftTaskPrompt,
  buildFinalizeTaskPrompt,
  buildProposalPrompt,
  buildSinglePassReviewPrompt,
  buildTeamDiscussionPrompt,
  buildTeamExecutionPrompt,
  buildTeamPlanPrompt,
  buildTeamSynthesisPrompt,
  BuildWorkflowState,
  ChangeWorkflowState,
  createBuildWorkflow,
  createTeamWorkflow,
  getActiveTeamModels,
  MODEL_IDS,
  MODEL_LABELS,
  ModelId,
  parseTeamPlan,
  Step,
  TeamWorkflowState,
} from '../core/index.js';

const WORKFLOW_STORAGE_KEY = 'bridge_active_workflow';
const LAST_PROMPT_STORAGE_KEY = 'bridge_last_antigravity_prompt';

type ActiveWorkflow =
  | { kind: 'build'; state: BuildWorkflowState }
  | { kind: 'change'; state: ChangeWorkflowState }
  | { kind: 'team'; state: TeamWorkflowState }
  | null;

export class WorkflowController {
  private active: ActiveWorkflow = null;
  private lastPrompt: { text: string; updatedAt: number } | null = null;
  private approvalDraft = '';
  private advancing = false;

  constructor(
    private readonly folderBarEl: HTMLElement,
    private readonly workflowPanelEl: HTMLElement,
    private readonly sendMessage: <T = unknown>(msg: PanelRequest) => Promise<T>,
    private readonly showError: (msg: string) => void
  ) {}

  public async init(): Promise<void> {
    this.folderBarEl.classList.add('hidden');
    try {
      const stored = await chrome.storage.local.get([
        WORKFLOW_STORAGE_KEY,
        LAST_PROMPT_STORAGE_KEY,
      ]);
      if (stored[WORKFLOW_STORAGE_KEY]) {
        this.active = stored[WORKFLOW_STORAGE_KEY] as ActiveWorkflow;
      }
      if (stored[LAST_PROMPT_STORAGE_KEY]) {
        this.lastPrompt = stored[LAST_PROMPT_STORAGE_KEY] as {
          text: string;
          updatedAt: number;
        };
      }
    } catch {
      this.active = null;
    }
    this.renderWorkflowPanel();
  }

  private async persist(): Promise<void> {
    await chrome.storage.local.set({
      [WORKFLOW_STORAGE_KEY]: this.active,
      [LAST_PROMPT_STORAGE_KEY]: this.lastPrompt,
    });
  }

  public async reset(): Promise<void> {
    this.active = null;
    this.approvalDraft = '';
    await this.persist();
    this.renderWorkflowPanel();
  }

  public async startTeam(
    goal: string,
    snapshot: HubSnapshot,
    contextText?: string
  ): Promise<void> {
    const participants = getActiveTeamModels(
      snapshot.settings.grokFallbackToChatGPT ?? true
    );
    const state = createTeamWorkflow(goal, participants, contextText);
    this.active = { kind: 'team', state };
    await this.persist();

    const planPrompt = buildTeamPlanPrompt(
      state.goal,
      state.participants,
      state.contextText
    );
    const res = await this.sendMessage<{ ok: boolean; stepIds?: string[] }>({
      type: 'PANEL_RUN_DIRECT_STEPS',
      steps: [{ model: state.lead, prompt: planPrompt }],
    });
    if (res.ok && res.stepIds) {
      state.planStepId = res.stepIds[0];
    }
    await this.persist();
    this.renderWorkflowPanel();
  }

  public async startBuild(request: string, snapshot: HubSnapshot): Promise<void> {
    const connected = MODEL_IDS.filter((m) => snapshot.tabs[m].connected);
    const state = createBuildWorkflow(request, connected);
    // Claude always generates the final Antigravity prompt by default
    state.drafter = 'claude';
    this.active = { kind: 'build', state };
    this.approvalDraft = '';
    await this.persist();

    if (state.stage === 'proposing') {
      await this.dispatchBuildProposals(state);
    } else {
      this.renderWorkflowPanel();
    }
  }

  public async startChange(
    request: string,
    snapshot: HubSnapshot,
    contextText?: string
  ): Promise<void> {
    const connected = MODEL_IDS.filter((m) => snapshot.tabs[m].connected);
    const drafter: ModelId = 'claude';
    const reviewer: ModelId =
      connected.find((m) => m !== drafter) ?? 'chatgpt';

    const latestTask = this.lastPrompt
      ? {
          filename: 'previous-antigravity-prompt.md',
          content: this.lastPrompt.text,
          lastModified: this.lastPrompt.updatedAt,
        }
      : null;

    const report = contextText?.trim()
      ? {
          filename: 'attached-context.md',
          content: contextText.trim(),
          lastModified: Date.now(),
        }
      : null;

    const state: ChangeWorkflowState = {
      id: `change-${Date.now()}`,
      request: request.trim(),
      stage: 'drafting',
      drafter,
      reviewer,
      latestTask,
      report,
      nextTaskFilename: 'antigravity-change-prompt.md',
    };

    this.active = { kind: 'change', state };
    this.approvalDraft = '';
    await this.persist();
    await this.dispatchChangeDrafting(state);
  }

  /**
   * Called whenever a new HubSnapshot arrives from the background service worker.
   * Automatically advances completed /build, /change, or Team stages.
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
      } else if (this.active.kind === 'change') {
        await this.advanceChange(this.active.state, stepsById);
      } else {
        await this.advanceTeam(this.active.state, stepsById);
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


  private async advanceTeam(
    state: TeamWorkflowState,
    stepsById: Map<string, Step>
  ): Promise<void> {
    if (state.stage === 'planning' && state.planStepId) {
      const s = stepsById.get(state.planStepId);
      if (!s || (s.status !== 'done' && s.status !== 'skipped')) return;
      const planText = s.status === 'done' ? (s.editedReply ?? s.reply ?? '') : '';
      state.assignments = parseTeamPlan(planText, state.participants, state.goal);
      state.stage = 'plan_approval';
      await this.persist();
      return;
    }

    if (state.stage === 'executing') {
      const ids = state.assignments.map((a) => state.executionStepIds[a.model]);
      if (ids.length === 0 || ids.some((id) => !id)) return;
      const finished = ids.every((id) => {
        const st = stepsById.get(id!)?.status;
        return st === 'done' || st === 'skipped';
      });
      if (!finished) return;

      for (const a of state.assignments) {
        const s = stepsById.get(state.executionStepIds[a.model]!);
        if (s?.status === 'done') {
          state.workOutputs[a.model] = s.editedReply ?? s.reply ?? '';
        }
      }

      const completedModels = state.assignments
        .map((a) => a.model)
        .filter((m) => Boolean(state.workOutputs[m]?.trim()));

      if (completedModels.length <= 1) {
        // Skip discussion if only 1 model produced work — go straight to done
        state.finalText = completedModels[0] ? state.workOutputs[completedModels[0]] : '';
        state.stage = 'done';
        await this.persist();
        return;
      }

      state.stage = 'discussing';
      const discussSteps = completedModels.map((model) => ({
        model,
        prompt: buildTeamDiscussionPrompt(state.goal, model, state.workOutputs),
      }));
      const res = await this.sendMessage<{ ok: boolean; stepIds?: string[] }>({
        type: 'PANEL_RUN_DIRECT_STEPS',
        steps: discussSteps,
      });
      if (res.ok && res.stepIds) {
        completedModels.forEach((m, idx) => {
          state.discussionStepIds[m] = res.stepIds![idx];
        });
      }
      await this.persist();
      return;
    }

    if (state.stage === 'discussing') {
      const models = Object.keys(state.discussionStepIds) as ModelId[];
      if (models.length === 0) return;
      const finished = models.every((m) => {
        const st = stepsById.get(state.discussionStepIds[m]!)?.status;
        return st === 'done' || st === 'skipped';
      });
      if (!finished) return;

      for (const m of models) {
        const s = stepsById.get(state.discussionStepIds[m]!);
        if (s?.status === 'done') {
          state.discussionOutputs[m] = s.editedReply ?? s.reply ?? '';
        }
      }

      state.stage = 'synthesizing';
      const synthPrompt = buildTeamSynthesisPrompt(
        state.goal,
        state.workOutputs,
        state.discussionOutputs
      );
      const res = await this.sendMessage<{ ok: boolean; stepIds?: string[] }>({
        type: 'PANEL_RUN_DIRECT_STEPS',
        steps: [{ model: state.lead, prompt: synthPrompt }],
      });
      if (res.ok && res.stepIds) {
        state.synthesisStepId = res.stepIds[0];
      }
      await this.persist();
      return;
    }

    if (state.stage === 'synthesizing' && state.synthesisStepId) {
      const s = stepsById.get(state.synthesisStepId);
      if (!s || s.status !== 'done') return;
      state.finalText = s.editedReply ?? s.reply ?? '';
      state.stage = 'done';
      await this.persist();
    }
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
    if (this.active.kind === 'build') {
      title.textContent = `/build — ${this.active.state.stage}`;
    } else if (this.active.kind === 'change') {
      title.textContent = `/change — ${this.active.state.stage}`;
    } else {
      const stageLabels: Record<TeamWorkflowState['stage'], string> = {
        planning: 'Planning work split…',
        plan_approval: 'Approve Work Split',
        executing: 'Team working in parallel…',
        discussing: 'Team discussing & critiquing…',
        synthesizing: 'Claude synthesizing final answer…',
        done: 'Complete',
      };
      title.textContent = `Team — ${stageLabels[this.active.state.stage]}`;
    }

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
    } else if (this.active.kind === 'change') {
      this.renderChangeBody(this.active.state);
    } else {
      this.renderTeamBody(this.active.state);
    }
  }

  private renderTeamBody(state: TeamWorkflowState): void {
    if (state.stage === 'plan_approval') {
      const note = document.createElement('p');
      note.className = 'wf-note';
      note.textContent =
        'Claude divided the work below. Edit any task if you want, then click Approve & Run Team.';
      this.workflowPanelEl.appendChild(note);

      const list = document.createElement('div');
      list.className = 'team-plan-list';

      const taskInputs: Array<{ model: ModelId; role: string; input: HTMLInputElement }> = [];
      for (const a of state.assignments) {
        const row = document.createElement('div');
        row.className = 'team-plan-row';

        const meta = document.createElement('div');
        meta.className = 'team-plan-meta';

        const dot = document.createElement('span');
        dot.className = `model-dot dot-${a.model}`;

        const name = document.createElement('strong');
        name.textContent = MODEL_LABELS[a.model];

        const role = document.createElement('span');
        role.className = 'team-plan-role';
        role.textContent = a.role;

        meta.append(dot, name, role);

        const taskInput = document.createElement('input');
        taskInput.type = 'text';
        taskInput.className = 'team-plan-input';
        taskInput.value = a.task;

        taskInputs.push({ model: a.model, role: a.role, input: taskInput });
        row.append(meta, taskInput);
        list.appendChild(row);
      }

      const actions = document.createElement('div');
      actions.className = 'pause-actions';

      const runBtn = document.createElement('button');
      runBtn.type = 'button';
      runBtn.className = 'btn btn-primary btn-sm';
      runBtn.textContent = 'Approve & Run Team';
      runBtn.addEventListener('click', async () => {
        state.assignments = taskInputs
          .map((t) => ({
            model: t.model,
            role: t.role,
            task: t.input.value.trim(),
          }))
          .filter((t) => Boolean(t.task));

        if (state.assignments.length === 0) return;
        state.stage = 'executing';
        const execSteps = state.assignments.map((a) => ({
          model: a.model,
          prompt: buildTeamExecutionPrompt(
            state.goal,
            a,
            state.assignments,
            state.contextText
          ),
        }));
        const res = await this.sendMessage<{ ok: boolean; stepIds?: string[] }>({
          type: 'PANEL_RUN_DIRECT_STEPS',
          steps: execSteps,
        });
        if (res.ok && res.stepIds) {
          state.assignments.forEach((a, idx) => {
            state.executionStepIds[a.model] = res.stepIds![idx];
          });
        }
        await this.persist();
        this.renderWorkflowPanel();
      });

      actions.appendChild(runBtn);
      this.workflowPanelEl.append(list, actions);
      return;
    }

    if (state.stage === 'done') {
      const p = document.createElement('p');
      p.className = 'wf-done';
      p.textContent =
        'Team finished! Final synthesized answer is shown below (switch to All in the top bar to inspect individual work & discussion).';
      this.workflowPanelEl.appendChild(p);
      return;
    }

    const status = document.createElement('p');
    status.className = 'wf-note';
    status.textContent =
      state.stage === 'planning'
        ? 'Claude is dividing the goal across the team…'
        : state.stage === 'executing'
          ? 'Teammates are working on their assigned parts in parallel…'
          : state.stage === 'discussing'
            ? 'Teammates are reviewing and critiquing each other’s work…'
            : 'Claude is combining the work and discussion into your final answer…';
    this.workflowPanelEl.appendChild(status);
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
      this.renderApprovalEditor(
        state.finalText ?? '',
        `antigravity-build-${state.id}.md`,
        async (approvedText) => {
          this.lastPrompt = { text: approvedText, updatedAt: Date.now() };
          state.finalText = approvedText;
          state.stage = 'done';
          await this.persist();
          this.renderWorkflowPanel();
        }
      );
      return;
    }

    if (state.stage === 'done') {
      const p = document.createElement('p');
      p.className = 'wf-done';
      p.textContent =
        'Final Antigravity prompt copied! Paste it into Antigravity to implement. Use /change <request> later for follow-up deltas.';
      this.workflowPanelEl.appendChild(p);

      const copyAgain = document.createElement('button');
      copyAgain.type = 'button';
      copyAgain.className = 'btn btn-secondary btn-sm';
      copyAgain.textContent = 'Copy Prompt Again';
      copyAgain.addEventListener('click', async () => {
        if (!state.finalText) return;
        await navigator.clipboard.writeText(state.finalText);
        copyAgain.textContent = 'Copied!';
        setTimeout(() => {
          copyAgain.textContent = 'Copy Prompt Again';
        }, 1200);
      });
      this.workflowPanelEl.appendChild(copyAgain);
      return;
    }

    const status = document.createElement('p');
    status.className = 'wf-note';
    status.textContent = `Running "${state.stage}" steps in the chat stream below...`;
    this.workflowPanelEl.appendChild(status);
  }

  private renderChangeBody(state: ChangeWorkflowState): void {
    if (state.stage === 'approval') {
      this.renderApprovalEditor(
        state.finalText ?? '',
        `antigravity-change-${state.id}.md`,
        async (approvedText) => {
          this.lastPrompt = { text: approvedText, updatedAt: Date.now() };
          state.finalText = approvedText;
          state.stage = 'done';
          await this.persist();
          this.renderWorkflowPanel();
        }
      );
      return;
    }

    if (state.stage === 'done') {
      const p = document.createElement('p');
      p.className = 'wf-done';
      p.textContent =
        'Final Antigravity delta prompt copied! Paste it directly into Antigravity.';
      this.workflowPanelEl.appendChild(p);

      const copyAgain = document.createElement('button');
      copyAgain.type = 'button';
      copyAgain.className = 'btn btn-secondary btn-sm';
      copyAgain.textContent = 'Copy Prompt Again';
      copyAgain.addEventListener('click', async () => {
        if (!state.finalText) return;
        await navigator.clipboard.writeText(state.finalText);
        copyAgain.textContent = 'Copied!';
        setTimeout(() => {
          copyAgain.textContent = 'Copy Prompt Again';
        }, 1200);
      });
      this.workflowPanelEl.appendChild(copyAgain);
      return;
    }

    const status = document.createElement('p');
    status.className = 'wf-note';
    status.textContent = `Running /change "${state.stage}" steps below (Claude + ${MODEL_LABELS[state.reviewer]})...`;
    this.workflowPanelEl.appendChild(status);
  }

  private renderApprovalEditor(
    initialText: string,
    downloadFilename: string,
    onApprove: (text: string) => Promise<void>
  ): void {
    const note = document.createElement('p');
    note.className = 'wf-note';
    note.textContent =
      'Claude generated the final Antigravity prompt below. Edit if needed, then copy and paste it into Antigravity.';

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
    copyBtn.className = 'btn btn-primary btn-sm';
    copyBtn.textContent = 'Copy Prompt for Antigravity';
    copyBtn.addEventListener('click', async () => {
      const content = ta.value.trim();
      if (!content) return;
      try {
        await navigator.clipboard.writeText(content);
        await onApprove(content);
      } catch (err) {
        this.showError(err instanceof Error ? err.message : String(err));
      }
    });

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'btn btn-secondary btn-sm';
    dlBtn.textContent = 'Download .md';
    dlBtn.addEventListener('click', () => {
      const content = ta.value.trim();
      if (!content) return;
      const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = downloadFilename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    });

    btnRow.append(copyBtn, dlBtn);
    this.workflowPanelEl.append(note, ta, btnRow);
  }
}
