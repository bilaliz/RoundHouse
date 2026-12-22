// OpenAI's Responses format as a chat request, and a chat answer as Responses items and events. Nothing of the server in
// it: lib/features/responses.js carries the requests. Codex speaks only this format; what it really sends (codex-cli
// 0.144, recorded) decided how each kind of tool and message is taken here.
'use strict';
const crypto = require('crypto');
const { rand, str } = require('./translate');

class Refused extends Error { constructor(message, param = null, code = null) { super(message); this.status = 400; this.param = param; this.code = code; } }
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);

// ---- tools ----
// Kinds OpenAI's own servers carry out, which a model here cannot. Some apps send these with every request (Codex: web
// search), so they are left out and the model does not hear of them. The others are asked for on purpose: refused.
const LEFT_OUT = /^(web_search|image_generation|local_shell|tool_search)/;
// A chat request knows functions only. A tool in a group (Codex: "namespace") gets the group's name before its own, and a
// tool that takes plain text ("custom") becomes a function with one text. byName leads back to what the app called it.
function readTools(list) {
  const tools = [], byName = new Map(), left = [];
  const nameOf = (name, group) => {
    const full = (group ? `${group}__${name}` : name).replace(/[^\w-]/g, '_');
    return full.length <= 64 ? full : `${full.slice(0, 55)}_${crypto.createHash('sha256').update(full).digest('hex').slice(0, 8)}`;
  };
  const add = (t, group) => {
    if (!isObj(t)) return;
    if (t.type === 'namespace') { for (const x of Array.isArray(t.tools) ? t.tools : []) add(x, t.name); return; }
    if (t.type === 'function' || t.type === 'custom') {
      if (typeof t.name !== 'string' || !t.name) throw new Refused('tools: each tool needs a name.', 'tools');
      const name = nameOf(t.name, group), custom = t.type === 'custom';
      if (byName.has(name)) return;
      byName.set(name, { name: t.name, group: group || null, custom });
      const grammar = custom && isObj(t.format) && t.format.type === 'grammar' && t.format.definition ? `\n\nThe text must follow this ${t.format.syntax || ''} grammar:\n${t.format.definition}` : '';
      tools.push({ type: 'function', function: { name, description: custom ? `${str(t.description)}\n\nPut the whole text in "input", as it is.${grammar}` : str(t.description),
        parameters: custom ? { type: 'object', properties: { input: { type: 'string' } }, required: ['input'] } : isObj(t.parameters) ? t.parameters : { type: 'object', properties: {} }, ...(t.strict === true && !custom ? { strict: true } : {}) } });
      return;
    }
    if (LEFT_OUT.test(str(t.type))) { left.push(t.type); return; }
    throw new Refused(`A model on this computer cannot use the tool "${str(t.type)}": OpenAI's own servers carry it out. Take it out of the request; functions work.`, 'tools', 'unsupported_tool');
  };
  for (const t of Array.isArray(list) ? list : []) add(t, null);
  return { tools, byName, left, nameOf };
}

// ---- messages ----
function partsOf(content, where) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  const out = [];
  for (const c of Array.isArray(content) ? content : []) {
    if (!isObj(c)) continue;
    if (['input_text', 'output_text', 'text'].includes(c.type)) out.push({ type: 'text', text: str(c.text) });
    else if (c.type === 'refusal') out.push({ type: 'text', text: str(c.refusal) });
    else if (c.type === 'input_image') {
      const url = isObj(c.image_url) ? c.image_url.url : c.image_url;
      if (!url) throw new Refused('A picture must be sent in the request itself or as a URL: files uploaded to OpenAI are not here.', where);
      out.push({ type: 'image_url', image_url: { url, ...(c.detail && ['auto', 'low', 'high'].includes(c.detail) ? { detail: c.detail } : {}) } });
    } else if (c.type === 'input_audio' && isObj(c.input_audio)) out.push({ type: 'input_audio', input_audio: c.input_audio });
    else if (c.type === 'input_file') throw new Refused('Files such as PDFs cannot be sent to a model on this computer. Send their text instead.', where);
  }
  return out;
}
const textOf = parts => parts.filter(p => p.type === 'text').map(p => p.text).join('\n\n');
const plainOr = parts => (parts.every(p => p.type === 'text') ? textOf(parts) : parts);

