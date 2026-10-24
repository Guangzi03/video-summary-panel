/**
 * Web routes for the panel.
 *
 * These sit beside the tab's own component: the tab calls them with `fetch`
 * for real-time job progress and file export. Paths are prefixed with the
 * package route root so they cannot collide with host routes.
 */

const ROOT = '/dsh-bili-summary';

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Register every panel route.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {import('./service.mjs').Service} service
 * @returns {() => void} disposer
 */
export function registerRoutes(ctx, service) {
  const disposers = [];
  const route = (path, handler) => {
    disposers.push(
      ctx.webServer.register({
        kind: 'exact',
        path: `${ROOT}${path}`,
        handler: (req, res) => {
          Promise.resolve(handler(req, res)).catch((error) => {
            json(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
          });
        },
      }),
    );
  };

  route('/status', async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const input = url.searchParams.get('input') || undefined;
    json(res, 200, { ok: true, ...(await service.status({ input })) });
  });

  route('/open', async (req, res) => {
    const body = await readJsonBody(req);
    // `page` selects the Part (SDD-0003 §3.3); without it the link's ?p= decides.
    const video = await service.open(body.input, { page: Number(body.page) || undefined });
    json(res, 200, { ok: true, ...video });
  });

  route('/history', async (req, res) => {
    const videos = await service.listHistory();
    json(res, 200, { ok: true, videos });
  });

  route('/transcribe', async (req, res) => {
    const body = await readJsonBody(req);
    const job = await service.startTranscription(body.input, {
      force: Boolean(body.force),
      page: Number(body.page) || undefined,
    });
    json(res, 200, { ok: true, job });
  });

  route('/job', async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const job = service.jobByVideo(url.searchParams.get('videoId') || '');
    json(res, 200, { ok: true, job: job ?? null });
  });

  // The transcript the panel renders: same bounded, Part-aware shape the
  // `vsp_transcript` tool returns, so the two never disagree (SDD-0003 G1/G3).
  route('/transcript', async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const view = await service.transcriptText(url.searchParams.get('videoId') || '', {
      maxCues: Number(url.searchParams.get('maxCues')) || undefined,
    });
    json(res, 200, { ok: true, ...view });
  });

  route('/notes', async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const videoId = url.searchParams.get('videoId') || '';
    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const note = await service.addNote(videoId, body);
      return json(res, 200, { ok: true, note });
    }
    if (req.method === 'DELETE') {
      await service.deleteNote(videoId, url.searchParams.get('noteId') || '');
      return json(res, 200, { ok: true });
    }
    json(res, 200, { ok: true, notes: await service.listNotes(videoId) });
  });

  route('/reveal', async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const videoId = url.searchParams.get('videoId');
    if (videoId) service.reveal(videoId);
    json(res, 200, { ok: true, reveal: service.revealed ?? null });
  });

  // `/ask` is not a route: answering a question goes through `vsp_ask`, which
  // runs inside the caller's own Turn so the answer is never invented here.

  // SDD-0001: the plugin's own configuration file, editable from the 状态 page.
  route('/proxy-prefs', async (req, res) => {
    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const config = await service.prefsInput(body);
      return json(res, 200, { ok: true, config });
    }
    json(res, 200, { ok: true, config: await service.prefsView() });
  });

  route('/proxy-test', async (req, res) => {
    const body = req.method === 'POST' ? await readJsonBody(req) : {};
    json(res, 200, { ok: true, ...(await service.proxyTest(body.proxy)) });
  });

  route('/export', async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const markdown = await service.exportMarkdown(url.searchParams.get('videoId') || '');
    json(res, 200, { ok: true, markdown });
  });

  return () => {
    for (const dispose of disposers) dispose();
  };
}

