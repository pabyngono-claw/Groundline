// Workers AI helpers: speech to text, and text to structured JSON. Every caller handles env.AI being absent
// (local tests, or a server without the AI binding) by answering 503 with a plain explanation.
import { HttpError } from './http.js';

export const TEXT_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
export const SPEECH_MODEL = '@cf/openai/whisper-large-v3-turbo';

export function needAi(env, what) {
  if (!env.AI && !env.TEST_FAKE_AI) throw new HttpError(503, `${what} is not switched on for this server yet.`);
}
// Local tests run without Workers AI. With TEST_FAKE_AI set (only by test/run.js), answers are canned
// so the routes around the AI can be tested. Never set it on a real server.
const fake = (env) => !env.AI && env.TEST_FAKE_AI === '1';

function base64(buf) {
  const bytes = new Uint8Array(buf); let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function transcribe(env, buf) {
  needAi(env, 'Voice to text');
  if (fake(env)) return `Fake transcript of ${buf.byteLength} bytes. Poured the east slab with 5 guys.`;
  let r;
  try { r = await env.AI.run(env.SPEECH_MODEL || SPEECH_MODEL, { audio: base64(buf), vad_filter: true }); }
  catch (e) { console.error('transcribe', e); throw new HttpError(502, "Couldn't turn the recording into text. Try again, or type instead."); }
  return String(r?.text || '').trim();
}

// Ask the text model for JSON matching `schema`. Returns the parsed object.
export async function askJson(env, system, user, schema, maxTokens = 1200) {
  needAi(env, 'AI writing');
  if (fake(env)) return { fake: true, system, user };
  let r;
  try {
    r = await env.AI.run(env.TEXT_MODEL || TEXT_MODEL, {
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      response_format: { type: 'json_schema', json_schema: schema }, max_tokens: maxTokens, temperature: 0.2,
    });
  } catch (e) { console.error('askJson', e); throw new HttpError(502, "The AI couldn't write this right now. Try again in a minute."); }
  const out = r?.response ?? r;
  if (out && typeof out === 'object') return out;
  try { return JSON.parse(String(out).replace(/^```(?:json)?|```$/g, '').trim()); }
  catch { throw new HttpError(502, "The AI's answer couldn't be read. Try again."); }
}
