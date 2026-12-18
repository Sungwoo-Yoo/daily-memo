'use strict';
// AI 에이전트 엔진: Claude / OpenAI(ChatGPT) / Gemini / OpenAI 호환 서버
// - 대화 기록은 공급자와 무관한 형태로 보관하고, 요청할 때 각 API 형식으로 바꾼다
// - 응답은 스트리밍(SSE)으로 받고, 도구 호출이 있으면 실행 결과를 돌려주며 반복한다
//
// 대화 기록 형식
//   { role: 'user', text }
//   { role: 'assistant', text, toolCalls: [{ id, name, args }], raw: { provider, data } | null }
//   { role: 'tool', results: [{ id, name, content, isError }] }
// raw 는 그 공급자의 원본 응답(Claude 의 thinking 블록, Gemini 의 thoughtSignature 등)을 그대로 담아
// 같은 공급자로 이어서 물을 때 변형 없이 돌려보낸다. 다른 공급자로 바꾸면 텍스트만 넘긴다.

const PROVIDERS = {
  anthropic: {
    label: 'Claude (Anthropic)',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-opus-5-5',
    models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'],
    keyUrl: 'https://console.anthropic.com/settings/keys',
  },
  openai: {
    label: 'ChatGPT (OpenAI)',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-6.2-sol',
    models: [],
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  gemini: {
    label: 'Gemini (Google)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-3.5-flash',
    models: [],
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  compat: {
    label: 'OpenAI 호환 (Ollama · LM Studio · OpenRouter 등)',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: '',
    models: [],
    keyUrl: '',
  },
};

const MAX_STEPS = 10;

class AiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const trimSlash = (u) => String(u || '').replace(/\/+$/, '');
const baseOf = (provider, cfg) => trimSlash((cfg && cfg.baseUrl) || PROVIDERS[provider].baseUrl);

function abortError() {
  const e = new Error('중단됨');
  e.name = 'AbortError';
  return e;
}

// ---------------------------------------------------------------- HTTP
async function errorFromResponse(res, provider) {
  let body = '';
  try {
    body = await res.text();
  } catch {}
  let msg = '';
  try {
    const j = JSON.parse(body);
    const e = Array.isArray(j) ? j[0] && j[0].error : j.error;
    msg = (e && (e.message || e.type)) || j.message || '';
  } catch {
    msg = body.slice(0, 300);
  }
  const s = res.status;
  const name = PROVIDERS[provider] ? PROVIDERS[provider].label : provider;
  let head;
  if (s === 401 || s === 403) head = `${name}: API 키가 올바르지 않거나 권한이 없어요`;
  else if (s === 404) head = `${name}: 모델이나 주소를 찾을 수 없어요 (모델 이름을 확인하세요)`;
  else if (s === 429) head = `${name}: 요청 한도나 크레딧을 초과했어요. 잠시 뒤 다시 시도하세요`;
  else if (s === 400) head = `${name}: 요청이 거부됐어요`;
  else if (s >= 500) head = `${name}: 서버 오류 (${s}). 잠시 뒤 다시 시도하세요`;
  else head = `${name}: 오류 ${s}`;
  return new AiError(msg ? `${head} — ${msg}` : head, s);
}

async function request(ctx, url, init) {
  let res;
  try {
    res = await ctx.fetch(url, { ...init, signal: ctx.signal });
  } catch (e) {
    if (ctx.signal && ctx.signal.aborted) throw abortError();
    throw new AiError(`연결하지 못했어요 (${url.split('/').slice(0, 3).join('/')}): ${e.message}`);
  }
  if (!res.ok) throw await errorFromResponse(res, ctx.provider);
  return res;
}

// Server-Sent Events 파서 → { event, data }
async function* readSse(res, signal) {
  if (!res.body) throw new AiError('응답 본문이 비어 있어요');
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const parse = (chunk) => {
    let event = 'message';
    const data = [];
    for (const line of chunk.split(/\r?\n/)) {
      if (!line || line.startsWith(':')) continue;
      const i = line.indexOf(':');
      const k = i < 0 ? line : line.slice(0, i);
      let v = i < 0 ? '' : line.slice(i + 1);
      if (v.startsWith(' ')) v = v.slice(1);
      if (k === 'event') event = v;
      else if (k === 'data') data.push(v);
    }
    return data.length ? { event, data: data.join('\n') } : null;
  };
  try {
    for (;;) {
      if (signal && signal.aborted) throw abortError();
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let m;
      while ((m = /\r?\n\r?\n/.exec(buf))) {
        const ev = parse(buf.slice(0, m.index));
        buf = buf.slice(m.index + m[0].length);
        if (ev) yield ev;
      }
    }
    buf += dec.decode();
    const ev = parse(buf);
    if (ev) yield ev;
  } catch (e) {
    if (signal && signal.aborted) throw abortError();
    throw e;
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
}

const parseJson = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};

function parseArgs(str) {
  if (str == null || str === '') return { args: {} };
  const v = typeof str === 'string' ? parseJson(str) : str;
  if (v && typeof v === 'object' && !Array.isArray(v)) return { args: v };
  return { args: {}, invalid: true };
}

// 다른 공급자가 만든 기록은 텍스트로만 넘긴다 (도구 호출·결과는 빼고)
function normalizeHistory(history, provider) {
  const out = [];
  let skipTools = false;
  for (const m of history) {
    if (m.role === 'user') {
      skipTools = false;
      out.push({ role: 'user', text: m.text || '' });
    } else if (m.role === 'assistant') {
      const own = m.raw && m.raw.provider === provider && m.raw.data != null;
      if (own) {
        skipTools = false;
        out.push(m);
      } else {
        skipTools = true;
        const tools = (m.toolCalls || []).map((c) => c.name);
        const text = (m.text || '') + (tools.length ? `\n(사용한 도구: ${tools.join(', ')})` : '');
        if (text.trim()) out.push({ role: 'assistant', text, toolCalls: [], raw: null });
      }
    } else if (m.role === 'tool') {
      if (!skipTools) out.push(m);
    }
  }
  return out;
}

// ================================================================ Claude
const supportsFallback = (model) => /^claude-(opus-5|fable-5|sonnet-5-5|mythos-5)/.test(model || '');

const anthropic = {
  toMessages(history) {
    const msgs = [];
    for (const m of history) {
      if (m.role === 'user') msgs.push({ role: 'user', content: m.text || ' ' });
      else if (m.role === 'assistant') {
        if (m.raw) msgs.push({ role: 'assistant', content: m.raw.data });
        else if (m.text) msgs.push({ role: 'assistant', content: m.text });
      } else if (m.role === 'tool') {
        msgs.push({
          role: 'user',
          content: m.results.map((r) => ({
            type: 'tool_result',
            tool_use_id: r.id,
            content: r.content,
            ...(r.isError ? { is_error: true } : {}),
          })),
        });
      }
    }
    return msgs;
  },

  async turn(ctx) {
    const { cfg, system, tools } = ctx;
    const model = cfg.model || PROVIDERS.anthropic.defaultModel;
    const headers = {
      'content-type': 'application/json',
      'x-api-key': cfg.apiKey || '',
      'anthropic-version': '2023-06-01',
    };
    const body = {
      model,
      max_tokens: 64000,
      system,
      messages: anthropic.toMessages(ctx.history),
      stream: true,
    };
    if (tools.length) {
      body.tools = tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
        eager_input_streaming: true,
      }));
    }
    // 안전 분류기가 거절하면 서버가 다른 모델로 이어서 답하게 한다
    if (supportsFallback(model)) {
      headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
      body.fallbacks = 'default';
    }
    const res = await request(ctx, `${baseOf('anthropic', cfg)}/v1/messages`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });

    const blocks = [];
    let stop = null;
    let text = '';
    try {
      for await (const { data } of readSse(res, ctx.signal)) {
        const ev = parseJson(data);
        if (!ev) continue;
        if (ev.type === 'content_block_start') {
          const b = { ...ev.content_block };
          if (b.type === 'tool_use') {
            b.input = {};
            b._json = '';
            ctx.emit({ type: 'tool-pending', name: b.name });
          }
          blocks[ev.index] = b;
        } else if (ev.type === 'content_block_delta') {
          const b = blocks[ev.index];
          const d = ev.delta || {};
          if (!b) continue;
          if (d.type === 'text_delta') {
            b.text = (b.text || '') + d.text;
            text += d.text;
            ctx.emit({ type: 'text', delta: d.text });
          } else if (d.type === 'input_json_delta') b._json += d.partial_json || '';
          else if (d.type === 'thinking_delta') b.thinking = (b.thinking || '') + d.thinking;
          else if (d.type === 'signature_delta') b.signature = (b.signature || '') + d.signature;
        } else if (ev.type === 'content_block_stop') {
          const b = blocks[ev.index];
          if (b && b.type === 'tool_use') {
            const p = parseArgs(b._json);
            b.input = p.args;
            if (p.invalid) b._invalid = true;
          }
        } else if (ev.type === 'message_delta') {
          if (ev.delta && ev.delta.stop_reason) stop = ev.delta.stop_reason;
        } else if (ev.type === 'error') {
          throw new AiError(`Claude: ${(ev.error && ev.error.message) || '스트림 오류'}`);
        }
      }
    } catch (e) {
      e.partialText = text;
      throw e;
    }
    const toolCalls = [];
    const content = [];
    for (const b of blocks) {
      if (!b) continue;
      if (b.type === 'tool_use') {
        toolCalls.push({ id: b.id, name: b.name, args: b.input, invalid: !!b._invalid });
        delete b._json;
        delete b._invalid;
      }
      content.push(b);
    }
    if (stop === 'refusal') {
      const note = '\n\n(요청이 안전 정책에 따라 거절됐어요)';
      text += note;
      ctx.emit({ type: 'text', delta: note });
      return { text, toolCalls: [], raw: null, stop };
    }
    if (stop === 'max_tokens') {
      const note = '\n\n(답변이 최대 길이에 도달해 잘렸어요)';
      text += note;
      ctx.emit({ type: 'text', delta: note });
    }
    // 잘린 도구 호출은 실행하지 않는다
    const calls = stop === 'max_tokens' ? [] : toolCalls;
    return { text, toolCalls: calls, raw: calls.length === toolCalls.length ? content : null, stop };
  },

  async listModels(ctx) {
    const res = await request(ctx, `${baseOf('anthropic', ctx.cfg)}/v1/models?limit=1000`, {
      headers: { 'x-api-key': ctx.cfg.apiKey || '', 'anthropic-version': '2023-06-01' },
    });
    const j = await res.json();
    return (j.data || []).map((m) => m.id);
  },
};