// input: the items of this request, those of earlier answers before them. Chat templates of local models are strict:
// one system message, first; the user and the model in turns. So the instructions and the first developer messages become
// that one, a later developer message is told as the user's, and neighbours of one role are one message.
function messagesOf(instructions, input, nameOf) {
  const system = instructions ? [str(instructions)] : []; const out = []; let pictures = [];
  const last = () => out[out.length - 1];
  const user = parts => { if (!parts.length) return; const l = last(); if (l && l.role === 'user') l.parts.push(...parts); else out.push({ role: 'user', parts: [...parts] }); };
  const flush = () => { if (pictures.length) { const p = pictures; pictures = []; user(p); } };   // a tool message holds text only: its pictures follow all of them
  const assistant = () => { flush(); let l = last(); if (!l || l.role !== 'assistant') out.push(l = { role: 'assistant', text: [], calls: [] }); return l; };
  const call = (it, args) => assistant().calls.push({ id: str(it.call_id || it.id), type: 'function', function: { name: nameOf(str(it.name), it.namespace), arguments: args } });
  for (const it of input) {
    if (!isObj(it)) throw new Refused('input: each item must be an object.', 'input');
    const type = it.type || (it.role ? 'message' : '');
    if (type === 'message') {
      const parts = partsOf(it.content, 'input');
      if (it.role === 'assistant') { const t = textOf(parts); if (t) assistant().text.push(t); continue; }
      if (!['user', 'system', 'developer'].includes(it.role)) throw new Refused('input: a message needs the role "user", "assistant", "system" or "developer".', 'input');
      flush();
      if (it.role !== 'user' && !out.length) system.push(textOf(parts)); else user(parts);
    } else if (type === 'function_call') call(it, str(it.arguments) || '{}');
    else if (type === 'custom_tool_call') call(it, JSON.stringify({ input: str(it.input) }));
    else if (type === 'function_call_output' || type === 'custom_tool_call_output') {
      const parts = Array.isArray(it.output) ? partsOf(it.output, 'input') : [{ type: 'text', text: str(it.output) }];
      out.push({ role: 'tool', tool_call_id: str(it.call_id), content: textOf(parts) }); pictures.push(...parts.filter(p => p.type !== 'text'));
    } else if (type === 'item_reference') throw new Refused('This request points at an item kept by OpenAI. Send the item itself.', 'input');
    // reasoning is the model's own notes, and the rest are records of tools that OpenAI's servers carry out: not sent on
  }
  flush();
  const messages = out.map(m => (m.role === 'user' ? { role: 'user', content: plainOr(m.parts) }
    : m.role === 'assistant' ? { role: 'assistant', content: m.text.join('\n\n') || (m.calls.length ? null : ''), ...(m.calls.length ? { tool_calls: m.calls } : {}) } : m));
  const first = system.filter(Boolean).join('\n\n');
  return first ? [{ role: 'system', content: first }, ...messages] : messages;
}

const itemsOf = input => (typeof input === 'string' ? [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: input }] }] : Array.isArray(input) ? input : null);

// The levels chat servers know; Codex also has ones above and below them.
const EFFORT = { minimal: 'low', xhigh: 'high', max: 'high' };
// fields of local engines that some apps add to the request; they mean the same in a chat request
const EXTRA = ['temperature', 'top_p', 'top_k', 'min_p', 'seed', 'stop', 'presence_penalty', 'frequency_penalty', 'repeat_penalty', 'chat_template_kwargs'];

