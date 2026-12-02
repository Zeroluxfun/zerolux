// An owner takes one lesson off their agent (src/learn.js keeps and reads them). Lessons are written by the agent
// itself, so the owner's only say over a single one is to remove it. Like every owner change it is a signed message,
// not a transaction:
//
//   POST /api/agents/:id/lessons/:lesson/forget  {"prepare": true}          -> {time, message, text}
//   POST /api/agents/:id/lessons/:lesson/forget  {"time", "signature"}      -> the lesson is gone
import { json, readJson } from './line.js';
import { reader, walletAbi } from './chain.js';
import { timeOk } from './profile.js';
import { signedBy } from './shelf.js';

export const forgetLessonMessage = ({ agent, lesson, time }) => `Zero Lux: forget one lesson\nAgent: ${agent}\nLesson: ${lesson}\nTime: ${time}`;

export const forgetMessage = forgetLessonMessage;
export const forgetSkillMessage = ({ agent, lesson, time }) => `Zero Lux: remove one skill an agent wrote for itself\nAgent: ${agent}\nSkill: ${lesson}\nTime: ${time}`;

// `kind` is 'lessons' or 'own-skills' (src/ownskills.js): the same signed step takes away either.
export async function forgetLesson(request, env, a, lessonId, kind = 'lessons') {
  const body = (await readJson(request)) || {}, lesson = Number(lessonId), skill = kind === 'own-skills', words = skill ? forgetSkillMessage : forgetLessonMessage;
  const row = await env.DB.prepare(skill ? 'SELECT id, name AS text FROM own_skills WHERE id = ? AND agent_id = ?' : 'SELECT id, text FROM lessons WHERE id = ? AND agent_id = ?').bind(lesson, a.id).first().catch(() => null);
  if (!row) return json({ error: skill ? 'This agent keeps no skill with that number.' : 'This agent keeps no lesson with that number.' }, 404);
  if (body.prepare === true) { const time = new Date().toISOString(); return json({ ok: true, time, text: row.text, message: words({ agent: a.id, lesson, time }) }); }
  if (!timeOk(body.time)) return json({ error: 'That signature is too old. Press the button again.' }, 400);
  const signature = String(body.signature || '');
  if (!/^0x[0-9a-fA-F]{130,4000}$/.test(signature)) return json({ error: 'The signature is missing.' }, 400);
  let owner;
  try { owner = await reader(env).readContract({ address: a.wallet, abi: walletAbi, functionName: 'owner' }); }
  catch { return json({ error: 'The chain is not answering. Nothing was changed: try again in a minute.' }, 502); }
  if (!(await signedBy(env, owner, words({ agent: a.id, lesson, time: body.time }), signature))) return json({ error: 'That was not signed by the wallet that owns this agent (' + owner.slice(0, 6) + '…' + owner.slice(-4) + ').' }, 403);
  await env.DB.prepare(skill ? 'DELETE FROM own_skills WHERE id = ? AND agent_id = ?' : 'DELETE FROM lessons WHERE id = ? AND agent_id = ?').bind(lesson, a.id).run();
  return json({ ok: true, agent: a.id, forgot: lesson });
}
