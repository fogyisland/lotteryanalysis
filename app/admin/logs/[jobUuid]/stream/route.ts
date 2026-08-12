import { NextRequest } from 'next/server';
import { openDb, DEFAULT_DB_PATH } from '../../../../../src/lib/db/client';
import { getJob } from '../../../../../src/lib/jobs/db';
import { getSession } from '../../../../../src/lib/auth/session';
import { readLogFrom, tailLog } from '../../../../../src/lib/jobs/log-stream';

const TERMINAL = new Set(['done', 'failed', 'cancelled', 'rolled_back']);

/**
 * Per SSE wire spec, a `data:` field ends at the first LF; subsequent lines without
 * `data:` prefix become event-level fields and desync the stream. Each `\n` in
 * arbitrary text must start a fresh `data:` line so EventSource reassembles correctly.
 */
function sseDataField(text: string): string {
  return text.replace(/\n/g, '\ndata: ');
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ jobUuid: string }> },
): Promise<Response> {
  const session = await getSession();
  if (!session) {
    return new Response('no_session', { status: 403 });
  }

  const { jobUuid } = await params;
  const db = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
  let job;
  try {
    job = getJob(db, jobUuid);
  } finally {
    db.close();
  }
  if (!job) {
    return new Response('not_found', { status: 404 });
  }

  const fromParam = request.nextUrl.searchParams.get('from');
  const from = fromParam ? Math.max(0, parseInt(fromParam, 10) || 0) : 0;

  const encoder = new TextEncoder();
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const safeEnqueue = (chunk: Uint8Array): void => {
        if (closed) return;
        try {
          controller.enqueue(chunk);
        } catch {
          closed = true;
        }
      };

      try {
        const initial = await readLogFrom(job.logPath, from);
        if (initial.content) {
          safeEnqueue(encoder.encode(`event: data\ndata: ${sseDataField(initial.content)}\n\n`));
        }

        if (TERMINAL.has(job.status)) {
          safeEnqueue(encoder.encode(`event: end\ndata: ${job.status}\n\n`));
          controller.close();
          return;
        }

        let currentOffset = initial.newOffset;

        await tailLog({
          path: job.logPath,
          fromOffset: currentOffset,
          pollIntervalMs: 250,
          onChunk: (text) => safeEnqueue(encoder.encode(`event: data\ndata: ${sseDataField(text)}\n\n`)),
          onHeartbeat: () => safeEnqueue(encoder.encode(`:heartbeat\n\n`)),
          shouldStop: () => closed,
        });

        // tailLog 退出后再查一次 status，发 end event
        const db2 = openDb(process.env.LOTTERY_DB ?? DEFAULT_DB_PATH);
        let finalStatus = job.status;
        try {
          const j = getJob(db2, jobUuid);
          if (j) finalStatus = j.status;
        } finally {
          db2.close();
        }
        safeEnqueue(encoder.encode(`event: end\ndata: ${finalStatus}\n\n`));
        controller.close();
      } catch (err) {
        if (!closed) {
          try {
            controller.enqueue(
              encoder.encode(`event: error\ndata: ${(err as Error).message ?? 'unknown'}\n\n`),
            );
            controller.close();
          } catch { /* swallow */ }
        }
      }
    },
    cancel() {
      closed = true;
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}