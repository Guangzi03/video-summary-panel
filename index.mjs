/**
 * Host entry: mounts the Bilibili summary panel's host half.
 *
 * Registers three agent tools over the same service the panel calls, and web
 * routes (`/dsh-bili-summary/*`) the tab uses for real-time job progress and
 * export. Both callers share one implementation, so the model and the panel
 * can never disagree about a transcript.
 */

import { createRequire } from 'node:module';
import { PROVIDE_CHILD_PROCESS, Service } from './service.mjs';
import { registerRoutes } from './routes.mjs';
import { registerTools } from './tools.mjs';

const require = createRequire(import.meta.url);
PROVIDE_CHILD_PROCESS(require('node:child_process'));

/**
 * Long-running worker pipes must not use io_uring.
 *
 * A process that already has io_uring-backed handles throws before `spawn`
 * when it tries to hand a child's pipes to the HTTP server. The flag has to be
 * set before that handle exists, so this early best-effort write helps a fresh
 * process but cannot retune a running one; the documented fix remains
 * `UV_USE_IO_URING=0` in the DSH launch environment.
 */
if (process.env.UV_USE_IO_URING === undefined) process.env.UV_USE_IO_URING = '0';

export const name = 'bili-video-summary-panel';

export const inject = ['tools', 'webServer'];

export function apply(ctx, config) {
  const service = new Service(ctx, config);
  ctx.effect(() => registerTools(ctx, service), 'vsp: tools');
  ctx.effect(() => registerRoutes(ctx, service), 'vsp: routes');
}
