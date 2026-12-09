import type { BoundingBox, StructuralRule } from '../types.js';
import { InvalidArgumentError } from '../utils/errors.js';

export interface StructuralSubject {
  exists: boolean;
  visible: boolean;
  boundingBox: BoundingBox | null;
  computedStyles: Record<string, string>;
  textContent: string | null;
}

export interface StructuralEvaluationResult {
  passed: boolean;
  details: string[];
}

/**
 * Split comma-separated assertion tokens while preserving commas inside
 * parentheses (e.g. `rgb(255, 0, 0)`) or single/double quotes.
 */
export function splitAssertionTokens(expression: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let parenDepth = 0;
  let quoteChar: '"' | "'" | null = null;

  for (let i = 0; i < expression.length; i += 1) {
    const ch = expression[i]!;
    if (quoteChar) {
      current += ch;
      if (ch === quoteChar && expression[i - 1] !== '\\') {
        quoteChar = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quoteChar = ch;
      current += ch;
      continue;
    }

    if (ch === '(') {
      parenDepth += 1;
      current += ch;
      continue;
    }

    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ch;
      continue;
    }

    if (ch === ',' && parenDepth === 0) {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        tokens.push(trimmed);
      }
      current = '';
      continue;
    }

    current += ch;
  }

  const tail = current.trim();
  if (tail.length > 0) {
    tokens.push(tail);
  }

  return tokens;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function camelToKebab(name: string): string {
  return name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

export function parseStructuralAssertions(expression: string): StructuralRule[] {
  const tokens = splitAssertionTokens(expression);
  if (tokens.length === 0) {
    throw new InvalidArgumentError('Assertion expression cannot be empty.');
  }

  const rules: StructuralRule[] = [];

  for (const raw of tokens) {
    const lower = raw.toLowerCase();
    if (lower === 'visible') {
      rules.push({ raw, kind: 'visible' });
      continue;
    }
    if (lower === 'hidden' || lower === '!visible') {
      rules.push({ raw, kind: 'hidden' });
      continue;
    }
    if (lower === 'exists') {
      rules.push({ raw, kind: 'exists' });
      continue;
    }
    if (lower === '!exists') {
      rules.push({ raw, kind: 'not_exists' });
      continue;
    }

    const match = raw.match(
      /^([a-zA-Z0-9_.-]+)\s*(==|!=|>=|<=|~=|(?<!=)>|(?<!=)<)\s*(.+)$/,
    );
    if (!match) {
      throw new InvalidArgumentError(
        `Invalid structural assertion "${raw}". Expected e.g. "visible", "boundingBox.x>=0", "css.display==flex", or "text~=Submit".`,
      );
    }

    const lhs = match[1]!.trim();
    const operator = match[2]! as NonNullable<StructuralRule['operator']>;
    const rhsRaw = unquote(match[3]!);

    if (lhs.startsWith('boundingBox.')) {
      const prop = lhs.slice('boundingBox.'.length);
      if (!['x', 'y', 'width', 'height'].includes(prop)) {
        throw new InvalidArgumentError(
          `Unknown boundingBox property "${prop}" in "${raw}". Supported: x, y, width, height.`,
        );
      }
      const num = Number(rhsRaw);
      if (!Number.isFinite(num)) {
        throw new InvalidArgumentError(`Expected numeric value for "${raw}", got "${rhsRaw}".`);
      }
      rules.push({
        raw,
        kind: 'boundingBox',
        property: prop,
        operator,
        expected: num,
      });
      continue;
    }

    if (lhs.startsWith('css.') || lhs.startsWith('style.')) {
      const prop = lhs.includes('css.') ? lhs.slice(4) : lhs.slice(6);
      if (!prop) {
        throw new InvalidArgumentError(`Missing CSS property name in "${raw}".`);
      }
      rules.push({
        raw,
        kind: 'css',
        property: prop,
        operator,
        expected: rhsRaw,
      });
      continue;
    }

    if (lhs === 'text') {
      rules.push({
        raw,
        kind: 'text',
        operator,
        expected: rhsRaw,
      });
      continue;
    }

    throw new InvalidArgumentError(
      `Unsupported assertion target "${lhs}" in "${raw}". Supported targets: visible, hidden, exists, !exists, boundingBox.<x|y|width|height>, css.<property>, text.`,
    );
  }

  return rules;
}

function compareNumbers(actual: number, operator: NonNullable<StructuralRule['operator']>, expected: number): boolean {
  switch (operator) {
    case '==':
      return Math.abs(actual - expected) < 0.001;
    case '!=':
      return Math.abs(actual - expected) >= 0.001;
    case '>=':
      return actual >= expected;
    case '<=':
      return actual <= expected;
    case '>':
      return actual > expected;
    case '<':
      return actual < expected;
    case '~=':
      return Math.abs(actual - expected) <= 1.0;
  }
}

function compareStrings(actual: string, operator: NonNullable<StructuralRule['operator']>, expected: string): boolean {
  const normActual = actual.trim();
  const normExpected = expected.trim();

  if (operator === '>=' || operator === '<=' || operator === '>' || operator === '<') {
    const aNum = Number.parseFloat(normActual);
    const eNum = Number.parseFloat(normExpected);
    if (Number.isFinite(aNum) && Number.isFinite(eNum)) {
      return compareNumbers(aNum, operator, eNum);
    }
    return false;
  }

  switch (operator) {
    case '==':
      return normActual === normExpected;
    case '!=':
      return normActual !== normExpected;
    case '~=':
      return normActual.includes(normExpected);
  }
}

export function evaluateStructuralAssertions(
  rules: StructuralRule[],
  subject: StructuralSubject,
): StructuralEvaluationResult {
  const details: string[] = [];
  let passed = true;

  for (const rule of rules) {
    switch (rule.kind) {
      case 'exists': {
        const ok = subject.exists;
        if (!ok) passed = false;
        details.push(`${ok ? 'PASS' : 'FAIL'} ${rule.raw} (exists=${subject.exists})`);
        break;
      }
      case 'not_exists': {
        const ok = !subject.exists;
        if (!ok) passed = false;
        details.push(`${ok ? 'PASS' : 'FAIL'} ${rule.raw} (exists=${subject.exists})`);
        break;
      }
      case 'visible': {
        const ok = subject.visible;
        if (!ok) passed = false;
        details.push(`${ok ? 'PASS' : 'FAIL'} ${rule.raw} (visible=${subject.visible})`);
        break;
      }
      case 'hidden': {
        const ok = !subject.visible;
        if (!ok) passed = false;
        details.push(`${ok ? 'PASS' : 'FAIL'} ${rule.raw} (visible=${subject.visible})`);
        break;
      }
      case 'boundingBox': {
        if (!subject.boundingBox) {
          passed = false;
          details.push(`FAIL ${rule.raw} (boundingBox is null)`);
          break;
        }
        const prop = rule.property as keyof BoundingBox;
        const actual = subject.boundingBox[prop];
        const expected = Number(rule.expected);
        const ok = compareNumbers(actual, rule.operator!, expected);
        if (!ok) passed = false;
        details.push(`${ok ? 'PASS' : 'FAIL'} ${rule.raw} (actual=${actual.toFixed(2)})`);
        break;
      }
      case 'css': {
        const prop = rule.property!;
        const kebab = camelToKebab(prop);
        const actual = subject.computedStyles[kebab] ?? subject.computedStyles[prop] ?? '';
        const ok = subject.exists && compareStrings(actual, rule.operator!, String(rule.expected ?? ''));
        if (!ok) passed = false;
        details.push(`${ok ? 'PASS' : 'FAIL'} ${rule.raw} (actual="${actual}")`);
        break;
      }
      case 'text': {
        const actual = subject.textContent ?? '';
        const ok = subject.exists && compareStrings(actual, rule.operator!, String(rule.expected ?? ''));
        if (!ok) passed = false;
        details.push(`${ok ? 'PASS' : 'FAIL'} ${rule.raw} (actual="${actual.slice(0, 60)}")`);
        break;
      }
    }
  }

  return { passed, details };
}

/**
 * Extract all CSS properties referenced by structural rules so the browser evaluator
 * always collects them alongside default layout properties.
 */
export function extractRequiredCssProperties(rules: StructuralRule[]): string[] {
  const props = new Set<string>();
  for (const rule of rules) {
    if (rule.kind === 'css' && rule.property) {
      props.add(camelToKebab(rule.property));
    }
  }
  return [...props];
}
