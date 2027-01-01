import { describe, expect, it } from 'vitest';
import {
  anonymizeProposals,
  appendReportFooter,
  buildBlindRankingPrompt,
  buildChangeDraftPrompt,
  buildChangeFinalizePrompt,
  buildFinalizeTaskPrompt,
  buildSinglePassReviewPrompt,
  checkReportFreshness,
  createBuildWorkflow,
  formatTaskFilename,
  parseTaskNumber,
} from '../../src/core/index.js';

describe('Milestone 7: /build and /change workflows', () => {
  it('detects unavailable models and allows reassigning Claude when unavailable', () => {
    const full = createBuildWorkflow('Build auth', [
      'claude',
      'chatgpt',
      'gemini',
      'grok',
    ]);
    expect(full.stage).toBe('proposing');
    expect(full.drafter).toBe('claude');

    const partial = createBuildWorkflow('Build auth', ['chatgpt', 'gemini']);
    expect(partial.stage).toBe('availability_check');
    expect(partial.unavailableModels).toEqual(['claude', 'grok']);
    expect(partial.drafter).toBe('chatgpt');
  });

  it('anonymizes proposals and excludes each reviewer from ranking its own proposal', () => {
    const anonymized = anonymizeProposals(
      ['claude', 'chatgpt', 'gemini', 'grok'],
      {
        claude: 'Use SQLite',
        chatgpt: 'Use IndexedDB',
        gemini: 'Use Chrome Storage',
        grok: 'Use flat JSON files',
      }
    );

    expect(anonymized).toHaveLength(4);
    expect(anonymized.map((a) => a.label)).toEqual([
      'Proposal A',
      'Proposal B',
      'Proposal C',
      'Proposal D',
    ]);

    const claudeRankPrompt = buildBlindRankingPrompt(
      'Pick storage',
      'claude',
      anonymized
    );
    expect(claudeRankPrompt).not.toContain('Use SQLite');
    expect(claudeRankPrompt).toContain('Use IndexedDB');
    expect(claudeRankPrompt).toContain('Use Chrome Storage');
    expect(claudeRankPrompt).toContain('Use flat JSON files');
    // Must not leak model names in blind ranking
    expect(claudeRankPrompt.toLowerCase()).not.toContain('chatgpt');
    expect(claudeRankPrompt.toLowerCase()).not.toContain('gemini');
    expect(claudeRankPrompt.toLowerCase()).not.toContain('grok');
  });

  it('enforces single-pass review limit (max 3 additions/fixes or LGTM) and report footer', () => {
    const reviewPrompt = buildSinglePassReviewPrompt('# Task\nDo X');
    expect(reviewPrompt).toContain('AT MOST 3');
    expect(reviewPrompt).toContain('LGTM');

    const withFooter = appendReportFooter('# Task 001\nBuild X');
    expect(withFooter).toContain('.agent/report.md');
    expect(withFooter).toContain('What changed');
    expect(withFooter).toContain('What was tested');
    expect(withFooter).toContain('What failed');

    // Idempotent
    expect(appendReportFooter(withFooter)).toBe(withFooter);
  });

  it('formats and parses numbered .agent/task-NNN.md filenames', () => {
    expect(formatTaskFilename(1)).toBe('task-001.md');
    expect(formatTaskFilename(12)).toBe('task-012.md');
    expect(parseTaskNumber('task-001.md')).toBe(1);
    expect(parseTaskNumber('task-042.md')).toBe(42);
    expect(parseTaskNumber('report.md')).toBeNull();
  });

  it('warns in /change if .agent/report.md is missing or older than the latest task', () => {
    const task = { filename: 'task-001.md', content: '# Task 1', lastModified: 2000 };

    const missingTask = checkReportFreshness(null, null);
    expect(missingTask.ok).toBe(false);

    const missingReport = checkReportFreshness(task, null);
    expect(missingReport.ok).toBe(false);
    expect(missingReport.warning).toContain('missing');

    const staleReport = checkReportFreshness(task, {
      filename: 'report.md',
      content: 'old',
      lastModified: 1000,
    });
    expect(staleReport.ok).toBe(false);
    expect(staleReport.warning).toContain('older');

    const freshReport = checkReportFreshness(task, {
      filename: 'report.md',
      content: 'done',
      lastModified: 3000,
    });
    expect(freshReport.ok).toBe(true);

    const deltaPrompt = buildChangeDraftPrompt('Add dark mode toggle', task, {
      filename: 'report.md',
      content: 'Implemented base UI',
      lastModified: 3000,
    });
    expect(deltaPrompt).toContain('DELTA-ONLY');
    expect(deltaPrompt).toContain('task-001.md');
    expect(deltaPrompt).toContain('Implemented base UI');
  });

  it('instructs Claude to output clean Antigravity copy-paste prompts on finalize', () => {
    const buildFinal = buildFinalizeTaskPrompt('# Draft', { chatgpt: 'LGTM' });
    expect(buildFinal).toContain('Antigravity');
    expect(buildFinal).toContain('LGTM');

    const changeFinal = buildChangeFinalizePrompt('# Delta', 'gemini', 'Add edge test');
    expect(changeFinal).toContain('Antigravity');
    expect(changeFinal).toContain('Add edge test');
  });
});
