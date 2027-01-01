import {
  DEFAULT_TOOL_CONFIG,
  ParsedLine,
  ToolAvailabilityConfig,
  ValidationError,
} from './types.js';

export interface ValidateOptions {
  /** Output names already saved earlier in the current session. */
  existingSessionNames?: Iterable<string>;
  /** Attached {input} text (if undefined, using {input} triggers MISSING_INPUT). */
  hasInput?: boolean;
  /** Per-site configured available tools. */
  availableTools?: ToolAvailabilityConfig;
}

export function validateFlow(
  lines: ParsedLine[],
  options: ValidateOptions = {}
): ValidationError[] {
  const errors: ValidationError[] = [];
  const existingSessionNames = new Set(options.existingSessionNames ?? []);
  const availableTools = options.availableTools ?? DEFAULT_TOOL_CONFIG;

  // 1. Check duplicate output names across lines & unavailable tools
  const definedInFlow = new Map<string, number>(); // outputName -> lineIndex

  for (const line of lines) {
    // Check tools per target
    for (const target of line.targets) {
      if (target.tool) {
        const allowed = availableTools[target.model] ?? [];
        if (!allowed.includes(target.tool)) {
          errors.push({
            code: 'UNAVAILABLE_TOOL',
            lineIndex: line.lineIndex,
            name: `${target.model}:${target.tool}`,
            message: `Line ${line.lineIndex + 1}: Tool "${target.tool}" is not enabled for ${target.model}.`,
          });
        }
      }
    }

    if (line.usesInput && options.hasInput === false) {
      errors.push({
        code: 'MISSING_INPUT',
        lineIndex: line.lineIndex,
        name: 'input',
        message: `Line ${line.lineIndex + 1}: References {input}, but no input text or file is attached.`,
      });
    }

    if (line.outputName) {
      if (definedInFlow.has(line.outputName)) {
        const firstLine = definedInFlow.get(line.outputName)!;
        errors.push({
          code: 'DUPLICATE_OUTPUT',
          lineIndex: line.lineIndex,
          name: line.outputName,
          message: `Line ${line.lineIndex + 1}: Duplicate output name "${line.outputName}" (already defined on line ${firstLine + 1}).`,
        });
      } else {
        definedInFlow.set(line.outputName, line.lineIndex);
      }
    }
  }

  // 2. Check unknown references
  for (const line of lines) {
    for (const ref of line.references) {
      if (!definedInFlow.has(ref) && !existingSessionNames.has(ref)) {
        errors.push({
          code: 'UNKNOWN_REF',
          lineIndex: line.lineIndex,
          name: ref,
          message: `Line ${line.lineIndex + 1}: Unknown reference "{${ref}}".`,
        });
      }
    }
  }

  // 3. Cycle detection on outputName dependencies within this flow
  // Node = outputName defined in this flow.
  // Edge: A -> B if the line producing A references B (and B is also defined in this flow).
  const depsByOutput = new Map<string, string[]>();
  const lineByOutput = new Map<string, number>();

  for (const line of lines) {
    if (!line.outputName) continue;
    lineByOutput.set(line.outputName, line.lineIndex);
    const localDeps = line.references.filter((r) => definedInFlow.has(r));
    depsByOutput.set(line.outputName, localDeps);
  }

  // 0 = unvisited, 1 = visiting, 2 = visited
  const state = new Map<string, number>();
  const reportedCycleNodes = new Set<string>();

  const visit = (node: string, stack: string[]) => {
    state.set(node, 1);
    stack.push(node);

    for (const dep of depsByOutput.get(node) ?? []) {
      const depState = state.get(dep) ?? 0;
      if (depState === 1) {
        const cycleStart = stack.indexOf(dep);
        const cyclePath = [...stack.slice(cycleStart), dep];
        const key = [...cyclePath].sort().join(',');
        if (!reportedCycleNodes.has(key)) {
          reportedCycleNodes.add(key);
          errors.push({
            code: 'CYCLE',
            lineIndex: lineByOutput.get(node),
            name: dep,
            message: `Dependency cycle detected: ${cyclePath.join(' -> ')}.`,
          });
        }
      } else if (depState === 0) {
        visit(dep, stack);
      }
    }

    stack.pop();
    state.set(node, 2);
  };

  for (const outName of depsByOutput.keys()) {
    if ((state.get(outName) ?? 0) === 0) {
      visit(outName, []);
    }
  }

  return errors;
}