// ================================================================ OpenAI / 호환
const openaiLike = (provider) => ({
  toMessages(history, system) {
    const msgs = system ? [{ role: 'system', content: system }] : [];
    for (const m of history) {
      if (m.role === 'user') msgs.push({ role: 'user', content: m.text || '' });
      else if (m.role === 'assistant') {
        if (m.raw) msgs.push(m.raw.data);
        else if (m.text) msgs.push({ role: 'assistant', content: m.text });
      } else if (m.role === 'tool') {
        for (const r of m.results) msgs.push({ role: 'tool', tool_call_id: r.id, content: r.content });
      }
    }
    return msgs;
  },

  async turn(ctx) {
    const { cfg, system, tools } = ctx;
    const model = cfg.model || PROVIDERS[provider].defaultModel;
    if (!model) throw new AiError('모델 이름을 입력하세요 (설정 → AI)');
    const body = { model, messages: this.toMessages(ctx.history, system), stream: true };
    if (tools.length) {
      body.tools = tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
    }
    const headers = { 'content-type': 'application/json' };
    if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
    const res = await request(ctx, `${baseOf(provider, cfg)}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    let text = '';
    let stop = null;
    const calls = [];
    try {
      for await (const { data } of readSse(res, ctx.signal)) {
        if (data === '[DONE]') break;
        const ev = parseJson(data);
        if (!ev) continue;
        if (ev.error) throw new AiError(`${PROVIDERS[provider].label}: ${ev.error.message || '스트림 오류'}`);
        const ch = (ev.choices || [])[0];
        if (!ch) continue;
        const d = ch.delta || {};
        if (typeof d.content === 'string' && d.content) {
          text += d.content;
          ctx.emit({ type: 'text', delta: d.content });
        }
        for (const tc of d.tool_calls || []) {
          const i = tc.index != null ? tc.index : calls.length;
          if (!calls[i]) {
            calls[i] = { id: '', name: '', args: '' };
          }
          const c = calls[i];
          if (tc.id) c.id = tc.id;
          if (tc.function && tc.function.name) {
            if (!c.name) ctx.emit({ type: 'tool-pending', name: tc.function.name });
            c.name += tc.function.name;
          }
          if (tc.function && tc.function.arguments) c.args += tc.function.arguments;
        }
        if (ch.finish_reason) stop = ch.finish_reason;
      }
    } catch (e) {
      e.partialText = text;
      throw e;
    }
    const list = calls.filter(Boolean).map((c, i) => {
      const p = parseArgs(c.args);
      return { id: c.id || `call_${Date.now()}_${i}`, name: c.name, args: p.args, invalid: !!p.invalid, rawArgs: c.args || '{}' };
    });
    if (stop === 'length') {
      const note = '\n\n(답변이 최대 길이에 도달해 잘렸어요)';
      text += note;
      ctx.emit({ type: 'text', delta: note });
      return { text, toolCalls: [], raw: null, stop };
    }
    const msg = { role: 'assistant', content: text || null };
    if (list.length) {
      msg.tool_calls = list.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.rawArgs } }));
    }
    return { text, toolCalls: list.map(({ rawArgs, ...c }) => c), raw: msg, stop };
  },

  async listModels(ctx) {
    const headers = {};
    if (ctx.cfg.apiKey) headers.authorization = `Bearer ${ctx.cfg.apiKey}`;
    const res = await request(ctx, `${baseOf(provider, ctx.cfg)}/models`, { headers });
    const j = await res.json();
    let ids = (j.data || j.models || []).map((m) => m.id || m.name).filter(Boolean);
    if (provider === 'openai') {
      ids = ids.filter((id) => !/(embedding|tts|whisper|dall-e|image|audio|realtime|moderation|transcribe|search|davinci|babbage)/i.test(id));
    }
    return ids;
  },
});

// ================================================================ Gemini
const gemini = {
  toContents(history) {
    const out = [];
    const push = (role, parts) => {
      if (!parts.length) return;
      const last = out[out.length - 1];
      if (last && last.role === role) last.parts.push(...parts);
      else out.push({ role, parts: [...parts] });
    };
    for (const m of history) {
      if (m.role === 'user') push('user', [{ text: m.text || ' ' }]);
      else if (m.role === 'assistant') {
        if (m.raw) push('model', m.raw.data);
        else if (m.text) push('model', [{ text: m.text }]);
      } else if (m.role === 'tool') {
        push(
          'user',
          m.results.map((r) => ({
            functionResponse: {
              ...(r.callId ? { id: r.callId } : {}),
              name: r.name,
              response: r.isError ? { error: r.content } : { result: r.content },
            },
          }))
        );
      }
    }
    return out;
  },

  async turn(ctx) {
    const { cfg, system, tools } = ctx;
    const model = (cfg.model || PROVIDERS.gemini.defaultModel).replace(/^models\//, '');
    const body = { contents: gemini.toContents(ctx.history) };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (tools.length) {
      body.tools = [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }];
    }
    const url = `${baseOf('gemini', cfg)}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    const res = await request(ctx, url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.apiKey || '' },
      body: JSON.stringify(body),
    });
    let text = '';
    let stop = null;
    const parts = [];
    const calls = [];
    try {
      for await (const { data } of readSse(res, ctx.signal)) {
        const ev = parseJson(data);
        if (!ev) continue;
        if (ev.error) throw new AiError(`Gemini: ${ev.error.message || '스트림 오류'}`);
        if (ev.promptFeedback && ev.promptFeedback.blockReason) {
          throw new AiError(`Gemini: 요청이 차단됐어요 (${ev.promptFeedback.blockReason})`);
        }
        const cand = (ev.candidates || [])[0];
        if (!cand) continue;
        for (const p of (cand.content && cand.content.parts) || []) {
          if (p.functionCall) {
            const i = calls.length;
            calls.push({
              id: `g${Date.now().toString(36)}_${i}`,
              callId: p.functionCall.id || null,
              name: p.functionCall.name,
              args: p.functionCall.args || {},
            });
            ctx.emit({ type: 'tool-pending', name: p.functionCall.name });
            parts.push(p);
          } else if (typeof p.text === 'string') {
            if (!p.thought) {
              text += p.text;
              ctx.emit({ type: 'text', delta: p.text });
            }
            const last = parts[parts.length - 1];
            // 서명이 없는 일반 텍스트 조각은 하나로 합쳐 보관
            if (last && typeof last.text === 'string' && !last.functionCall && !last.thought && !p.thought && !last.thoughtSignature && !p.thoughtSignature) {
              last.text += p.text;
            } else parts.push({ ...p });
          } else {
            parts.push(p);
          }
        }
        if (cand.finishReason) stop = cand.finishReason;
      }
    } catch (e) {
      e.partialText = text;
      throw e;
    }
    if (stop && !['STOP', 'MAX_TOKENS', 'FINISH_REASON_UNSPECIFIED'].includes(stop) && !calls.length && !text) {
      throw new AiError(`Gemini: 응답이 중단됐어요 (${stop})`);
    }
    if (stop === 'MAX_TOKENS') {
      const note = '\n\n(답변이 최대 길이에 도달해 잘렸어요)';
      text += note;
      ctx.emit({ type: 'text', delta: note });
      return { text, toolCalls: [], raw: null, stop };
    }
    return { text, toolCalls: calls, raw: parts.length ? parts : null, stop };
  },

  async listModels(ctx) {
    const res = await request(ctx, `${baseOf('gemini', ctx.cfg)}/models?pageSize=1000`, {
      headers: { 'x-goog-api-key': ctx.cfg.apiKey || '' },
    });
    const j = await res.json();
    return (j.models || [])
      .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter(Boolean);
  },
};

