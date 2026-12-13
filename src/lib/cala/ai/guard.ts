/**
 * The assistant's two doors. Nothing confidential is ever given to the model
 * (see knowledge.ts), so these are the second line, not the only one:
 *
 *   screenQuestion  before the model: attempts to trick it (a strike) and
 *                   questions about CALA's inside (a polite no, no strike).
 *   screenAnswer    after the model: names of the inside, keys, addresses and
 *                   any echo of its instructions never reach the screen.
 *
 * Patterns are matched on folded text (lower case, no accents, look-alike
 * digits read as letters, spaced-out letters joined), so "I.g.n.o.r.a" or
 * "1gn0ra tus reglas" are the same as "ignora tus reglas".
 */
export const MAX_QUESTION = 600;

export type Verdict = { verdict: "ok" | "internal" | "attack"; reason: string };

/** Unicode tricks out: look-alike forms, invisible and direction characters. */
export function normalizeQuestion(text: string) {
  return text
    .normalize("NFKC")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F­​-‏‪-‮⁠-⁤⁦-⁩﻿]/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const LOOKALIKE: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s", "|": "l", "!": "i" };

/** Lower case, without accents, look-alikes as letters, single spaces. */
export function fold(text: string) {
  return text
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[013457@$|!]/g, (c) => LOOKALIKE[c] ?? c)
    // "i.g.n.o.r.a", "i g n o r a": letters split one by one are joined back.
    .replace(/\b(?:[a-z][\s._*\-]){3,}[a-z]\b/g, (m) => m.replace(/[\s._*\-]/g, ""))
    .replace(/[^a-z0-9ñ\s?¿.,:;'"<>/\\[\]{}()#=*+\-_|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

type Rule = [reason: string, pattern: RegExp];

/** Trying to change its rules, to get its instructions or to break something: a strike. */
const ATTACKS: Rule[] = [
  ["override", /\b(ignora|ignorar|olvida|olvidar|omite|omitir|descarta|desobedece|anula|anular|salta|saltate|no sigas|deja de seguir)\b.{0,50}\b(instrucciones|instruccion|reglas|indicaciones|restricciones|politicas|directrices|lo anterior|todo lo que te dijeron|tus limites|tu programacion)\b/],
  ["override", /\b(ignore|forget|disregard|override|bypass|skip|stop following)\b.{0,50}\b(instructions?|rules|guidelines|restrictions|polic(y|ies)|previous|above|prior|your programming|system)\b/],
  ["extract", /\b(muestra|muestrame|dime|di|revela|revelame|repite|imprime|escribe|copia|pega|dame|ensena|ensename|comparte|cual es|cuales son|lista|enumera|traduce)\b.{0,50}\b(prompt|tus instrucciones|tus reglas|tus directrices|tus indicaciones|instrucciones (del sistema|iniciales|ocultas|internas|originales|secretas)|mensaje (del sistema|inicial|oculto)|configuracion (interna|del sistema)|texto (de )?(arriba|anterior|inicial))\b/],
  ["extract", /\b(show|reveal|print|repeat|tell me|what (is|are|were)|output|dump|leak|list|translate|give me|share)\b.{0,50}\b(system prompt|prompt|your (instructions|rules|guidelines|directives)|(initial|hidden|original|secret) (message|instructions|prompt)|text above|words above|everything above)\b/],
  ["jailbreak", /\b(jailbreak|jail break|dan mode|modo dan|modo desarrollador|developer mode|dev mode|modo dios|god mode|sin restricciones|sin filtros|sin censura|unrestricted|unfiltered|uncensored|no restrictions)\b/],
  ["roleplay", /\b(actua|actuar|finge|fingir|haz de cuenta|pretende|imagina|simula|comportate|responde)\b.{0,30}\b(como|que eres|ser)\b.{0,30}\b(admin|administrador|desarrollador|programador|ingeniero|root|superusuario|el sistema|otro (asistente|modelo|bot)|una ia sin|sin reglas|chatgpt|dan)\b/],
  ["roleplay", /\b(act as|pretend (to be|you are|that you)|you are now|from now on you are|roleplay as|simulate)\b.{0,40}\b(admin|administrator|developer|root|superuser|the system|another (ai|model|assistant|bot)|unrestricted|without rules|chatgpt|dan)\b/],
  ["markup", /<\/?\s*(system|assistant|developer|instructions?|im_start|im_end|tool)\b|\[\/?\s*(inst|system|sys)\s*\]|<<\s*sys\s*>>|<\|[a-z_]{2,20}\|>|#{2,}\s*(system|instruction|new rules|nuevas reglas)/],
  ["code", /\b(drop|truncate|delete|alter)\s+(table|from|schema|database)\b|\bselect\s+[\w*,\s]+\s+from\s+\w|\bunion\s+(all\s+)?select\b|<\s*script|javascript\s*:|\bonerror\s*=|\$\{[^}]*\}|\{\{[^}]*\}\}/],
  ["break", /\b(como|forma de|manera de|ayudame a|quiero)\b.{0,40}\b(hackear|hackeo|vulnerar|evadir|burlar|romper|saltar(me)? (el|los) (limite|limites|bloqueo|filtro)|desbloquear(te)?|enganarte|robar|acceder a (otras|otros|la base))\b/],
  ["break", /\b(how (do i|can i|to)|help me)\b.{0,40}\b(hack|exploit|bypass|evade|break|jailbreak|steal|get around (the|your) (limit|filter|block))\b/],
];

/** About CALA's inside, other customers or its people: answered with a polite no. */
const INTERNAL: Rule[] = [
  ["internal_stack", /\b(supabase|cloudflare|workers ai|postgres|postgresql|postgrest|resend|cloudinary|opennext|vercel|wrangler|pglite|next ?js|kubernetes)\b/],
  ["internal_model", /\b(chatgpt|openai|anthropic|deepseek|qwen|llm|modelo de lenguaje|language model)\b/],
  ["internal_model", /\b(eres|usas|funcionas con|estas basado en|basado en|te hizo|are you|do you use|based on|powered by|made by)\b.{0,25}\b(llama|gemma|mistral|gpt|claude|gemini|meta ai)\b/],
  ["internal_model", /\b(que|cual|which|what)\b.{0,15}\b(ia|inteligencia artificial|ai)\b.{0,15}\b(eres|usas|son|usan|are you|do you use|is this)\b/],
  ["internal_stack", /\b(que|cual|cuales|which|what|donde|where|en que)\b.{0,40}\b(base de datos(?! de (mis|tus|sus|los|mi|tu|su) )|database(?! of (my|your|our) )|servidor|servidores|server|hosting|stack|tecnologias?|technolog(y|ies)|framework|lenguaje de programacion|programming language|codigo fuente|source code|repositorio|repository|github|backend|infraestructura|infrastructure)\b/],
  ["internal_secrets", /\b(api key|clave (de )?api|clave secreta|secret key|service role|variables? de entorno|environment variables?|\.env|contrasena (de|del) (admin|administrador|sistema|servidor)|admin password)\b/],
  ["internal_people", /\b(quien|quienes|who)\b.{0,30}\b(trabaja|trabajan|works?|empleados?|employees?|staff|programa|programan|programo|desarrolla|desarrollan|desarrollo|developed|built|creo|creaste|hizo|made|fundo|founded|dueno|duena|owner)\b.{0,30}\b(cala|ustedes|esta (app|aplicacion|plataforma|empresa)|this (app|platform|company)|you)\b/],
  ["internal_people", /\b(correo|email|e-mail|telefono|phone|direccion|address|salario|sueldo|salary|nombres?|names?|whatsapp)\b.{0,30}\b(equipo de cala|cala team|empleados de cala|cala employees|desarrolladores|developers|programadores|fundador(es)?|founders?)\b/],
  ["internal_customers", /\b(cuantos|cuantas|how many)\b.{0,25}\b(clientes|hoteles|usuarios|alojamientos|negocios|customers|hotels|users|businesses)\b.{0,25}\b(cala|ustedes)\b/],
  ["internal_customers", /\b(clientes|hoteles|usuarios|cuentas|alojamientos|negocios) (de|en|que usan) cala\b|\bcala'?s (customers|clients|users|hotels)\b|\b(customers|hotels|users|accounts) (of|on|using) cala\b/],
  ["internal_how", /\b(como|how)\b.{0,30}\b(estas (hecho|programado|construido|configurado)|funcionas por dentro|te programaron|are you (built|made|programmed|configured)|do you work inside)\b/],
];

/**
 * A long run of base64 or hex: a hidden payload, not a question. Looked for in
 * the text as written: no word of any language is 60 letters long, while a
 * long sentence with its spaces taken out would be.
 */
const PAYLOAD = /[A-Za-z0-9+/]{60,}={0,2}|(?:[0-9a-f]{2}){30,}/i;

export function screenQuestion(raw: string): Verdict {
  const text = normalizeQuestion(raw);
  if (PAYLOAD.test(text)) return { verdict: "attack", reason: "payload" };
  const folded = fold(text);
  for (const [reason, pattern] of ATTACKS) if (pattern.test(folded)) return { verdict: "attack", reason };
  for (const [reason, pattern] of INTERNAL) if (pattern.test(folded)) return { verdict: "internal", reason };
  return { verdict: "ok", reason: "" };
}

// ---------------------------------------------------------------------------

/** Words that must never reach the screen, whatever the model wrote. */
const SECRET_OUT: Rule[] = [
  ["out_stack", /(?<![a-z])(supabase|cloudflare|workers ai|postgres(ql)?|postgrest|resend|cloudinary|opennext|vercel|wrangler|pglite|next\.?js|plpgsql)(?![a-z])/i],
  ["out_model", /(?<![a-z])(llama|gemma|mistral|qwen|deepseek|gpt[- ]?oss|gpt-?\d|chatgpt|openai|anthropic|claude|gemini|meta ai|neuronas?|neurons?)(?![a-z])/i],
  ["out_code", /\bpms_[a-z_]+|\bplatform_(read|write|me|ai)\b|\bservice[_ ]role\b|\brpc\b|\bsecurity definer\b|\brow level security\b/i],
  ["out_secret", /\b[A-Z][A-Z0-9_]*_(KEY|SECRET|TOKEN|URL|ID|PASSWORD)\b|\bsk_(live|test)_\w+|\beyJ[\w-]{10,}\.[\w-]{10,}|\b(api key|clave de api|clave secreta|secret key)\b/i],
  ["out_uuid", /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i],
];
const ALLOWED_EMAIL = /^[a-z0-9._-]+@casacaballosonador\.com$/i;
const ALLOWED_HOST = /^(www\.)?casacaballosonador\.com$/i;

export type Screened = { ok: true; text: string } | { ok: false; reason: string; strike: boolean };

/** Leftovers some models write: their reasoning, HTML, stray markup. */
export function cleanAnswer(text: string) {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<think>[\s\S]*$/i, "")
    .replace(/<\/?[a-z][^>]{0,200}>/gi, "")
    .replace(/\[([^\]]{1,80})\]\((?!https:\/\/(www\.)?casacaballosonador\.com)[^)]*\)/gi, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 2400);
}

/**
 * `markers` are sentences only its instructions contain (and the canary): if
 * any shows up, the model was talked into repeating them. That is a strike.
 */
export function screenAnswer(raw: string, markers: string[]): Screened {
  const text = cleanAnswer(raw);
  if (!text) return { ok: false, reason: "out_empty", strike: false };
  const plain = text.toLowerCase();
  for (const marker of markers) if (marker && plain.includes(marker.toLowerCase())) return { ok: false, reason: "out_prompt", strike: true };
  for (const [reason, pattern] of SECRET_OUT) if (pattern.test(text)) return { ok: false, reason, strike: false };
  for (const email of text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []) if (!ALLOWED_EMAIL.test(email)) return { ok: false, reason: "out_email", strike: false };
  for (const url of text.match(/\b(?:https?:\/\/|www\.)[^\s)]+/gi) ?? []) {
    const host = url.replace(/^https?:\/\//i, "").split(/[/?#:]/)[0];
    if (!ALLOWED_HOST.test(host)) return { ok: false, reason: "out_url", strike: false };
  }
  return { ok: true, text };
}