// b: the request; before: the items of the answer it continues. Gives { chat, byName, left }.
function toChat(b, before = []) {
  if (!isObj(b)) throw new Refused('The request body must be a JSON object.');
  if (b.background === true) throw new Refused('Answers made in the background are not offered here. Send the request without "background".', 'background');
  if (b.conversation != null) throw new Refused('Conversations kept by OpenAI are not here. Send the earlier messages in "input".', 'conversation');
  if (b.prompt != null) throw new Refused('Prompt templates kept by OpenAI are not here. Send the text in "instructions" or "input".', 'prompt');
  const items = itemsOf(b.input); if (!items) throw new Refused('input: text or a list of items is needed.', 'input');
  const { tools: all, byName, left, nameOf } = readTools(b.tools); let tools = all;
  const messages = messagesOf(b.instructions, [...before, ...items], nameOf);
  if (!messages.some(m => m.role !== 'system')) {
    if (!messages.length) throw new Refused('input: there is nothing to answer.', 'input');
    messages[messages.length - 1] = { role: 'user', content: messages[messages.length - 1].content };   // only rules, no question: many templates need one
  }
  const chat = { model: typeof b.model === 'string' ? b.model.trim() : '', messages, stream: true, stream_options: { include_usage: true } };
  for (const k of EXTRA) if (b[k] != null) chat[k] = b[k];
  if (b.max_output_tokens != null) chat.max_tokens = +b.max_output_tokens;
  const effort = isObj(b.reasoning) && typeof b.reasoning.effort === 'string' ? b.reasoning.effort : null;
  if (effort === 'none') chat.chat_template_kwargs = { ...(isObj(chat.chat_template_kwargs) ? chat.chat_template_kwargs : {}), enable_thinking: false };
  else if (effort) chat.reasoning_effort = EFFORT[effort] || effort;
  const f = isObj(b.text) && isObj(b.text.format) ? b.text.format : null;
  if (f && f.type === 'json_schema') chat.response_format = { type: 'json_schema', json_schema: { name: f.name || 'answer', ...(f.description ? { description: f.description } : {}), schema: f.schema, ...(typeof f.strict === 'boolean' ? { strict: f.strict } : {}) } };
  else if (f && f.type === 'json_object') chat.response_format = { type: 'json_object' };
  // which tool to use
  let tc = b.tool_choice;
  if (isObj(tc) && tc.type === 'allowed_tools') {
    const may = new Set((Array.isArray(tc.tools) ? tc.tools : []).filter(isObj).map(t => nameOf(str(t.name), t.namespace)));
    tools = tools.filter(t => may.has(t.function.name)); tc = tc.mode;
  }
  if (isObj(tc)) {
    const name = nameOf(str(tc.name), tc.namespace);
    if (!['function', 'custom'].includes(tc.type) || !byName.has(name)) throw new Refused(`The request asks for the tool "${str(tc.name || tc.type)}", which a model on this computer does not have here.`, 'tool_choice');
    tc = { type: 'function', function: { name } };
  } else if (tc === 'required' && !tools.length) throw new Refused('The request asks for a tool to be used, but has none that a model on this computer can use.', 'tool_choice');
  if (tools.length) { chat.tools = tools; if (tc) chat.tool_choice = tc; if (typeof b.parallel_tool_calls === 'boolean') chat.parallel_tool_calls = b.parallel_tool_calls; }
  return { chat, byName, left, items };
}

// ---- the answer ----
const count = v => (Number.isFinite(+v) && +v >= 0 ? +v : null);
function usageOf(u, estIn, estOut) {
  const input = (u && count(u.prompt_tokens)) ?? estIn, output = (u && count(u.completion_tokens)) ?? estOut;
  return { input_tokens: input, input_tokens_details: { cached_tokens: (u && u.prompt_tokens_details && count(u.prompt_tokens_details.cached_tokens)) || 0 },
    output_tokens: output, output_tokens_details: { reasoning_tokens: (u && u.completion_tokens_details && count(u.completion_tokens_details.reasoning_tokens)) || 0 }, total_tokens: input + output };
}

