import { NextResponse } from "next/server";
import { Resend } from "resend";
import { boundedText, failure } from "@/cala/infrastructure/http/server";
import { mailSetup, receiveEmail } from "@/lib/cala/connectors/mail";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Resend webhook (`email.received`) for the CALA relay addresses. The webhook
 * and its signing secret are created by the message assistant.
 */
export async function POST(request: Request) {
  const id = request.headers.get("svix-id");
  const timestamp = request.headers.get("svix-timestamp");
  const signature = request.headers.get("svix-signature");
  if (!id || !timestamp || !signature) return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  const setup = await mailSetup(true).catch(() => null);
  if (!setup?.secret || !setup.apiKey) return NextResponse.json({ error: "not configured" }, { status: 503 });
  let payload: string;
  try {
    payload = await boundedText(request, 1_000_000);
  } catch (error) {
    return failure(error);
  }
  let event;
  try {
    event = new Resend(process.env.RESEND_API_KEY).webhooks.verify({
      payload,
      headers: { id, timestamp, signature },
      webhookSecret: setup.secret,
    });
  } catch {
    return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  }
  try {
    if (event.type === "email.received") await receiveEmail(event.data);
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[inbound-email] processing unavailable", error instanceof Error ? error.name : typeof error);
    // 500 makes Resend retry later.
    return NextResponse.json({ error: "retry" }, { status: 500 });
  }
}
