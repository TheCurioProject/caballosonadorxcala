import { isCronAuthorized } from '@/lib/cronAuth';
import { NextResponse } from 'next/server';
import { syncAllIcalFeeds } from '@/lib/icalSync';
import { syncCalendarBatch } from '@/lib/cala/connectors/calendar-sync';
import { deliverReplies } from '@/lib/cala/connectors/smtp';
import { deliverGuestMail } from '@/lib/cala/guest-mail';
import { aiCron } from '@/lib/cala/ai/maintenance';

export const dynamic = 'force-dynamic';
export const maxDuration = 60; // 60 segundos permitidos en Vercel Functions

export async function GET(request: Request) {
  try {
    if (!isCronAuthorized(request)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Unauthorized. Provide Authorization: Bearer <CRON_SECRET> header.'
        },
        { status: 401 }
      );
    }

    console.log('[iCal Cron] Starting automatic synchronization...');
    const result = await syncAllIcalFeeds();
    // CALA OTA connectors: a batch of unit calendars (each link is leased, unchanged downloads are skipped by hash).
    const calendars = await syncCalendarBatch({ max: 20 }).catch((e) => {
      console.error('[iCal Cron] calendars', String(e?.message ?? e));
      return { error: String(e?.message ?? e) };
    });
    // CALA OTA replies left in the queue (e.g. the server was busy when sent).
    const replies = await deliverReplies({ max: 20 }).catch((e) => ({ error: String(e?.message ?? e) }));
    // CALA scheduled guest e-mails (Plantillas de mensajes) that are due now.
    const guestMail = await deliverGuestMail({ max: 15 }).catch((e) => ({ error: String(e?.message ?? e) }));
    // CALA AI assistant upkeep (Salud de IA): old traces, the hourly model check, learning, alerts.
    const ai = await aiCron().catch((e) => ({ error: String(e?.message ?? e) }));
    // No revalidatePublicSite() here: the public pages show rates and texts, not calendars
    // (availability is read live by /api/availability), and wiping the page cache every few
    // minutes made Vercel re-render the site over and over.
    console.log(`[iCal Cron] Finished. Sources: ${result.totalSources}, Success: ${result.successCount}, Blocks added: ${result.totalBlocks}`);

    return NextResponse.json({
      message: 'iCal sync completed successfully',
      ...result,
      calendars,
      replies,
      guestMail,
      ai
    });
  } catch (error: any) {
    console.error('[iCal Cron] Execution error:', error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || 'Internal Server Error'
      },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  return GET(request);
}
