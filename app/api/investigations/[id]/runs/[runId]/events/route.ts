import { NextRequest, NextResponse } from 'next/server';
import { assertInvestigationAccess, requireAuth } from '@/lib/auth/session';
import { getRepository } from '@/lib/db/sqlite';
import { subscribeRunEvents } from '@/lib/orchestration/event-bus';
import {
  buildRunGraphSnapshot,
  reconstructTasksAtEventSeq,
} from '@/lib/orchestration/langgraph-runtime';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string; runId: string }> }
) {
  const auth = requireAuth(req);
  if (!auth.ok) return auth.response;

  const { id, runId } = await context.params;
  const repo = getRepository();
  const bundle = repo.getInvestigationBundle(id);
  const access = assertInvestigationAccess(auth.session, bundle?.investigation);
  if (!access.ok) return access.response;

  const run = repo.getInvestigationRun(runId);
  if (!run || run.investigation_id !== id) {
    return NextResponse.json({ error: 'Run investigasi tidak ditemukan.' }, { status: 404 });
  }

  const lastEventIdHeader = req.headers.get('last-event-id');
  const afterSeqParam = req.nextUrl.searchParams.get('afterSeq');
  const afterSeq = Math.max(
    0,
    Number(lastEventIdHeader ?? afterSeqParam ?? 0) || 0
  );

  const wantsStream =
    req.nextUrl.searchParams.get('stream') === '1' ||
    (req.headers.get('accept') || '').includes('text/event-stream');

  if (!wantsStream) {
    const events = repo.listExecutionEvents(runId, afterSeq);
    const allEvents = afterSeq > 0 ? repo.listExecutionEvents(runId, 0) : events;
    const atSeqParam = req.nextUrl.searchParams.get('atSeq');
    const targetSeq = atSeqParam
      ? Number(atSeqParam)
      : allEvents.length > 0
        ? allEvents[allEvents.length - 1].seq
        : 0;
    const graphSnapshot = buildRunGraphSnapshot(id, runId);

    return NextResponse.json({
      run,
      tasks: repo.listRuntimeTasks(runId),
      events,
      proposals: repo.listBranchProposals(id, runId),
      approvals: repo.listApprovals(runId),
      reconstructed: reconstructTasksAtEventSeq(allEvents, targetSeq),
      effectiveNodes: graphSnapshot.effectiveNodes,
      effectiveEdges: graphSnapshot.effectiveEdges,
    });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      const sendEvent = (eventName: string, data: unknown, seqId?: number) => {
        if (closed) return;
        try {
          const idLine = seqId !== undefined ? `id: ${seqId}\n` : '';
          controller.enqueue(
            encoder.encode(`${idLine}event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`)
          );
        } catch {
          closed = true;
        }
      };

      const closeStream = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        clearInterval(heartbeat);
        try {
          controller.close();
        } catch {
          // ignore
        }
      };

      let maxSentSeq = afterSeq;
      const unsubscribe = subscribeRunEvents(runId, (ev) => {
        if (ev.seq <= maxSentSeq) return;
        maxSentSeq = ev.seq;
        sendEvent('execution_event', ev, ev.seq);
        if (
          ev.event_type === 'RUN_COMPLETED' ||
          ev.event_type === 'RUN_CANCELLED' ||
          ev.event_type === 'RUN_FAILED'
        ) {
          sendEvent('done', { runId, status: ev.event_type });
          closeStream();
        }
      });

      const missed = repo.listExecutionEvents(runId, afterSeq);
      for (const ev of missed) {
        if (ev.seq > maxSentSeq) {
          maxSentSeq = ev.seq;
          sendEvent('execution_event', ev, ev.seq);
        }
      }

      const latestRun = repo.getInvestigationRun(runId);
      if (
        latestRun &&
        (latestRun.status === 'COMPLETED' ||
          latestRun.status === 'FAILED' ||
          latestRun.status === 'CANCELLED')
      ) {
        sendEvent('done', { runId, status: latestRun.status });
        closeStream();
        return;
      }

      const heartbeat = setInterval(() => {
        sendEvent('ping', { ts: Date.now() });
      }, 15000);

      req.signal.addEventListener('abort', () => {
        closeStream();
      });
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
