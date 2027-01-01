import { ParsedLine, SessionOutputs, Step } from './types.js';

export function buildStepsFromLines(
  lines: ParsedLine[],
  runId: string,
  now: number = Date.now()
): Step[] {
  // First pass: create steps and map outputName -> step IDs produced in this run
  const steps: Step[] = [];
  const producersByName = new Map<string, string[]>();

  for (const line of lines) {
    const lineStepIds: string[] = [];

    line.targets.forEach((target, targetIdx) => {
      const id = `${runId}-L${line.lineIndex + 1}-T${targetIdx + 1}-${target.model}`;
      lineStepIds.push(id);

      steps.push({
        id,
        runId,
        lineIndex: line.lineIndex,
        model: target.model,
        tool: target.tool,
        rawTemplate: line.promptTemplate,
        outputName: line.outputName,
        dependencies: [],
        referencedNames: [...line.references],
        usesInput: line.usesInput,
        status: 'waiting',
        paused: false,
        createdAt: now,
        updatedAt: now,
      });
    });

    if (line.outputName) {
      producersByName.set(line.outputName, lineStepIds);
    }
  }

  // Second pass: wire dependencies to all producers of each referenced name in this run
  for (const step of steps) {
    const depSet = new Set<string>();
    for (const ref of step.referencedNames) {
      const producers = producersByName.get(ref);
      if (producers) {
        for (const depId of producers) {
          if (depId !== step.id) {
            depSet.add(depId);
          }
        }
      }
    }
    step.dependencies = Array.from(depSet);
  }

  return steps;
}

/**
 * Returns all step IDs that transitively depend on `rootStepId` (excluding `rootStepId` itself),
 * in topological/BFS order.
 */
export function getDownstreamStepIds(steps: Step[], rootStepId: string): string[] {
  const dependentsMap = new Map<string, string[]>();
  for (const step of steps) {
    for (const depId of step.dependencies) {
      const list = dependentsMap.get(depId) ?? [];
      list.push(step.id);
      dependentsMap.set(depId, list);
    }
  }

  const visited = new Set<string>();
  const queue: string[] = [...(dependentsMap.get(rootStepId) ?? [])];
  const result: string[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    result.push(current);

    for (const next of dependentsMap.get(current) ?? []) {
      if (!visited.has(next)) {
        queue.push(next);
      }
    }
  }

  return result;
}

/**
 * Checks whether any output referenced by `step` contains media items
 * that require the user to manually attach a downloaded file.
 */
export function hasMediaReference(step: Step, outputs: SessionOutputs): boolean {
  for (const ref of step.referencedNames) {
    const entries = outputs[ref] ?? [];
    if (entries.some((e) => e.media && e.media.length > 0)) {
      return true;
    }
  }
  return false;
}
