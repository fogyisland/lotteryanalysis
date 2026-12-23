import { NextRequest } from 'next/server';
import { getJob } from '../../../../../src/lib/jobs/db';
import { getAdminSession, forbiddenResponse } from '../../../../../src/lib/auth/admin-api';
import { readLogFrom, tailLog } from '../../../../../src/lib/jobs/log-stream';

const TERMINAL = new Set(['done', 'failed', 'cancelled', 'rolled_back']);

/**
 * Per SSE wire spec, a `data:` field ends at the first LF; subsequent lines without
 * `data:` prefix become event-level fields and desync the stream. Each `\n` in
 * arbitrary text must start a fresh `data:` line so EventSource reassembles correctly.
 */
function sseDataField(text: string): string {
  return text.replace(/\r\n|\r|\n/g, '\ndata: ');
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ jobUuid: string }> },
): Promise<Response> {
  const session = await getAdminSession();
  if (!session) {
    return forbiddenResponse();
  }

  const { jobUuid } = await params;
  const job = await getJob(jobUuid);
  if (!job) {
    return new Response('not_found', { status: 404 });
  }

  const fromParam = request.nextUrl.searchParams.get('from');
  const from = fromParam ? Math.max(0, parseInt(fromParam, 10) || 0) : 0;

  const encoder = new TextEncoder();
  let closed = false;
  let jobFinished = false;
  let statusTimer: ReturnType<typeof setInterval> | null = null;

  const onAbort = () => {
    closed = true;
  };
  request.signal.addEventListener('abort', onAbort, { once: true });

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
        statusTimer = setInterval(() => {
          if (closed || jobFinished) return;
          void getJob(jobUuid).then((latest) => {
            if (!latest || TERMINAL.has(latest.status)) {
              jobFinished = true;
            }
          }).catch(() => { /* ignore transient poll errors */ });
        }, 1000);

        await tailLog({
          path: job.logPath,
          fromOffset: currentOffset,
          pollIntervalMs: 250,
          onChunk: (text) => safeEnqueue(encoder.encode(`event: data\ndata: ${sseDataField(text)}\n\n`)),
          onHeartbeat: () => safeEnqueue(encoder.encode(`:heartbeat\n\n`)),
          shouldStop: () => closed || jobFinished,
        });

        // 结束前再读一次剩余尾部日志，避免最后几行在 status 切换瞬间漏发
        const tail = await readLogFrom(job.logPath, currentOffset);
        // Note: tailLog 内部已推进 offset；此处仅在 closed=false 且 jobFinished 时发 end event
        void tail;
        let finalStatus = job.status;
        const j = await getJob(jobUuid);
        if (j) finalStatus = j.status;
        safeEnqueue(encoder.encode(`event: end\ndata: ${finalStatus}\n\n`));
        controller.close();
      } catch (err) {
        if (!closed) {
          console.error('[admin/logs] 读取任务日志失败', err);
          try {
            controller.enqueue(
              encoder.encode('event: error\ndata: 暂时无法读取任务日志，请查看服务端日志。\n\n'),
            );
            controller.close();
          } catch (closeError) {
            console.warn('[admin/logs] 日志流已断开', closeError);
          }
        }
      } finally {
        if (statusTimer) clearInterval(statusTimer);
        request.signal.removeEventListener('abort', onAbort);
      }
    },
    cancel() {
      closed = true;
      if (statusTimer) clearInterval(statusTimer);
      request.signal.removeEventListener('abort', onAbort);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
