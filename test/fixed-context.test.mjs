// Tests for the fixed start of every call (#1698): fixed-context.mjs splits it by source, and connectors.mjs leaves
// MCP servers out of one session. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixedContext, byGroup, docketSections, mcpServerOf, serverLabel } from '../fixed-context.mjs';
import { leaveOutNames, leaveOutOptions, leftOut, leftOutRule, leaveOutLabel, ALL_CLAUDE_AI } from '../connectors.mjs';

const att = (attachment) => ({ type: 'attachment', attachment });
const docket = 'You are running inside Docket, the portal.\nA browser line.\n\n# Ending a turn\n\nCall mark_turn.\n\n## Working as a child session\n\nDo it here.';
const log = [
  { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'x'.repeat(1000) }] } },
  att({ type: 'deferred_tools_delta', addedNames: ['CronCreate', 'mcp__portal__mark_turn', 'mcp__claude_ai_Slack__slack_read_thread', 'mcp__claude_ai_Slack__slack_search_public'], needsAuthMcpServers: ['claude.ai Atlassian MCP'] }),
  att({ type: 'mcp_instructions_delta', addedNames: ['claude.ai Google Drive'], addedBlocks: ['## claude.ai Google Drive\n' + 'd'.repeat(500)] }),
  att({ type: 'skill_listing', content: 's'.repeat(2000), skillCount: 12 }),
  att({ type: 'instructions', files: [{ path: 'C:\\w\\CLAUDE.md', type: 'Project', content: 'c'.repeat(3000) }, { path: 'C:\\h\\memory\\MEMORY.md', content: 'm'.repeat(400) }] }),
  att({ type: 'prompt_snapshot', systemPrompt: ['Claude Code base '.repeat(50), '__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__', docket] }),
  { type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 2, cache_creation_input_tokens: 9000, cache_read_input_tokens: 21000 } }, timestamp: '2026-12-15T10:00:00Z' },
  att({ type: 'skill_listing', content: 'late'.repeat(5000) }), // after the first reply: not part of the start
];

test('docket sections: split at headings, the opening lines first', () => {
  const s = docketSections(docket);
  assert.deepEqual(s.map((x) => x.name), ['Opening (browser, files)', 'Ending a turn', 'Working as a child session']);
  assert.equal(s.reduce((n, x) => n + x.chars, 0), docket.length + 1);
});

test('server names from tool names', () => {
  assert.equal(mcpServerOf('mcp__claude_ai_Google_Drive__search'), 'claude_ai_Google_Drive');
  assert.equal(mcpServerOf('Read'), null);
  assert.equal(serverLabel('claude_ai_Google_Drive'), 'claude.ai Google Drive');
  assert.equal(serverLabel('playwright'), 'playwright');
});

test('fixed context: the first call, split by source, the rest not itemized', () => {
  const fc = fixedContext(log, { perChar: 0.25 });
  assert.equal(fc.total, 30002);
  assert.equal(fc.firstMessage, 250);
  assert.equal(fc.fixed, 30002 - 250);
  assert.equal(fc.model, 'claude-opus-5-5');
  assert.ok(fc.snapshot);
  const part = (g, n) => fc.parts.find((p) => p.group === g && p.name === n);
  assert.equal(part('Skills', 'Skill list (12)').chars, 2000);
  assert.equal(part('Instructions', 'C:\\w\\CLAUDE.md').tokens, 750);
  assert.ok(part('MCP servers', 'claude.ai Slack (tool names)'));
  assert.ok(part('MCP servers', 'portal (tool names)'));
  assert.ok(part('Claude Code', 'Deferred tool names'));
  assert.ok(part('MCP servers', 'Servers not connected (1)'));
  assert.ok(part('MCP servers', 'claude.ai Google Drive (instructions)'));
  assert.ok(part('Docket instructions', 'Ending a turn'));
  assert.ok(part('Claude Code', 'System prompt'));
  assert.ok(!fc.parts.some((p) => p.chars === 20000), 'what came after the first reply is left out');
  assert.equal(fc.rest, fc.fixed - fc.listed);
  const groups = byGroup(fc);
  assert.equal(groups.at(-1).group, 'Not itemized');
  assert.equal(groups.reduce((n, g) => n + g.tokens, 0), fc.fixed);
});

test('fixed context: none before a model call; a log without a snapshot leaves the prompts in the rest', () => {
  assert.equal(fixedContext(log.slice(0, 5)), null);
  const fc = fixedContext(log.filter((e) => e.attachment?.type !== 'prompt_snapshot'));
  assert.equal(fc.snapshot, false);
  assert.ok(!fc.parts.some((p) => p.group === 'Docket instructions'));
});

test('leave out: names as tools show them; Docket\'s own tools are kept', () => {
  const known = ['Atlassian_MCP', 'Slack'];
  assert.deepEqual(leaveOutNames(['Atlassian MCP', 'playwright', 'portal'], known), { names: ['claude_ai_Atlassian_MCP', 'playwright'], refused: ['portal'] });
  assert.deepEqual(leaveOutNames(['claude.ai Linear', 'mcp__claude_ai_Slack__slack_send'], known).names, ['claude_ai_Linear', 'claude_ai_Slack']);
  assert.deepEqual(leaveOutNames(['slack', 'claude.ai', 'Slack'], known).names, [ALL_CLAUDE_AI], 'every claude.ai connector covers the single ones');
  assert.deepEqual(leaveOutNames(['my-server'], known).names, ['my-server']);
  assert.deepEqual(leaveOutNames(undefined).names, []);
});

test('leave out: start options, the check for one connector, and the rule line', () => {
  assert.deepEqual(leaveOutOptions(['claude_ai_Atlassian_MCP', 'playwright']), { disallowedTools: ['mcp__claude_ai_Atlassian_MCP', 'mcp__playwright'], env: {}, servers: ['playwright'] });
  assert.deepEqual(leaveOutOptions([ALL_CLAUDE_AI]), { disallowedTools: [], env: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' }, servers: [] });
  assert.ok(leftOut([ALL_CLAUDE_AI], 'Slack'));
  assert.ok(leftOut(['claude_ai_Slack'], 'Slack'));
  assert.ok(!leftOut(['playwright'], 'Slack'));
  assert.equal(leaveOutLabel('claude_ai_Atlassian_MCP'), 'claude.ai Atlassian MCP');
  assert.equal(leftOutRule([]), '');
  assert.match(leftOutRule([ALL_CLAUDE_AI, 'playwright']), /started without every claude\.ai connector, playwright/);
});
