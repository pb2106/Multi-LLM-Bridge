import {
  DEFAULT_ROLE_ALIASES,
  MODEL_IDS,
  ModelId,
  ParsedLine,
  RoleAlias,
  TargetSpec,
  ValidationError,
} from './types.js';

export interface ParseOptions {
  defaultModel?: ModelId;
  aliases?: RoleAlias[];
}

export interface ParseResult {
  lines: ParsedLine[];
  errors: ValidationError[];
}

const VALID_IDENT = /^[a-zA-Z_][a-zA-Z0-9_-]*$/;
const LEADING_TAG_RE = /^@([a-zA-Z0-9_-]+)(?::([a-zA-Z0-9_-]+))?(?=\s|$)/;
const REF_RE = /\{([a-zA-Z_][a-zA-Z0-9_-]*)\}/g;
const OUTPUT_ARROW_RE = /(?:^|\s+)->(?:\s+(.*))?$/;

function resolveModelOrAlias(
  rawName: string,
  aliases: RoleAlias[]
): { model: ModelId; alias?: string } | null {
  const lower = rawName.toLowerCase();
  if ((MODEL_IDS as readonly string[]).includes(lower)) {
    return { model: lower as ModelId };
  }
  const found = aliases.find((a) => a.alias.toLowerCase() === lower);
  if (found) {
    return { model: found.model, alias: found.alias };
  }
  return null;
}

export function parseFlow(input: string, options: ParseOptions = {}): ParseResult {
  const defaultModel: ModelId = options.defaultModel ?? 'chatgpt';
  const aliases: RoleAlias[] = options.aliases ?? DEFAULT_ROLE_ALIASES;

  const rawLines = input.split(/\r?\n/);
  const lines: ParsedLine[] = [];
  const errors: ValidationError[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i] ?? '';
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    let rest = trimmed;
    const targets: TargetSpec[] = [];
    let hasUnknownTag = false;

    while (rest.startsWith('@')) {
      const match = LEADING_TAG_RE.exec(rest);
      if (!match) {
        errors.push({
          code: 'INVALID_SYNTAX',
          lineIndex: i,
          message: `Line ${i + 1}: Invalid @tag syntax near "${rest.slice(0, 24)}".`,
        });
        hasUnknownTag = true;
        break;
      }

      const rawTag = match[0];
      const tagName = match[1]!;
      const tool = match[2]?.toLowerCase();
      const resolved = resolveModelOrAlias(tagName, aliases);

      if (!resolved) {
        errors.push({
          code: 'UNKNOWN_MODEL',
          lineIndex: i,
          name: tagName,
          message: `Line ${i + 1}: Unknown model or alias "@${tagName}".`,
        });
        hasUnknownTag = true;
      } else {
        targets.push({
          model: resolved.model,
          rawTag,
          alias: resolved.alias,
          tool,
        });
      }

      rest = rest.slice(rawTag.length).trimStart();
    }

    if (hasUnknownTag) {
      continue;
    }

    // Parse optional trailing `-> outputName`
    let outputName: string | undefined;
    const arrowMatch = OUTPUT_ARROW_RE.exec(rest);
    if (arrowMatch) {
      const candidate = (arrowMatch[1] ?? '').trim();
      if (!candidate || !VALID_IDENT.test(candidate)) {
        errors.push({
          code: 'INVALID_SYNTAX',
          lineIndex: i,
          name: candidate,
          message: `Line ${i + 1}: Invalid output name "${candidate}" after "->".`,
        });
        continue;
      }
      if (candidate === 'input') {
        errors.push({
          code: 'INVALID_SYNTAX',
          lineIndex: i,
          name: candidate,
          message: `Line ${i + 1}: "input" is reserved and cannot be used as an output name.`,
        });
        continue;
      }
      outputName = candidate;
      rest = rest.slice(0, arrowMatch.index).trim();
    }

    // Extract {references} and {input}
    const referencesSet = new Set<string>();
    let usesInput = false;
    REF_RE.lastIndex = 0;
    let refMatch: RegExpExecArray | null;
    while ((refMatch = REF_RE.exec(rest)) !== null) {
      const refName = refMatch[1]!;
      if (refName === 'input') {
        usesInput = true;
      } else {
        referencesSet.add(refName);
      }
    }
    const references = Array.from(referencesSet);

    if (!rest) {
      errors.push({
        code: 'EMPTY_PROMPT',
        lineIndex: i,
        message: `Line ${i + 1}: Prompt text cannot be empty.`,
      });
      continue;
    }

    const isNormalChat =
      targets.length === 0 && references.length === 0 && !usesInput && !outputName;

    if (isNormalChat) {
      lines.push({
        lineIndex: i,
        raw,
        targets: [{ model: defaultModel, rawTag: `@${defaultModel}` }],
        promptTemplate: rest,
        references: [],
        usesInput: false,
        isNormalChat: true,
      });
      continue;
    }

    if (targets.length === 0) {
      errors.push({
        code: 'INVALID_SYNTAX',
        lineIndex: i,
        message: `Line ${i + 1}: Flow line with references or "->" must specify at least one @model tag.`,
      });
      continue;
    }

    lines.push({
      lineIndex: i,
      raw,
      targets,
      promptTemplate: rest,
      outputName,
      references,
      usesInput,
      isNormalChat: false,
    });
  }

  return { lines, errors };
}
