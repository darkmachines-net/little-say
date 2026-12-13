/** @file Checks prompt validation, literal substitutions and catalog-independent product drafts. */

import { expect, it } from 'vitest';
import { loadPromptResource, loadPromptTemplate } from '../src/prompt-resources';
import { genericConcepts } from '../src/generic-concepts';
import { compilePrompts, productPrompts, promptDefaults } from '../src/prompts';

it('preserves whitespace and treats replacement tokens, dollars, quotes and Unicode as literal data', () => {
  const { text } = loadPromptResource({ text: '\n {{first}} / {{second}} / {{first}} \n' }, ['text'], 'fixture');
  const render = loadPromptTemplate(text, ['first', 'second'], 'fixture.text');
  const value = '牛 "quoted" \\ $& $` $\' $$ {{second}}\nnext';
  expect(render({ first: value, second: '{{first}}' })).toBe(`\n ${value} / {{first}} / ${value} \n`);
});

it('fails clearly for missing or invalid resource text and missing or unexpected template fields', () => {
  for (const resource of [null, [], {}, { text: 3 }, { text: '' }, { text: ' \n' }]) {
    expect(() => loadPromptResource(resource, ['text'], 'fixture')).toThrow(/prompt.*fixture/i);
  }
  for (const template of ['no field', '{{wrong}}', '{{first}} {{unknown}}']) {
    expect(() => loadPromptTemplate(template, ['first'], 'fixture.text')).toThrow('Invalid prompt fields: fixture.text');
  }
  const render = loadPromptTemplate('{{first}}', ['first'], 'fixture.text');
  expect(() => render({ first: undefined! })).toThrow('Missing prompt value: fixture.text.first');
});

it('keeps the artwork inventory out of both product formats and supports explicit vocabulary experiments', () => {
  const vocabulary = genericConcepts.map(item => item.id).join(', ');
  const custom = structuredClone(promptDefaults);
  custom.preparation.compact = 'Optional lookup {{concepts}}';
  custom.preparation.concepts = 'Example lookup {{concepts}}';
  const experiment = compilePrompts(custom);
  for (const format of ['compact', 'full'] as const) {
    expect(productPrompts.draftInstructions(format)).not.toContain(vocabulary);
    expect(experiment.draftInstructions(format)).toContain('lookup ' + vocabulary);
  }
  for (const key of ['compact', 'concepts'] as const) {
    const invalid = structuredClone(promptDefaults);
    invalid.preparation[key] = '{{unexpected}}';
    expect(() => compilePrompts(invalid)).toThrow('Invalid prompt fields: server/preparation.' + key);
  }
});
