import { createHmac } from "node:crypto";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { POST } from "@/app/api/cala/inbound-email/route";
import { mailSetup, receiveEmail } from "@/lib/cala/connectors/mail";

vi.mock("@/lib/cala/connectors/mail", () => ({
  mailSetup: vi.fn(),
  receiveEmail: vi.fn(),
}));

const key = Buffer.from("synthetic-webhook-signing-key");
const event = { type: "email.received", data: { email_id: "test-message", to: ["test@example.com"] } };
const payload = JSON.stringify(event);

function webhook(body = payload, signed = true) {
  const id = "test-delivery";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return new Request("https://cala.example/api/cala/inbound-email/", {
    method: "POST",
    body,
    headers: { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${signed ? signature : "invalid"}` },
  });
}

beforeEach(() => {
  vi.stubEnv("RESEND_API_KEY", "re_synthetic");
  vi.mocked(mailSetup).mockResolvedValue({
    apiKey: true, domain: "example.com", secret: `whsec_${key.toString("base64")}`, receiving: true, webhook: true,
  });
  vi.mocked(receiveEmail).mockResolvedValue([]);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

test("an invalid webhook signature never reaches inbox processing", async () => {
  expect((await POST(webhook(payload, false))).status).toBe(401);
  expect(receiveEmail).not.toHaveBeenCalled();
});

test("a valid delivery returns a retryable status if inbox processing fails", async () => {
  vi.mocked(receiveEmail).mockRejectedValueOnce(new Error("synthetic storage failure"));
  expect((await POST(webhook())).status).toBe(500);
  expect((await POST(webhook())).status).toBe(200);
  expect(receiveEmail).toHaveBeenLastCalledWith(event.data);
});

test("an oversized payload is refused before inbox processing", async () => {
  expect((await POST(webhook("x".repeat(1_000_001)))).status).toBe(413);
  expect(receiveEmail).not.toHaveBeenCalled();
});
