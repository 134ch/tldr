import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url));
const manifest = JSON.parse(read('openai-plugin/.codex-plugin/plugin.json').toString('utf8'));
const skill = read('openai-plugin/skills/tldr/SKILL.md').toString('utf8');

test('assets/tldr-openai-plugin.zip holds the current files (run `npm run pack:openai` after editing them)', () => {
  const zip = read('assets/tldr-openai-plugin.zip');
  // The zip is stored without compression, so each file appears in it byte for byte.
  for (const path of ['.codex-plugin/plugin.json', 'skills/tldr/SKILL.md', 'assets/icon.png']) {
    assert.ok(zip.includes(path), path);
    assert.ok(zip.includes(read(`openai-plugin/${path}`)), path);
  }
});

// Limits: https://developers.openai.com/plugins/deploy/submission-errors
test('the listing fits the limits of the OpenAI plugin directory', () => {
  const ui = manifest.interface;
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.ok(manifest.description.length <= 1024);
  assert.ok(ui.displayName.length <= 30);
  assert.ok(ui.shortDescription.length <= 30);
  assert.ok(ui.longDescription.length <= 4000);
  assert.ok(ui.defaultPrompt.length <= 3);
  for (const prompt of ui.defaultPrompt) assert.ok(prompt.length <= 128 && !prompt.includes('@'));
  for (const url of [ui.websiteURL, ui.supportURL, ui.privacyPolicyURL]) assert.match(url, /^https:\/\//);
});

test('the package has only skills: no MCP server, apps or hooks', () => {
  for (const key of ['mcpServers', 'apps', 'hooks']) assert.ok(!(key in manifest), key);
  assert.doesNotMatch(skill, /tldr_|CLAUDE_|Claude/);
});

test('the icon is a square PNG of at least 48 pixels', () => {
  const png = read('openai-plugin/assets/icon.png');
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  assert.equal(width, height);
  assert.ok(width >= 48 && width <= 4096);
});

test('the chat steps match skills/tldr/SKILL.md', () => {
  const steps = (text: string) => /## Steps in chat\n[\s\S]*?(?=## Rules\n)/.exec(text)?.[0];
  assert.ok(steps(skill));
  assert.equal(steps(skill), steps(read('skills/tldr/SKILL.md').toString('utf8')));
});
