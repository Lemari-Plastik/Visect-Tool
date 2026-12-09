import { describe, expect, it } from 'vitest';
import {
  evaluateStructuralAssertions,
  extractRequiredCssProperties,
  parseStructuralAssertions,
  splitAssertionTokens,
} from '../../src/eval/assertions.js';

describe('structural assertions', () => {
  it('splits comma-separated tokens while preserving commas inside parentheses and quotes', () => {
    const expr = 'visible, css.color==rgb(255, 0, 0), boundingBox.x>=0, text~="Hello, world"';
    expect(splitAssertionTokens(expr)).toEqual([
      'visible',
      'css.color==rgb(255, 0, 0)',
      'boundingBox.x>=0',
      'text~="Hello, world"',
    ]);
  });

  it('parses and evaluates visibility, boundingBox, CSS, and text rules', () => {
    const rules = parseStructuralAssertions(
      'exists, visible, boundingBox.x>=10, boundingBox.width==200, css.display==flex, css.backgroundColor==rgb(10, 20, 30), css.zIndex>=5, text~=Checkout',
    );

    expect(extractRequiredCssProperties(rules)).toEqual(['display', 'background-color', 'z-index']);

    const passRes = evaluateStructuralAssertions(rules, {
      exists: true,
      visible: true,
      boundingBox: { x: 12, y: 40, width: 200, height: 48 },
      computedStyles: {
        display: 'flex',
        'background-color': 'rgb(10, 20, 30)',
        'z-index': '10',
      },
      textContent: 'Proceed to Checkout',
    });

    expect(passRes.passed).toBe(true);
    expect(passRes.details.every((d) => d.startsWith('PASS'))).toBe(true);

    const failRes = evaluateStructuralAssertions(rules, {
      exists: true,
      visible: true,
      boundingBox: { x: 2, y: 40, width: 200, height: 48 },
      computedStyles: {
        display: 'block',
        'background-color': 'rgb(10, 20, 30)',
        'z-index': '2',
      },
      textContent: 'Proceed to Checkout',
    });

    expect(failRes.passed).toBe(false);
    expect(failRes.details.some((d) => d.startsWith('FAIL boundingBox.x>=10'))).toBe(true);
    expect(failRes.details.some((d) => d.startsWith('FAIL css.display==flex'))).toBe(true);
    expect(failRes.details.some((d) => d.startsWith('FAIL css.zIndex>=5'))).toBe(true);
  });

  it('fails gracefully when boundingBox is null or element does not exist', () => {
    const rules = parseStructuralAssertions('visible, boundingBox.y<=100');
    const res = evaluateStructuralAssertions(rules, {
      exists: false,
      visible: false,
      boundingBox: null,
      computedStyles: {},
      textContent: null,
    });
    expect(res.passed).toBe(false);
    expect(res.details).toHaveLength(2);
  });

  it('rejects malformed assertion syntax', () => {
    expect(() => parseStructuralAssertions('')).toThrow();
    expect(() => parseStructuralAssertions('boundingBox.unknown>=10')).toThrow();
    expect(() => parseStructuralAssertions('boundingBox.x>=abc')).toThrow();
    expect(() => parseStructuralAssertions('invalidTarget==foo')).toThrow();
  });
});
