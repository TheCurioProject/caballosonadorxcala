import type { CalendarProvider } from "./ical-feed";
import { otaGuestMessage, tidyLines } from "./ota-text";

export type MailKind = "message" | "forwarding" | "bounce" | "other";
export interface ParsedMail {
  kind: MailKind;
  provider: CalendarProvider | null;
  replyTo: string | null;
  guestName: string | null;
  externalCode: string | null;
  /** Link that opens this conversation inside the OTA. */
  threadUrl: string | null;
  subject: string;
  body: string;
  summary: string;
  bounceId?: string;
  bounceMessageId?: string;
  /** Guest name an OTA e-mail ties to one booking code (see guestNotice). */
  guestNotice?: GuestNotice | null;
}
export interface GuestNotice {
  provider: "airbnb";
  code: string;
  name: string;
  /** 2: the booking confirmation names the guest. 1: the guest's own message header. */
  rank: 1 | 2;
}
export interface IncomingMail {
  from: string;
  subject: string;
  text: string | null;
  html: string | null;
  replyTo: string[] | null;
  headers?: Record<string, string> | null;
}

// Whole domains only: "airbnb.otra-cosa.com" and "miexpediapartnercentral.com" are
// not the OTA, and replies to guests must never leave for an address like those.
const providerDomains: [RegExp, CalendarProvider][] = [
  [/(^|\.)airbnb\.(com|cat|[a-z]{2}|com?\.[a-z]{2})$/, "airbnb"],
  [/(^|\.)booking\.com$/, "booking"],
  [/(^|\.)(vrbo|homeaway)\.com$/, "vrbo"],
  [/(^|\.)(expedia|expediamail|expediapartnercentral|hotels)\.com$/, "expedia"],
];
const relayDomains: [RegExp, CalendarProvider][] = [
  [/^(?:[a-z0-9-]+\.)?reply\.airbnb\.com$/, "airbnb"],
  [/^(mchat|guest|property)\.booking\.com$/, "booking"],
  [/^messages\.(homeaway|vrbo)\.com$/, "vrbo"],
  [/^(?:[a-z0-9-]+\.)*expediapartnercentral\.com$|^m\.expediamail\.com$/, "expedia"],
];

function mailboxDomain(value: string) {
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@([a-z0-9.-]+)$/.exec(address(value))?.[1] ?? "";
}

export function isRelayAddress(value: string, provider?: CalendarProvider | null) {
  const domain = mailboxDomain(value);
  return relayDomains.some(([re, ota]) => (provider === undefined || provider === ota) && re.test(domain));
}

/** Without <style> and <script> blocks, in one pass whatever the e-mail looks like. */
function withoutBlocks(html: string) {
  let out = "";
  const open = /<(style|script)\b/gi;
  for (let at = 0; ; ) {
    open.lastIndex = at;
    const start = open.exec(html);
    if (!start) return out + html.slice(at);
    out += html.slice(at, start.index);
    const close = new RegExp(`</${start[1]}\\s{0,20}>`, "gi");
    close.lastIndex = start.index;
    const end = close.exec(html);
    if (!end) return out;
    at = end.index + end[0].length;
  }
}

