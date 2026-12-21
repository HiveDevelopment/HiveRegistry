import { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { authorizeWrapped } from './wrapped-enrollment.js';

// Installation credentials are generated locally and enrolled on first registration.
export async function wrappedRoutes(app: FastifyInstance) {
  app.post<{ Body: { cell?: string; name?: string; action?: string } }>('/', async (request, reply) => {
    const partner = process.env.WRAPPED_PARTNER_TOKEN;
    if (process.env.WRAPPED_ENABLED !== 'true' || !partner) return reply.code(503).send({ message: 'Wrapped is unavailable' });
    const token = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? '';
    const hash = createHash('sha256').update(token).digest();
    const { cell, name, action } = request.body ?? {};
    if (typeof cell !== 'string' || !/^[a-f0-9-]{36}$/i.test(cell)) return reply.code(422).send({ message: 'Invalid cell identifier' });
    if (!['register', 'status', 'claim', 'rotate'].includes(action ?? '')) return reply.code(422).send({ message: 'Invalid action' });
    if (action === 'register' && (typeof name !== 'string' || name.length < 2 || name.length > 48)) return reply.code(422).send({ message: 'Invalid server name' });
    try {
      const status = authorizeWrapped(token, request.ip, cell.toLowerCase(), action!);
      if (status !== 200) return reply.code(status).send({ message: 'Wrapped installation or quota unavailable' });
    } catch { return reply.code(503).send({ message: 'Wrapped enrollment storage unavailable' }); }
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
      const response = await fetch('https://wrapped.gg' + path, { method, body, headers: { Authorization: `Bearer ${partner}`, 'Content-Type': 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000) });
      const data = await response.json();
      reply.header('Cache-Control', 'no-store');
      return reply.code(response.status).send(data);
    } catch { return reply.code(502).send({ message: 'Wrapped service unavailable' }); }
  });
}
