import { test, expect } from "vitest";
import { bookedEvents, calendarIdentity, parseOtaCalendar, providerForUrl } from "@/lib/cala/connectors/ical-feed";
import { guestNotice, matchReservation, parseInbound } from "@/lib/cala/connectors/mail-parse";
import { isOtaNotice, otaGuestMessage } from "@/lib/cala/connectors/ota-text";
import { providerForSource } from "@/cala/domain/messaging/ota";

const airbnbFeed = [
  "BEGIN:VCALENDAR",
  "PRODID:-//Airbnb Inc//Hosting Calendar 1.0//EN",
  "BEGIN:VEVENT",
  "DTEND;VALUE=DATE:20270105",
  "DTSTART;VALUE=DATE:20270102",
  "UID:1418fb94e984-9b2a@airbnb.com",
  "DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/de",
  " tails/HMABC12345",
  "SUMMARY:Reserved",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART:20270110T150000Z",
  "UID:timed@booking",
  "SUMMARY:CLOSED - Not available",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "DTSTART;VALUE=DATE:20270201",
  "DTEND;VALUE=DATE:20270203",
  "UID:abc@cala.local",
  "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

test("OTA calendar reader accepts all-day and timed events and skips CALA echoes", () => {
  expect(parseOtaCalendar(airbnbFeed)).toEqual([
    { uid: "1418fb94e984-9b2a@airbnb.com", arrival: "2027-01-02", departure: "2027-01-05", cancelled: false, summary: "Reserved", kind: "reservation", externalCode: "HMABC12345", confirmed: true },
    { uid: "timed@booking", arrival: "2027-01-10", departure: "2027-01-11", cancelled: false, summary: "CLOSED - Not available", kind: "reservation", confirmed: false },
  ]);
  expect(() => parseOtaCalendar("BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART;VALUE=DATE:20270101\nRRULE:FREQ=WEEKLY\nEND:VEVENT\nEND:VCALENDAR")).toThrow();
  expect(() => parseOtaCalendar("BEGIN:VCALENDAR\nBEGIN:VEVENT")).toThrow();
});

test("Airbnb availability marks are never treated as bookings", () => {
  // Real feed shape of a whole-house listing: one booking and several
  // "Airbnb (Not available)" ranges that only mirror rooms taken elsewhere.
  const feed = [
    "BEGIN:VCALENDAR",
    "PRODID:-//Airbnb Inc//Hosting Calendar 1.0//EN",
    "BEGIN:VEVENT",
    "DTSTART;VALUE=DATE:20261227",
    "DTEND;VALUE=DATE:20261230",
    "SUMMARY:Reserved",
    "UID:1418fb94e984-183c@airbnb.com",
    "DESCRIPTION:Reservation URL: https://www.airbnb.com/hosting/reservations/de",
    " tails/HM39AET5Q4\\nPhone Number (Last 4 Digits): 0000",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "DTSTART;VALUE=DATE:20270109",
    "DTEND;VALUE=DATE:20270401",
    "SUMMARY:Airbnb (Not available)",
    "UID:7f662ec65913-1e94@airbnb.com",
    "END:VEVENT",
    "BEGIN:VEVENT",
    "DTSTART;VALUE=DATE:20270410",
    "DTEND;VALUE=DATE:20270418",
    "SUMMARY:Jane Doe (HMXYZ)",
    "UID:legacy-format@airbnb.com",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const events = parseOtaCalendar(feed);
  expect(events.map((e) => e.kind)).toEqual(["reservation", "unavailable", "reservation"]);
  expect(events.map((e) => e.guestName)).toEqual([undefined, undefined, "Jane Doe"]);
  expect(bookedEvents(events).map((e) => e.arrival)).toEqual(["2026-12-27", "2027-04-10"]);
  // Other OTAs use "not available" for real bookings: they must keep blocking.
  const booking = "BEGIN:VCALENDAR\nBEGIN:VEVENT\nDTSTART;VALUE=DATE:20270101\nDTEND;VALUE=DATE:20270103\nUID:x@booking.com\nSUMMARY:CLOSED - Not available\nEND:VEVENT\nEND:VCALENDAR";
  expect(bookedEvents(parseOtaCalendar(booking))).toHaveLength(1);
});

test("OTA calendar imports a named guest without importing contact information", () => {
  const feed = (details: string) => [
    "BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:r@vrbo.com",
    "DTSTART;VALUE=DATE:20270101", "DTEND;VALUE=DATE:20270103",
    details, "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n");
  expect(parseOtaCalendar(feed("DESCRIPTION:Booking confirmed\\nGuest name: Ana Mari\r\n a Pérez\\nPhone: 123456789"))[0])
    .toMatchObject({ guestName: "Ana Maria Pérez", confirmed: false });
  expect(parseOtaCalendar(feed("X-GUEST-NAME:ana@example.com"))[0].guestName).toBeUndefined();
  expect(parseOtaCalendar(feed("SUMMARY:Reserved - Not available"))[0].guestName).toBeUndefined();
});

test("the same OTA calendar is recognised across country domains", () => {
  expect(calendarIdentity("https://www.airbnb.mx/calendar/ical/123.ics?t=abc")).toBe(
    calendarIdentity("webcal://www.airbnb.com/calendar/ical/123.ics?t=abc"),
  );
  expect(calendarIdentity("https://www.airbnb.com/calendar/ical/124.ics?t=abc")).not.toBe(
    calendarIdentity("https://www.airbnb.com/calendar/ical/123.ics?t=abc"),
  );
  expect(calendarIdentity("https://example.com/a.ics/")).toBe(calendarIdentity("https://example.com/a.ics"));
});

test("calendar URLs are attributed to their OTA", () => {
  expect(providerForUrl("https://www.airbnb.mx/calendar/ical/123.ics?s=1")).toBe("airbnb");
  expect(providerForUrl("https://ical.booking.com/v1/export?t=abc")).toBe("booking");
  expect(providerForUrl("https://www.vrbo.com/icalendar/x.ics")).toBe("vrbo");
  expect(providerForUrl("https://calendar.google.com/x.ics")).toBeNull();
});

test("an auto-forwarded Airbnb message keeps the relay reply address and the guest", () => {
  const parsed = parseInbound({
    from: "Ana via Airbnb <express@airbnb.com>",
    replyTo: ["4f1c2a9b@reply.airbnb.com"],
    subject: "RE: Reserva en Casa Caballo para 2–5 ene 2027",
    text: "Hola, ¿a qué hora podemos llegar?\n\nResponder\nhttps://www.airbnb.com/messaging/1\nAirbnb, Inc. 888 Brannan St",
    html: '<a href="https://www.airbnb.com/hosting/inbox/folder/all/thread/123?c=x&amp;euid=1">Responder</a>',
  });
  expect(parsed).toMatchObject({
    kind: "message",
    provider: "airbnb",
    replyTo: "4f1c2a9b@reply.airbnb.com",
    guestName: "Ana",
    body: "Hola, ¿a qué hora podemos llegar?",
    threadUrl: "https://www.airbnb.com/hosting/inbox/folder/all/thread/123",
  });
});

test("an Airbnb inquiry notice shows only the guest's words and name", () => {
  const text = [
    "%opentrack%",
    "",
    "INQUIRY FOR 6 ROOMS/BREAKFAST/OCEANVIEW/POOL/2 FULL KITCHENS, DEC 16–18",
    "",
    "For your protection and safety, always communicate through Airbnb",
    "[https://www.airbnb.ca/help/article/209?c=.pi80.pkTUVTU0FHSU5HX05FV19NRVNTQUdFX0VNQUlMX0RJR0VTVA%3D%",
    "3D&euid=ff703546-7169-fa28-23ff-efd0bdfff36b].",
    "",
    "ERICK",
    "",
    "Booker",
    "",
    "Hello test v2",
    "",
    "Can we arrive early?",
    "",
    "Review inquiry",
    "[https://www.airbnb.ca/hosting/thread/2737368744?thread_type=home_booking&c=abc]",
    "",
    "6 rooms/breakfast/oceanview/pool/2 full kitchens",
    "Dec 16 – 18, 2026 · 1 guest",
    "Airbnb Ireland UC, 8 Hanover Quay",
  ].join("\n");
  const parsed = parseInbound({
    from: "Airbnb <automated@airbnb.com>",
    replyTo: ["4-abc123@reply.airbnb.com"],
    subject: "Inquiry for 6 rooms/breakfast/oceanview/pool/2 full kitchens for Dec 16 – 18, 2026",
    text,
    html: null,
  });
  expect(parsed).toMatchObject({
    kind: "message",
    provider: "airbnb",
    guestName: "Erick",
    body: "Hello test v2\n\nCan we arrive early?",
    replyTo: "4-abc123@reply.airbnb.com",
    threadUrl: "https://www.airbnb.ca/hosting/thread/2737368744",
  });
  expect(otaGuestMessage("%opentrack%\nMARÍA JOSÉ\nGuest\nHola\nReply")).toEqual({ guestName: "María José", message: "Hola" });
});

test("Airbnb security and marketing e-mails never become guest messages", () => {
  const notice = "%opentrack%\n\nDID YOU LOG IN FROM A NEW DEVICE?\n\nWe noticed your Airbnb account was accessed from a new device.\n\nSecure your account [https://www.airbnb.ca/account-settings]";
  expect(parseInbound({ from: "Airbnb <automated@airbnb.com>", replyTo: null, subject: "Did you log in from a new device?", text: notice, html: null })).toMatchObject({ kind: "other", provider: "airbnb" });
  expect(isOtaNotice(notice)).toBe(true);
  expect(isOtaNotice("Hello, can we arrive early?")).toBe(false);
});

test("Gmail forwarding confirmations, bounces and unrelated mail are classified", () => {
  const forwarding = parseInbound({
    from: "Gmail Team <forwarding-noreply@google.com>",
    replyTo: null,
    subject: "(#123456789) Gmail Forwarding Confirmation - Receive Mail from host@gmail.com",
    text: "Confirmation code: 123456789\nTo allow host@gmail.com to automatically forward mail to your address, please click the link below:\nhttps://mail-settings.google.com/mail/vf-%5BANGjdJ-abc%5D-xyz",
    html: null,
  });
  expect(forwarding.kind).toBe("forwarding");
  expect(JSON.parse(forwarding.summary)).toEqual({ code: "123456789", link: "https://mail-settings.google.com/mail/vf-%5BANGjdJ-abc%5D-xyz" });
  expect(parseInbound({ from: "MAILER-DAEMON@amazonses.com", replyTo: null, subject: "Undeliverable", text: "x@reply.airbnb.com rejected", html: null })).toMatchObject({ kind: "bounce", replyTo: "x@reply.airbnb.com" });
  expect(parseInbound({ from: "Tienda <ofertas@tienda.com>", replyTo: null, subject: "Promo", text: "hola", html: null }).kind).toBe("other");
});

test("a hand-forwarded Booking.com message is still recognised and matched", () => {
  const parsed = parseInbound({
    from: "Host <host@gmail.com>",
    replyTo: null,
    subject: "Fwd: Mensaje de Luis García sobre su reserva",
    text: "---------- Forwarded message ---------\nFrom: Luis García via Booking.com <987654@mchat.booking.com>\nDate: Mon\nSubject: Mensaje\n\n¿Tienen estacionamiento?\nNúmero de reserva: 4123456789",
    html: null,
  });
  expect(parsed).toMatchObject({ kind: "message", provider: "booking", replyTo: "987654@mchat.booking.com", externalCode: "4123456789" });
  expect(parsed.body).toBe("¿Tienen estacionamiento?\nNúmero de reserva: 4123456789");
  const future = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const reservations = [
    { id: "r1", code: "SMO-1", source: "booking", guest: "Luis Garcia", arrival: future, departure: future },
    { id: "r2", code: "SMO-2", source: "airbnb", guest: "Luis Pérez", arrival: future, departure: future },
  ];
  expect(matchReservation({ ...parsed, externalCode: null, guestName: "Luis García" }, reservations, providerForSource)).toBe("r1");
});

test("calendar snapshots reject malformed events instead of treating them as removed", () => {
  const snapshot = (event: string) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${event}\r\nEND:VCALENDAR`;
  const event = (fields: string) => `BEGIN:VEVENT\r\nUID:example\r\n${fields}\r\nEND:VEVENT`;
  for (const fields of [
    "DTSTART;VALUE=DATE:20270230",
    "DTSTART;VALUE=DATE:20270301\r\nDTEND;VALUE=DATE:20270230",
    "DTSTART;VALUE=DATE:20270301\r\nRDATE;VALUE=DATE:20270304",
    "DTSTART;VALUE=DATE:20270301\r\nRECURRENCE-ID;VALUE=DATE:20270301",
  ]) expect(() => parseOtaCalendar(snapshot(event(fields)))).toThrow();
  expect(() => parseOtaCalendar(snapshot("BEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20270301"))).toThrow();
  expect(() => parseOtaCalendar(snapshot(event("DTSTART:20270301") + "\r\n" + event("DTSTART:20270304")))).toThrow();
  expect(parseOtaCalendar(snapshot(""))).toEqual([]);
  // The very same event twice does not stop the rest of the calendar.
  expect(parseOtaCalendar(snapshot(event("DTSTART:20270301") + "\r\n" + event("DTSTART:20270301")))).toHaveLength(1);
});

test("calendar import handles case, folded text, dates with durations and nested alarms", () => {
  const text = [
    "begin:vcalendar", "version:2.0", "begin:vevent", "uid:example", "dtstart;value=date:20270301",
    "duration:P3D", "summary:Reser", " vada", "begin:valarm", "description:Recordatorio",
    "end:valarm", "end:vevent", "end:vcalendar",
  ].join("\r\n");
  expect(parseOtaCalendar(text)).toMatchObject([{ arrival: "2027-03-01", departure: "2027-03-04", summary: "Reservada" }]);
});

test("OTA replies use the relay for the same provider from the message headers", () => {
  const mail = { subject: "Mensaje", text: "Hola desde el alojamiento", html: null };
  expect(parseInbound({ ...mail, from: "contact@booking.com", replyTo: ["guest@reply.airbnb.com", "guest@mchat.booking.com"] }))
    .toMatchObject({ provider: "booking", replyTo: "guest@mchat.booking.com" });
  expect(parseInbound({ ...mail, from: "contact@booking.com.example.org", replyTo: ["guest@mchat.booking.com"] }))
    .toMatchObject({ kind: "other", replyTo: null });
  expect(parseInbound({ ...mail, from: "contact@booking.com", replyTo: [], text: "Mi correo es guest@mchat.booking.com" }))
    .toMatchObject({ replyTo: null });
});

test("Airbnb booking codes: only the one in the reservation link, never from other channels", () => {
  const feed = (uid: string, description: string) => parseOtaCalendar([
    "BEGIN:VCALENDAR", "BEGIN:VEVENT", "DTSTART;VALUE=DATE:20270102", "DTEND;VALUE=DATE:20270105",
    `UID:${uid}`, "SUMMARY:Reserved", `DESCRIPTION:${description}`, "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n"))[0].externalCode;
  expect(feed("x@airbnb.com", "Reservation URL: https://www.airbnb.com/hosting/reservations/details/HM39AET5Q4")).toBe("HM39AET5Q4");
  // Two different codes, a code outside the link, a longer token or another OTA: no code.
  expect(feed("x@airbnb.com", "https://www.airbnb.com/hosting/reservations/details/HM39AET5Q4 https://www.airbnb.com/hosting/reservations/details/HM11111111")).toBeUndefined();
  expect(feed("x@airbnb.com", "Code HM39AET5Q4")).toBeUndefined();
  expect(feed("x@airbnb.com", "https://www.airbnb.com/hosting/reservations/details/HM39AET5Q4X")).toBeUndefined();
  expect(feed("x@booking.com", "https://www.airbnb.com/hosting/reservations/details/HM39AET5Q4")).toBeUndefined();
});

test("Airbnb e-mails name a stay only with one code and a name Airbnb wrote", () => {
  const confirmation = (subject: string, text = "Código de confirmación HMABCD1234", from = "Airbnb <automated@airbnb.com>") =>
    parseInbound({ from, replyTo: null, subject, text, html: null }).guestNotice ?? null;
  expect(confirmation("Reserva confirmada: Ana García llega el 12 dic.")).toEqual({ provider: "airbnb", code: "HMABCD1234", name: "Ana García", rank: 2 });
  expect(confirmation("Reservation confirmed - John O'Neil arrives Dec 12")).toMatchObject({ name: "John O'Neil", rank: 2 });
  expect(confirmation("New booking confirmed! Ana arrives Dec 12")).toMatchObject({ name: "Ana", rank: 2 });
  expect(confirmation("Fwd: Reserva confirmada - María José Pérez llegará el 3 de ene.")).toMatchObject({ name: "María José Pérez" });
  // No code, two codes, an unrelated subject or a sender that is not Airbnb: nothing.
  expect(confirmation("Reserva confirmada: Ana García llega el 12 dic.", "Sin código")).toBeNull();
  expect(confirmation("Reserva confirmada: Ana García llega el 12 dic.", "HMABCD1234 y HMZZZZ9999")).toBeNull();
  expect(confirmation("Tu cobro está en camino")).toBeNull();
  expect(confirmation("Reserva confirmada: Ana García llega el 12 dic.", "HMABCD1234", "Ana <ana@gmail.com>")).toBeNull();
  expect(confirmation("Reservation confirmed - Booking 123 arrives Dec 12")).toBeNull();
  // The guest's own message header names the guest at a lower rank; the From name is never used.
  expect(guestNotice("airbnb", "RE: Reserva HMABCD1234", "", "Ana")).toEqual({ provider: "airbnb", code: "HMABCD1234", name: "Ana", rank: 1 });
  expect(guestNotice("airbnb", "RE: Reserva HMABCD1234", "", null)).toBeNull();
  expect(guestNotice("booking", "Reserva confirmada: Ana llega", "HMABCD1234", "Ana")).toBeNull();
});
