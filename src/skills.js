// Skills: know-how an owner gives an agent, each a short document the agent opens only when a job calls for it.
//
// A skill is written the way the open SKILL.md format writes one (agentskills.io, the format Hermes Agent and Claude
// use): a name, a sentence saying when to use it, and a body of instructions in Markdown. An owner adds one by its
// three parts or by pasting a whole SKILL.md, through the same signed change as any other edit (src/revise.js), so
// every version of an agent's skills is public and signed like the rest of its spec.
//
// In a run the agent is told each skill's name and when to use it, and reads a body with the read_skill tool. That
// keeps a run's cost down: a skill that is not needed is never paid for.
export const MAX_SKILLS = 6, SKILL_CHARS = 8_000, SKILL_READS = 3;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const tidy = (s, n) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, n);
const oneLine = (s, n) => tidy(s, n * 2).replace(/\s+/g, ' ').slice(0, n);
// A skill's name: lower-case letters, digits and hyphens, as the format asks.
export const skillName = (s) => String(s ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-{2,}/g, '-').replace(/^-|-$/g, '').slice(0, 40);

// A pasted SKILL.md: the lines between the first two "---" give the name and description, the rest is the body.
export function parseSkill(text) {
  const t = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  const m = t.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { name: '', description: '', body: t };
  const field = (k) => { const f = m[1].match(new RegExp('^' + k + ':[ \\t]*(.*(?:\\n[ \\t]+.*)*)', 'mi')); return f ? f[1].replace(/\n[ \t]+/g, ' ').replace(/^[>|][+-]?\s*/, '').replace(/^(["'])(.*)\1$/, '$2').trim() : ''; };
  return { name: field('name'), description: field('description'), body: m[2].trim() };
}

// The skills as they are kept in an agent's spec. Throws with a plain reason for the owner.
export function buildSkills(list) {
  if (!Array.isArray(list)) throw fail('Skills must be a list.');
  if (list.length > MAX_SKILLS) throw fail(`An agent can have at most ${MAX_SKILLS} skills.`);
  const out = [];
  for (const raw of list) {
    const src = typeof raw === 'string' ? parseSkill(raw) : raw?.text != null ? { ...parseSkill(raw.text), ...(raw.name ? { name: raw.name } : {}), ...(raw.description ? { description: raw.description } : {}) } : raw || {};
    const name = skillName(src.name), description = oneLine(src.description, 300), body = tidy(src.body, SKILL_CHARS + 1);
    if (name.length < 2) throw fail('Each skill needs a name of at least two letters or digits.');
    if (name === 'read-skill' || out.some((s) => s.name === name)) throw fail(`Two skills cannot share the name "${name}".`);
    if (description.length < 10) throw fail(`Say in a sentence when the agent should use the skill "${name}".`);
    if (body.length < 40) throw fail(`The skill "${name}" needs at least 40 characters of instructions.`);
    if (body.length > SKILL_CHARS) throw fail(`The skill "${name}" is longer than ${SKILL_CHARS.toLocaleString('en-US')} characters. Shorten it or split it in two.`);
    out.push({ name, description, body });
  }
  return out;
}

// What a run is told about its skills, and the tool that opens one.
export const skillsNote = (skills) => (skills?.length ? '\n\nYour owner gave you skills: know-how for particular kinds of work. Before you start, open any skill whose description fits this job with read_skill and follow it; it is part of your instructions. Do not open one the job does not need.\n' + skills.map((s) => `- ${s.name}: ${s.description}`).join('\n') : '');
export const skillTool = (skills) => ({ type: 'function', function: { name: 'read_skill', description: 'Open one of your skills and read its instructions. Use it before starting work that a skill covers.', parameters: { type: 'object', properties: { name: { type: 'string', enum: skills.map((s) => s.name) } }, required: ['name'] } } });