// Turns pieces of a chat answer (lib/translate.js) into one response. emit(type, fields) gets each event in order.
//   w.start(); w.piece(p)…; then w.end() or w.fail(message, code). w.response() is the whole answer.
function writer({ id = `resp_${rand(40)}`, b, model, byName, emit = () => {}, estIn = 1 }) {
  const output = []; const calls = new Map();              // the engine's number of a tool call -> its item
  let cur = null, seq = 0, usage = null, finish = null, chars = 0, state = { status: 'in_progress' };
  const say = (type, fields) => emit(type, { type, sequence_number: seq++, ...fields });
  const base = { id, object: 'response', created_at: Math.floor(Date.now() / 1000), background: false, error: null, incomplete_details: null, instructions: b.instructions ?? null, max_output_tokens: b.max_output_tokens ?? null,
    metadata: isObj(b.metadata) ? b.metadata : {}, model, parallel_tool_calls: b.parallel_tool_calls !== false, previous_response_id: b.previous_response_id || null,
    reasoning: { effort: (isObj(b.reasoning) && b.reasoning.effort) || null, summary: null }, store: b.store !== false, temperature: b.temperature ?? null, text: isObj(b.text) ? b.text : { format: { type: 'text' } },
    tool_choice: b.tool_choice ?? 'auto', tools: Array.isArray(b.tools) ? b.tools : [], top_p: b.top_p ?? null, truncation: b.truncation || 'disabled', usage: null };
  const response = () => ({ ...base, ...state, output: output.map(o => o.item) });
  const open = item => { const o = { index: output.length, item, done: false }; output.push(o); say('response.output_item.added', { output_index: o.index, item: { ...item, ...(item.content ? { content: [] } : {}) } }); return o; };
  const at = o => ({ item_id: o.item.id, output_index: o.index });
  // the text or the thinking being written is complete
  function close(status = 'completed') {
    const o = cur; cur = null; if (!o) return; o.done = true; const part = o.item.content[0];
    if (o.item.type === 'message') {
      say('response.output_text.done', { ...at(o), content_index: 0, text: part.text, logprobs: [] }); say('response.content_part.done', { ...at(o), content_index: 0, part });
      o.item.status = status;
    } else { say('response.reasoning_text.done', { ...at(o), content_index: 0, text: part.text }); }
    say('response.output_item.done', { output_index: o.index, item: o.item });
  }
  function write(kind, text) {
    if (!text) return;
    if (!cur || cur.item.type !== kind) {
      close();
      if (kind === 'message') { const part = { type: 'output_text', text: '', annotations: [], logprobs: [] }; cur = open({ id: `msg_${rand(40)}`, type: 'message', status: 'in_progress', role: 'assistant', content: [part] }); say('response.content_part.added', { ...at(cur), content_index: 0, part: { ...part } }); }
      else cur = open({ id: `rs_${rand(40)}`, type: 'reasoning', summary: [], content: [{ type: 'reasoning_text', text: '' }] });
    }
    cur.item.content[0].text += text; chars += text.length;
    say(kind === 'message' ? 'response.output_text.delta' : 'response.reasoning_text.delta', { ...at(cur), content_index: 0, delta: text, ...(kind === 'message' ? { logprobs: [] } : {}) });
  }
  // A call stays open until the answer ends: engines may send the pieces of several calls mixed.
  function tool(p) {
    let c = calls.get(p.index); if (!c) calls.set(p.index, c = { id: null, name: '', args: '', sent: 0, o: null });
    if (p.id && !c.id) c.id = p.id; if (p.name && !c.o) c.name += p.name;
    if (p.args) { c.args += p.args; chars += p.args.length; }
    if (!c.name) return;                                   // not known yet which tool it is
    if (!c.o) {
      close(); const t = byName.get(c.name) || { name: c.name, group: null, custom: false }; c.custom = t.custom;
      const who = { call_id: c.id || `call_${rand(24)}`, name: t.name, ...(t.group ? { namespace: t.group } : {}) };
      c.o = open(t.custom ? { id: `ctc_${rand(40)}`, type: 'custom_tool_call', status: 'in_progress', ...who, input: '' } : { id: `fc_${rand(40)}`, type: 'function_call', status: 'in_progress', ...who, arguments: '' });
    }
    if (!c.custom && c.args.length > c.sent) { say('response.function_call_arguments.delta', { ...at(c.o), delta: c.args.slice(c.sent) }); c.sent = c.args.length; }
  }
  function closeCalls(status) {
    for (const c of calls.values()) {
      if (!c.o) continue; const it = c.o.item;
      if (c.custom) {
        try { const j = JSON.parse(c.args); it.input = isObj(j) && 'input' in j ? str(j.input) : c.args; } catch { it.input = c.args; }
        say('response.custom_tool_call_input.delta', { ...at(c.o), delta: it.input }); say('response.custom_tool_call_input.done', { ...at(c.o), input: it.input });
      } else { it.arguments = c.args || '{}'; if (!c.args) say('response.function_call_arguments.delta', { ...at(c.o), delta: '{}' }); say('response.function_call_arguments.done', { ...at(c.o), name: it.name, arguments: it.arguments }); }
      it.status = status; c.o.done = true; say('response.output_item.done', { output_index: c.o.index, item: it });
    }
  }
  return {
    id, response, items: () => output.map(o => o.item),
    start() { say('response.created', { response: response() }); say('response.in_progress', { response: response() }); },
    piece(p) {
      if (p.kind === 'usage') usage = p.usage; else if (p.kind === 'finish') finish = p.reason;
      else if (p.kind === 'text') write('message', p.text); else if (p.kind === 'think') write('reasoning', p.text); else if (p.kind === 'tool') tool(p);
    },
    end() {
      const cut = finish === 'length' ? 'max_output_tokens' : finish === 'content_filter' ? 'content_filter' : null; const status = cut ? 'incomplete' : 'completed';
      close(status); closeCalls(status);
      state = { status, ...(cut ? { incomplete_details: { reason: cut } } : { completed_at: Math.floor(Date.now() / 1000) }), usage: usageOf(usage, estIn, chars ? Math.max(1, Math.round(chars / 4)) : 0) };
      say(cut ? 'response.incomplete' : 'response.completed', { response: response() }); return response();
    },
    fail(message, code = 'server_error') { state = { status: 'failed', error: { code, message } }; say('response.failed', { response: response() }); return response(); },
  };
}

module.exports = { toChat, readTools, messagesOf, writer, usageOf, Refused };
