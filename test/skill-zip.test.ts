import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url));

test('assets/tldr-skill.zip holds the current skill (run `npm run pack:skill` after editing it)', () => {
  const zip = read('assets/tldr-skill.zip');
  // The zip is stored without compression, so the file appears in it byte for byte.
  assert.ok(zip.includes('tldr/SKILL.md'));
  assert.ok(zip.includes(read('skills/tldr/SKILL.md')));
});

test('SKILL.md stays within the limits of Claude and ChatGPT', () => {
  const skill = read('skills/tldr/SKILL.md').toString('utf8');
  const [, name, description] = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(skill) ?? [];
  assert.equal(name, 'tldr');
  assert.ok(description && description.length <= 1024 && !/[<>]/.test(description));
});