const ADAPTERS = {
  anthropic,
  openai: openaiLike('openai'),
  compat: openaiLike('compat'),
  gemini,
};

// ================================================================ 에이전트 루프
/**
 * @param {object} o
 * @param {'anthropic'|'openai'|'gemini'|'compat'} o.provider
 * @param {{apiKey, model, baseUrl}} o.cfg
 * @param {string} o.system
 * @param {Array} o.history   지금까지의 대화 (마지막은 새 사용자 메시지)
 * @param {Array} o.tools     [{ name, description, parameters(JSON Schema) }]
 * @param {(name, args) => Promise<any>} o.execTool
 * @param {(ev) => void} o.onEvent
 * @param {AbortSignal} o.signal
 * @param {Function} o.fetch
 * @returns {Promise<{ added: Array, stop: string }>} 대화에 새로 붙일 메시지들
 */
async function runAgent(o) {
  const adapter = ADAPTERS[o.provider];
  if (!adapter) throw new AiError(`알 수 없는 AI 공급자: ${o.provider}`);
  const cfg = o.cfg || {};
  if (o.provider !== 'compat' && !cfg.apiKey) throw new AiError(`${PROVIDERS[o.provider].label} API 키를 설정에서 입력하세요`);
  const emit = (ev) => {
    try {
      o.onEvent && o.onEvent(ev);
    } catch {}
  };
  const base = normalizeHistory(o.history || [], o.provider);
  const added = [];
  const maxSteps = o.maxSteps || MAX_STEPS;
  for (let step = 0; step < maxSteps; step++) {
    if (o.signal && o.signal.aborted) return { added, stop: 'aborted' };
    let turn;
    try {
      turn = await adapter.turn({
        provider: o.provider,
        cfg,
        system: o.system || '',
        tools: o.tools || [],
        history: [...base, ...added],
        emit,
        signal: o.signal,
        fetch: o.fetch,
      });
    } catch (e) {
      if (e.name === 'AbortError') {
        const t = (e.partialText || '').trim();
        if (t) added.push({ role: 'assistant', text: e.partialText + ' …(중단됨)', toolCalls: [], raw: null });
        return { added, stop: 'aborted' };
      }
      e.added = added;
      throw e;
    }
    added.push({
      role: 'assistant',
      text: turn.text,
      toolCalls: turn.toolCalls.map(({ id, name, args }) => ({ id, name, args })),
      raw: turn.raw != null ? { provider: o.provider, data: turn.raw } : null,
    });
    if (!turn.toolCalls.length || turn.raw == null) return { added, stop: turn.stop || 'end' };

    const results = [];
    for (const c of turn.toolCalls) {
      if (o.signal && o.signal.aborted) {
        results.push({ id: c.id, callId: c.callId, name: c.name, content: '사용자가 중단했습니다.', isError: true });
        continue;
      }
      emit({ type: 'tool-start', id: c.id, name: c.name, args: c.args });
      let content;
      let isError = false;
      try {
        if (c.invalid) throw new Error('도구 인자가 올바른 JSON 객체가 아닙니다. 다시 시도하세요.');
        const r = await o.execTool(c.name, c.args);
        content = typeof r === 'string' ? r : JSON.stringify(r);
      } catch (e) {
        isError = true;
        content = `오류: ${e.message || e}`;
      }
      if (!content) content = '(결과 없음)';
      emit({ type: 'tool-end', id: c.id, name: c.name, isError, preview: content.slice(0, 300) });
      results.push({ id: c.id, callId: c.callId, name: c.name, content, isError });
    }
    added.push({ role: 'tool', results });
    if (o.signal && o.signal.aborted) return { added, stop: 'aborted' };
  }
  const note = `\n\n(도구를 ${maxSteps}번 넘게 사용해서 멈췄어요. 이어서 하려면 "계속"이라고 보내세요)`;
  emit({ type: 'text', delta: note });
  added.push({ role: 'assistant', text: note.trim(), toolCalls: [], raw: null });
  return { added, stop: 'max_steps' };
}

async function listModels({ provider, cfg, fetch, signal }) {
  const adapter = ADAPTERS[provider];
  if (!adapter) throw new AiError(`알 수 없는 AI 공급자: ${provider}`);
  if (provider !== 'compat' && !(cfg && cfg.apiKey)) throw new AiError('먼저 API 키를 입력하세요');
  const ids = await adapter.listModels({ provider, cfg: cfg || {}, fetch, signal });
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

module.exports = { PROVIDERS, runAgent, listModels, normalizeHistory, readSse, AiError };
