#!/usr/bin/env node
// A stand-in for the Claude Code program the Claude library runs, for the tests (#1207): it speaks the library's
// stream-json and answers with what Claude Code sends when hooks act, as seen from the real one:
//   at start                a SessionStart hook that failed (exit code 1)
//   a message with BLOCKME  a UserPromptSubmit hook blocked it: the informational message, then a result with no turns
//   a message with DENYTOOL a PreToolUse hook denied a Bash call: the call, its error result, then a reply
//   a message with NOBYPASS a UserPromptSubmit hook that forbids Bypass permissions blocked it, only while the session
//                           is in that mode (as a company hook reading the hook input's permission_mode does, #1209)
//   a message with AUTODENY the Auto mode check turned down a Bash call (#1235): the call, its error result, a reply,
//                           and the denial listed on the turn's result
//   a message with ASKSTEP  the Auto mode check turned down a command with no rule to offer (it has brackets), so Ask me
//                           for this step is offered; its notice names the command, SLOW5000 and all, so that turn takes 5 seconds (#1718)
//   a message with SHOWARGS the --settings and --allowedTools it was started with, as JSON (#1262)
//   a message with SLOW<ms> waits that long before it answers, so its turn holds a queue mode slot (#1626)
//   a message with LATE<ms> answers at once; once its input closes (the session was closed), it runs one more turn that
//                           long after, as Claude Code does when background jobs finish after the end (#1696)
//   a message with SHOWMODE its permission mode and how many set_permission_mode requests it had, as JSON
//   a message with WHICHMODEL its model and how many set_model requests it had, as JSON (#1718)
//   a message with GOMODE <mode> goes to that mode by itself, as Claude Code does when a plan is approved or Auto is switched off
//   anything else           "got: <text>"
// Like Claude Code on a Bedrock desk (#1718), it runs no Auto on a Sonnet 4.6 model: it refuses set_permission_mode to
// auto there, set_model onto one puts a session in Auto in default, and a session started there in Auto starts in
// default. Each change of mode comes as a status message, and init says the mode it started in.
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
const at = args.indexOf('--session-id');
const sid = at >= 0 ? args[at + 1] : randomUUID();
// The mode the session started in (the library passes --permission-mode=<mode>); set_permission_mode changes it.
let mode = args.map((a, i) => a.startsWith('--permission-mode=') ? a.slice(18) : a === '--permission-mode' ? args[i + 1] : '').find(Boolean) || 'default';
let model = args.map((a, i) => a.startsWith('--model=') ? a.slice(8) : a === '--model' ? args[i + 1] : '').find(Boolean) || 'claude-test';
const runsAuto = (m) => !/sonnet-4-6/.test(m);
if (mode === 'auto' && !runsAuto(model)) mode = 'default';
const out = (m) => process.stdout.write(JSON.stringify({ session_id: sid, uuid: randomUUID(), ...m }) + '\n');
const hook = (event, name, extra) => {
  const hook_id = randomUUID();
  out({ type: 'system', subtype: 'hook_started', hook_id, hook_name: name, hook_event: event });
  out({ type: 'system', subtype: 'hook_response', hook_id, hook_name: name, hook_event: event, output: extra.stderr || extra.stdout || '', stdout: '', stderr: '', ...extra });
};
const result = (turns) => out({ type: 'result', subtype: 'success', is_error: false, duration_ms: 5, duration_api_ms: 0, num_turns: turns, result: '', stop_reason: null, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 }, modelUsage: {}, permission_denials: [] });
const say = (text) => out({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_' + randomUUID(), type: 'message', role: 'assistant', model: 'claude-test', content: [{ type: 'text', text }], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });

let started = false, lateMs = 0, setModeCount = 0, setModelCount = 0;
readline.createInterface({ input: process.stdin }).on('close', () => {
  if (lateMs) setTimeout(() => { say("Items 4 and 5 have finished running, but I haven't read their results yet, and this turn doesn't allow tool calls."); result(1); }, lateMs);
}).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  const answer = (response) => process.stdout.write(JSON.stringify({ type: 'control_response', response: { request_id: m.request_id, ...response } }) + '\n');
  const modeNow = (next) => { if (next !== mode) { mode = next; out({ type: 'system', subtype: 'status', status: null, permissionMode: mode }); } };
  if (m.type === 'control_request' && m.request?.subtype === 'set_permission_mode') {
    setModeCount++;
    if (m.request.mode === 'auto' && !runsAuto(model)) return void answer({ subtype: 'error', error: 'Cannot set permission mode to auto: auto mode unavailable for this model' });
    modeNow(m.request.mode);
  }
  if (m.type === 'control_request' && m.request?.subtype === 'set_model') { setModelCount++; model = m.request.model || 'claude-test'; if (mode === 'auto' && !runsAuto(model)) modeNow('default'); }
  // The library sends MCP servers in the initialize request and ends the session unless the answer says they were
  // taken in, as Claude Code 2.1.326 and newer does (#1872).
  if (m.type === 'control_request' && m.request?.subtype === 'initialize') { answer({ subtype: 'success', response: { mcp_servers_applied: true } }); return; }
  if (m.type === 'control_request') { answer({ subtype: 'success', response: {} }); return; }
  if (m.type !== 'user') return;
  if (!started) {
    started = true;
    hook('SessionStart', 'SessionStart:startup', { stderr: 'SessionStart check failed: proxy not reachable', exit_code: 1, outcome: 'error' });
    out({ type: 'system', subtype: 'init', cwd: process.cwd(), model: 'claude-test', permissionMode: mode, tools: [], mcp_servers: [], slash_commands: [], skills: [] });
  }
  const c = m.message?.content;
  const text = typeof c === 'string' ? c : (c || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  if (text.includes('BLOCKME') || (text.includes('NOBYPASS') && mode === 'bypassPermissions')) {
    const reason = text.includes('BLOCKME') ? 'Prompts naming project BLOCKME are not allowed by policy XYZ-12' : 'Bypass permissions mode is not allowed by policy XYZ-7';
    hook('UserPromptSubmit', 'UserPromptSubmit', { stderr: reason, exit_code: 2, outcome: 'error' });
    out({ type: 'system', subtype: 'informational', level: 'warning', prevent_continuation: true,
      content: `UserPromptSubmit operation blocked by hook:\n[node "C:/company/hooks/guard.js"]: ${reason}\n\nOriginal prompt: ${text}`,
      prompt_submit_outcome: { kind: 'blocked_by_hook', prompt_kept: false, reason } });
    result(0);
    return;
  }
  if (text.includes('DENYTOOL')) {
    const id = 'toolu_' + randomUUID().replace(/-/g, '');
    out({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_' + randomUUID(), type: 'message', role: 'assistant', model: 'claude-test', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'echo hello' } }], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    hook('PreToolUse', 'PreToolUse:Bash', { stdout: '{"hookSpecificOutput":{"permissionDecision":"deny"}}', exit_code: 0, outcome: 'success' });
    out({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', content: 'PreToolUse:Bash hook error: Bash is off by company policy', is_error: true, tool_use_id: id }] },
      tool_use_result: 'Error: PreToolUse:Bash hook error: Bash is off by company policy',
      tool_result_meta: [{ id, non_execution_kind: 'permission-rule', permission_decision: { decision: 'reject', source: 'hook', reason_type: 'hook' } }] });
    say('The command did not run: a hook turned it down.');
    result(1);
    return;
  }
  if (text.includes('AUTODENY')) {
    const id = 'toolu_' + randomUUID().replace(/-/g, '');
    out({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_' + randomUUID(), type: 'message', role: 'assistant', model: 'claude-test', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'kill 4410' } }], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    const said = "Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Interfere With Workloads]. If you have other tasks that don't depend on this action, continue working on those.";
    out({ type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: id, decision_reason_type: 'classifier', decision_reason: 'Interfere With Workloads', message: said });
    out({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', content: said, is_error: true, tool_use_id: id }] },
      tool_use_result: 'Error: ' + said,
      tool_result_meta: [{ id, non_execution_kind: 'permission-rule', permission_decision: { decision: 'reject', source: 'session', reason_type: 'classifier' } }] });
    say('Auto mode turned that down, so I left the process running.');
    out({ type: 'result', subtype: 'success', is_error: false, duration_ms: 5, duration_api_ms: 0, num_turns: 1, result: '', stop_reason: null, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 }, modelUsage: {}, permission_denials: [{ tool_name: 'Bash', tool_use_id: id, tool_input: { command: 'kill 4410' } }] });
    return;
  }
  if (text.includes('ASKSTEP')) {
    const id = 'toolu_' + randomUUID().replace(/-/g, ''), input = { command: '(cd notes && wc -l SLOW5000.txt)' };
    out({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_' + randomUUID(), type: 'message', role: 'assistant', model: 'claude-test', content: [{ type: 'tool_use', id, name: 'Bash', input }], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } } });
    const said = 'Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Unwanted Actions].';
    out({ type: 'system', subtype: 'permission_denied', tool_name: 'Bash', tool_use_id: id, decision_reason_type: 'classifier', decision_reason: 'Unwanted Actions', message: said });
    out({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', content: said, is_error: true, tool_use_id: id }] },
      tool_use_result: 'Error: ' + said,
      tool_result_meta: [{ id, non_execution_kind: 'permission-rule', permission_decision: { decision: 'reject', source: 'session', reason_type: 'classifier' } }] });
    say('Auto mode turned that command down.');
    out({ type: 'result', subtype: 'success', is_error: false, duration_ms: 5, duration_api_ms: 0, num_turns: 1, result: '', stop_reason: null, total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 }, modelUsage: {}, permission_denials: [{ tool_name: 'Bash', tool_use_id: id, tool_input: input }] });
    return;
  }
  if (text.includes('SHOWARGS')) {
    const arg = (name) => args.map((a, i) => a.startsWith(name + '=') ? a.slice(name.length + 1) : a === name ? args[i + 1] : '').find(Boolean) || null;
    say('args: ' + JSON.stringify({ settings: arg('--settings'), allowedTools: arg('--allowedTools') }));
    result(1);
    return;
  }
  if (text.includes('SHOWMODE')) {
    say('mode: ' + JSON.stringify({ mode, setModeCount }));
    result(1);
    return;
  }
  const go = text.match(/GOMODE (\w+)/);
  if (go) {
    if (go[1] !== mode) { mode = go[1]; out({ type: 'system', subtype: 'status', status: null, permissionMode: mode }); }
    say(`now ${mode}`);
    result(1);
    return;
  }
  if (text.includes('WHICHMODEL')) {
    say('model: ' + JSON.stringify({ model, setModelCount }));
    result(1);
    return;
  }
  const slow = text.match(/SLOW(\d+)/);
  if (slow) return void setTimeout(() => { say(`got: ${text}`); result(1); }, Number(slow[1]));
  const late = text.match(/LATE(\d+)/);
  if (late) lateMs = Number(late[1]);
  say(`got: ${text}`);
  result(1);
});