export function htmlToText(html: string) {
  return withoutBlocks(html.slice(0, 500_000))
    .replace(/[ \t]{2,}/g, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|h\d|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const address = (value: string) =>
  (/<([^>]+)>/.exec(value)?.[1] ?? value).trim().toLowerCase();
const displayName = (value: string) =>
  (/^\s*"?([^"<]+?)"?\s*</.exec(value)?.[1] ?? "").trim();

function detectProvider(value: string): CalendarProvider | null {
  const domain = mailboxDomain(value);
  return providerDomains.find(([re]) => re.test(domain))?.[1] ?? null;
}

function guestFrom(fromName: string, subject: string): string | null {
  const via = /^(.+?)\s*(?:\(|-)?\s*(?:via|vía|through|a través de)\s+(airbnb|booking\.com|vrbo|expedia)\)?$/i.exec(fromName);
  if (via) return via[1].trim();
  const patterns = [
    /(?:message|mensaje|consulta|inquiry|pregunta) (?:from|de) ([^,:|–-]+?)(?:\s+(?:about|sobre|para|for)\b|[,:|–-]|$)/i,
    /^(?:re:\s*)?([^,:|]+?) (?:sent you a message|te envió un mensaje|te ha enviado un mensaje|has sent you a message)/i,
    /(?:reservation|reserva|booking) (?:for|de|con) ([^,:|–-]+?)(?:\s+(?:at|en)\b|[,:|–-]|$)/i,
  ];
  for (const re of patterns) {
    const m = re.exec(subject);
    if (m && m[1].length <= 60 && !/airbnb|booking|vrbo|expedia/i.test(m[1])) return m[1].trim();
  }
  if (fromName && !/airbnb|booking|vrbo|expedia|homeaway|noreply|no-reply/i.test(fromName)) return fromName;
  return null;
}

const confirmedSubject = [
  // «Reservation confirmed - Ana García arrives Dec 12», «New booking confirmed! Ana arrives…»
  /\b(?:reservation|booking)\s+confirmed\s*[!:–—-]?\s*(.+?)\s+arrives\b/i,
  // «Reserva confirmada: Ana García llega el 12 dic.», «Reservación confirmada - Ana llega…»
  /\breserv(?:a|ación)\s+confirmada\s*[!:–—-]?\s*(.+?)\s+llega(?:rá)?(?![\p{L}])/iu,
  // «Reserva confirmada - Ana chega em…»
  /\breserva\s+confirmada\s*[!:–—-]?\s*(.+?)\s+chega\b/i,
];
function cleanGuest(value: string | null | undefined) {
  const name = value?.replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim();
  if (!name || name.length < 2 || name.length > 120) return null;
  if (!/^[\p{L}\p{M}][\p{L}\p{M} .'’\p{Pd}]*$/u.test(name)) return null;
  if (/\b(?:airbnb|booking|vrbo|expedia|guest|hu[eé]sped|host|anfitri[oó]n|reserva|reservation|confirmad[ao]|confirmed)\b/i.test(name)) return null;
  return name;
}
/**
 * Name and booking code from a genuine Airbnb e-mail, for the calendar. Only
 * with exactly one «HM…» code in the e-mail, and only from places where
 * Airbnb itself writes the guest: the confirmation subject (rank 2) or the
 * header of the guest's message (rank 1). The From name is never used: a
 * forwarded e-mail would carry the host's own name there.
 */
export function guestNotice(provider: CalendarProvider | null, subject: string, text: string, messageName: string | null): GuestNotice | null {
  if (provider !== "airbnb") return null;
  const codes = new Set(`${subject}\n${text}`.match(/(?<![A-Z0-9])HM[A-Z0-9]{8}(?![A-Z0-9])/g) ?? []);
  if (codes.size !== 1) return null;
  const code = [...codes][0];
  const plainSubject = subject.replace(/^(?:\s*(?:re|fwd?|rv|reenv(?:iar)?|tr)\s*:\s*)+/i, "");
  for (const re of confirmedSubject) {
    const name = cleanGuest(re.exec(plainSubject)?.[1]);
    if (name) return { provider, code, name, rank: 2 };
  }
  const name = cleanGuest(messageName);
  return name ? { provider, code, name, rank: 1 } : null;
}

const threadLinks: Record<CalendarProvider, RegExp | null> = {
  airbnb: /^https:\/\/(www\.)?airbnb\.(?:com|cat|[a-z]{2}|com?\.[a-z]{2})\/(hosting\/(inbox|thread|messages)|messaging|z\/q|guest\/messages)[^\s"'<>)]*/i,
  booking: /^https:\/\/admin\.booking\.com\/[^\s"'<>)]*(messag|inbox|reservation)[^\s"'<>)]*/i,
  vrbo: /^https:\/\/(www\.)?vrbo\.com\/(p\/|supply\/|traveler\/)?[^\s"'<>)]*(inbox|conversation|messag)[^\s"'<>)]*/i,
  expedia: /^https:\/\/apps\.expediapartnercentral\.com\/[^\s"'<>)]*(messag|inbox|conversation)[^\s"'<>)]*/i,
  other: null,
};
/** The OTA link that opens the conversation (from the e-mail's buttons). */
export function threadUrlFrom(provider: CalendarProvider | null, html: string | null, text: string) {
  const re = provider ? threadLinks[provider] : null;
  if (!re) return null;
  const urls = [
    ...(html?.match(/href\s*=\s*["']([^"']+)["']/gi) ?? []).map((h) => h.replace(/^href\s*=\s*["']|["']$/gi, "")),
    ...(text.match(/https:\/\/[^\s"'<>)\]]+/g) ?? []),
  ].map((u) => u.replace(/&amp;/g, "&"));
  let hit = urls.find((u) => re.test(u));
  // Airbnb adds per-e-mail tracking parameters: without them every notice of
  // one conversation carries the same link, so they land in the same thread.
  if (hit && provider === "airbnb") hit = hit.split(/[?#]/)[0];
  return hit && hit.length <= 1000 ? hit : null;
}

function codeFrom(provider: CalendarProvider | null, text: string): string | null {
  if (provider === "airbnb") return /\bHM[A-Z0-9]{8}\b/.exec(text)?.[0] ?? null;
  if (provider === "booking")
    return /(?:reserva|booking|confirmation|confirmación|reservation)[^\d\n]{0,40}(\d{9,11})\b/i.exec(text)?.[1] ?? null;
  if (provider === "vrbo") return /\bHA-[A-Z0-9]{6,8}\b/.exec(text)?.[0] ?? null;
  if (provider === "expedia") return /(?:itinerary|itinerario|reservation id)[^\d\n]{0,30}(\d{8,14})\b/i.exec(text)?.[1] ?? null;
  return null;
}

/** Keeps the guest's words: drops quoted history, signatures and OTA footers. */
export function cleanMessage(text: string) {
  const out: string[] = [];
  for (const line of tidyLines(text)) {
    if (/^(on|el) .{6,120}(wrote|escribió):$/i.test(line)) break;
    if (/^-{2,}\s*(original message|mensaje original|forwarded message|mensaje reenviado)/i.test(line)) {
      out.length = 0; // forwarded by hand: the OTA e-mail starts below
      continue;
    }
    if (/^(de|from|para|to|asunto|subject|fecha|date|sent|enviado):\s/i.test(line) && out.length < 8) continue;
    if (line.startsWith(">")) continue;
    if (/^(reply|responder|respond|ver mensaje|view message|send a message)\b/i.test(line)) continue;
    if (/(airbnb, inc|airbnb ireland|booking\.com b\.v|unsubscribe|darte de baja|privacy policy|política de privacidad|this email was sent|este correo|get the app|descarga la app)/i.test(line))
      break;
    if (/^https?:\/\/\S+$/.test(line)) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 8000);
}

/** Classifies an e-mail that reached a CALA relay address. */
export function parseInbound(mail: IncomingMail): ParsedMail {
  const text = (mail.text?.trim() || (mail.html ? htmlToText(mail.html) : "")).slice(0, 200000);
  const from = (mail.from ?? "").slice(0, 400);
  const fromAddress = address(from);
  const subject = (mail.subject ?? "").trim().slice(0, 300);
  const base = { subject, replyTo: null, guestName: null, externalCode: null, threadUrl: null, body: "", provider: null };

  if (fromAddress === "forwarding-noreply@google.com") {
    const code = /(?:confirmation code|código de confirmación)\D{0,12}(\d{6,12})/i.exec(text)?.[1] ?? /\b(\d{9})\b/.exec(text)?.[1] ?? "";
    const link = /(https:\/\/(?:mail-settings\.google\.com|mail\.google\.com)\/\S+)/.exec(text)?.[1] ?? "";
    return { ...base, kind: "forwarding", summary: JSON.stringify({ code, link }) };
  }
  // Other mailboxes ask the same question: only links to the mailbox's own site are shown.
  const mailbox = /@(?:[a-z0-9-]+\.)*(yahoo|zoho|icloud)\.com$/.exec(fromAddress)?.[1];
  if (mailbox && /forward|reenv/i.test(subject) && /verif|confirm/i.test(subject)) {
    const link = new RegExp(`https://(?:[a-z0-9-]+\\.)*${mailbox}\\.com/[^\\s"'<>)\\]]+`, "i").exec(`${text}\n${mail.html ?? ""}`)?.[0] ?? "";
    const code = /(?:code|c[oó]digo)\D{0,20}(\d{4,10})\b/i.exec(text)?.[1] ?? "";
    if (link || code) return { ...base, kind: "forwarding", summary: JSON.stringify({ code, link: link.replace(/&amp;/g, "&") }) };
  }
  if (/^(mailer-daemon|postmaster)@/i.test(fromAddress)) {
    const relay = (text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? []).find((a) => isRelayAddress(a));
    const bounceId = /^X-CALA-Message:[ \t]*([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})[ \t]*$/im.exec(text)?.[1];
    const bounceMessageId = /^Message-ID:[ \t]*(<[^<>\s]{1,498}>)[ \t]*$/im.exec(text)?.[1];
    return { ...base, kind: "bounce", replyTo: relay?.toLowerCase() ?? null, bounceId, bounceMessageId, summary: cleanMessage(text).slice(0, 400) || subject };
  }

  // Manual forwards have a distinct quoted header. Guest words must not be
  // interpreted as delivery metadata or used to pick the reply address.
  const forwarded = /^-{2,}\s*(?:forwarded message|mensaje reenviado|original message|mensaje original)[^\r\n]*\r?\n([\s\S]{1,3500}?)(?:\r?\n){2}/im.exec(text);
  const forwardedFrom = forwarded?.[1].match(/^(?:from|de):[ \t]*(.+)$/im)?.[1] ?? "";
  const forwardedReply = forwarded?.[1].match(/^(?:reply-to|responder a):[ \t]*(.+)$/im)?.[1] ?? "";
  const senderProvider = detectProvider(fromAddress);
  const provider = senderProvider ?? detectProvider(forwardedFrom);
  if (!provider) return { ...base, kind: "other", summary: subject || cleanMessage(text).slice(0, 200) };
  const replies = (senderProvider ? [...(mail.replyTo ?? []), from] : [forwardedReply, forwardedFrom])
    .map(address)
    .filter((a) => isRelayAddress(a, provider));
  const guest = otaGuestMessage(text);
  const notice = guestNotice(provider, subject, text, guest?.guestName ?? null);
  // No guest words and no relay to answer: an OTA notice (booking confirmation,
  // security or marketing). Only its guest name for the calendar is kept.
  if (!guest && !replies.length)
    return { ...base, provider, kind: "other", summary: subject || cleanMessage(text).slice(0, 200), guestNotice: notice };
  const fromName = displayName(from);
  const body = guest?.message ?? cleanMessage(text);
  return {
    kind: "message",
    provider,
    replyTo: replies[0] ?? null,
    guestName: guest?.guestName ?? guestFrom(fromName, subject),
    externalCode: codeFrom(provider, `${subject}\n${text}`),
    threadUrl: threadUrlFrom(provider, mail.html, text),
    subject,
    body: body || subject || "(Mensaje sin texto)",
    summary: (body || subject).slice(0, 200),
    guestNotice: notice,
  };
}

const norm = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z ]/g, " ").trim();

/** Links a message to one CALA reservation when the match is unambiguous. */
export function matchReservation(
  parsed: ParsedMail,
  reservations: { id: string; code: string; source: string; guest: string; arrival: string; departure: string }[],
  sourceProvider: (source: string) => string | null,
) {
  if (parsed.externalCode) {
    const code = parsed.externalCode.toUpperCase();
    const byCode = reservations.filter((r) => sourceProvider(r.source) === parsed.provider && r.code.toUpperCase() === code);
    if (byCode.length === 1) return byCode[0].id;
  }
  if (!parsed.guestName) return null;
  const name = norm(parsed.guestName);
  if (name.length < 2) return null;
  const today = new Date().toISOString().slice(0, 10);
  const candidates = reservations.filter(
    (r) =>
      sourceProvider(r.source) === parsed.provider &&
      r.departure >= today &&
      norm(r.guest) === name,
  );
  return candidates.length === 1 ? candidates[0].id : null;
}
