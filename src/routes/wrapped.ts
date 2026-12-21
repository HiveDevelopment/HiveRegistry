import { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { authorizeWrapped } from './wrapped-enrollment.js';

// Installation credentials are generated locally and enrolled on first registration.
export async function wrappedRoutes(app: FastifyInstance) {
  app.post<{ Body: { cell?: string; name?: string; action?: string } }>('/', async (request, reply) => {
    const partner = process.env.WRAPPED_PARTNER_TOKEN;
    if (process.env.WRAPPED_ENABLED !== 'true' || !partner) return reply.code(503).send({ code: 'WRAPPED_DISABLED', message: 'Wrapped is unavailable' });
    const token = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? '';
    const hash = createHash('sha256').update(token).digest();
    const { cell, name, action } = request.body ?? {};
    if (typeof cell !== 'string' || !/^[a-f0-9-]{36}$/i.test(cell)) return reply.code(422).send({ message: 'Invalid cell identifier' });
    if (!['register', 'status', 'claim', 'rotate'].includes(action ?? '')) return reply.code(422).send({ message: 'Invalid action' });
    if (action === 'register' && (typeof name !== 'string' || name.length < 2 || name.length > 48)) return reply.code(422).send({ message: 'Invalid server name' });
    try {
      const status = authorizeWrapped(token, request.ip, cell.toLowerCase(), action!);
      if (status !== 200) return reply.code(status).send({ code: status === 429 ? 'WRAPPED_QUOTA' : status === 503 ? 'WRAPPED_STORAGE' : 'WRAPPED_ENROLLMENT', message: 'Wrapped installation or quota unavailable' });
    } catch { request.log.error({ action }, 'Wrapped enrollment storage unavailable'); return reply.code(503).send({ code: 'WRAPPED_STORAGE', message: 'Wrapped enrollment storage unavailable' }); }
    const external = createHash('sha256').update(hash).update(cell.toLowerCase()).digest('hex');
    let path = '/v1/host/servers/ext:' + external;
    let method = 'POST';
    let body: string | undefined;
    switch (action) {
      case 'register':
        if (typeof name !== 'string' || name.length < 2 || name.length > 48) return reply.code(422).send({ message: 'Invalid server name' });
        path = '/v1/host/servers'; body = JSON.stringify({ name, external_id: external }); break;
      case 'status': method = 'GET'; break;
      case 'claim': path += '/claim'; break;
      case 'rotate': path += '/key'; break;
      default: return reply.code(422).send({ message: 'Invalid action' });
    }
    try {
      const response = await fetch('https://wrapped.gg' + path, { method, body, headers: { Authorization: `Bearer ${partner}`, 'Content-Type': 'application/json', Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
      const contentType = response.headers.get('content-type') ?? '';
      const challenge = response.headers.get('cf-mitigated') === 'challenge';
      const diagnostic = { action, upstreamStatus: response.status, contentType, ray: response.headers.get('cf-ray') };
      reply.header('Cache-Control', 'no-store');
      if (challenge || (response.status >= 300 && response.status < 400) || !/application\/(?:[\w.+-]+\+)?json\b/i.test(contentType)) {
        request.log.warn(diagnostic, 'Unexpected Wrapped upstream response');
        await response.body?.cancel().catch(() => undefined);
        return reply.code(502).send({ code: challenge ? 'WRAPPED_UPSTREAM_CHALLENGE' : 'WRAPPED_UPSTREAM_RESPONSE', message: 'Wrapped service unavailable' });
      }
      const data = await response.json();
      if (!response.ok) {
        request.log.warn(diagnostic, 'Wrapped upstream rejected request');
        return reply.code(response.status).send({ code: 'WRAPPED_UPSTREAM_REJECTED', message: 'Wrapped service rejected the request' });
      }
      return reply.code(response.status).send(data);
    } catch (error) {
      const kind = error instanceof Error ? error.name : 'UnknownError';
      request.log.warn({ action, kind }, 'Wrapped upstream request failed');
      return reply.code(502).send({ code: 'WRAPPED_UPSTREAM_CONNECTION', message: 'Wrapped service unavailable' });
    }
  });
}
