import { execFile, spawn } from 'node:child_process';
import type { IncomingMessage } from 'node:http';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { AgentHostError, createAgentHostBridge } from './scripts/agentHostBridge.ts';
import { createActivityReader } from './scripts/localActivity.ts';

const loopbackHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
const loopbackAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function isLocalRequest(request: IncomingMessage) {
  const { host, origin, 'sec-fetch-site': site, 'x-jarvis-local': access } = request.headers;
  return Boolean(host && loopbackHost.test(host) && request.socket.remoteAddress &&
    loopbackAddresses.has(request.socket.remoteAddress) && access === '1' &&
    (!site || site === 'same-origin') && (!origin || origin === `http://${host}` || origin === `https://${host}`));
}

function validIdentifier(value: string | null): value is string {
  return value !== null && value.length > 0 && value.length <= 512 && !/^\s*-|[\u0000-\u001f\u007f]/.test(value);
}

function readJson(request: IncomingMessage, maxBytes = 64 * 1024) {
  return new Promise<unknown>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new AgentHostError(413, 'Сообщение слишком большое.'));
        request.destroy();
      } else chunks.push(chunk);
    });
    request.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new AgentHostError(400, 'Тело запроса должно быть JSON.')); }
    });
    request.on('error', reject);
  });
}

function agentApi(): Plugin {
  const bridge = createAgentHostBridge();
  return {
    name: 'agent-host-api',
    configureServer(server) {
      server.middlewares.use('/api/agent', (request, response) => {
        response.setHeader('Content-Type', 'application/json; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        response.setHeader('X-Content-Type-Options', 'nosniff');
        const reply = (code: number, body: unknown) => {
          if (response.destroyed || response.writableEnded) return;
          response.statusCode = code;
          response.end(JSON.stringify(body));
        };
        const failed = (error: unknown) => {
          if (error instanceof AgentHostError) reply(error.status, { error: error.message });
          else {
            server.config.logger.error(`Agent host: ${error instanceof Error ? error.message : String(error)}`);
            reply(502, { error: 'Агент-хост VS Code не ответил. Повторите попытку.' });
          }
        };
        if (!isLocalRequest(request)) {
          reply(403, { error: 'Управление агентами доступно только из локального приложения.' });
          return;
        }
        const target = request.url ?? '/';
        const [path] = target.split('?', 1);
        const expect = (method: string) => {
          if (request.method === method) return true;
          response.setHeader('Allow', method);
          reply(405, { error: `Нужен запрос ${method}.` });
          return false;
        };
        if (path === '/pending') {
          if (!expect('GET')) return;
          const session = new URLSearchParams(target.slice(path.length)).get('session');
          if (!validIdentifier(session)) {
            reply(400, { error: 'Не указан идентификатор сессии.' });
            return;
          }
          bridge.pending(session).then((requests) => reply(200, { requests }), failed);
          return;
        }
        if (path !== '/respond' && path !== '/send') {
          reply(404, { error: 'Такого действия нет.' });
          return;
        }
        if (!expect('POST')) return;
        if (!request.headers['content-type']?.startsWith('application/json')) {
          reply(415, { error: 'Нужен JSON.' });
          return;
        }
        readJson(request).then((body): Promise<object> => {
          const field = (name: string) => body !== null && typeof body === 'object' && name in body &&
            typeof (body as Record<string, unknown>)[name] === 'string' ? (body as Record<string, string>)[name] : null;
          const session = field('session');
          if (!validIdentifier(session)) throw new AgentHostError(400, 'Не указан идентификатор сессии.');
          if (path === '/respond') {
            const requestId = field('request');
            const option = field('option');
            if (!validIdentifier(requestId) || !option || option.length > 4096) {
              throw new AgentHostError(400, 'Не указан запрос или вариант ответа.');
            }
            return bridge.respond(session, requestId, option);
          }
          const message = field('text')?.trim();
          if (!message) throw new AgentHostError(400, 'Напишите сообщение.');
          if (message.length > 20000) throw new AgentHostError(413, 'Сообщение длиннее 20 000 символов.');
          return bridge.send(session, message);
        }).then((result) => reply(200, result), failed);
      });
    },
  };
}

function insightsApi(): Plugin {
  const readActivity = createActivityReader();
  return {
    name: 'copilot-insights-api',
    configureServer(server) {
      server.middlewares.use('/api/insights', (request, response) => {
        response.setHeader('Content-Type', 'application/json; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        response.setHeader('X-Content-Type-Options', 'nosniff');
        const fail = (code: number, error: string) => {
          response.statusCode = code;
          response.end(JSON.stringify({ error }));
        };
        const unavailable = (detail: string | number) => {
          server.config.logger.error(`Copilot Insights: ${detail}`);
          if (response.destroyed) return;
          if (response.headersSent) response.destroy();
          else fail(503, 'Copilot Insights недоступен. Проверьте локальный индекс и повторите.');
        };
        if (!isLocalRequest(request)) {
          fail(403, 'Copilot Insights доступен только из локального приложения.');
          return;
        }
        if (request.method !== 'GET') {
          response.setHeader('Allow', 'GET');
          fail(405, 'Разрешён только запрос чтения.');
          return;
        }

        const target = request.url ?? '/';
        const [path] = target.split('?', 1);
        const processOptions = { cwd: server.config.root, timeout: 20000 };
        const script = 'scripts/export_insights.py';
        if (path === '/activity') {
          readActivity().then((data) => {
            if (!response.destroyed) response.end(JSON.stringify(data));
          }, (error: unknown) => unavailable(error instanceof Error ? error.message : 'activity scan failed'));
          return;
        }
        if (path === '/history') {
          const params = new URLSearchParams(target.slice(path.length));
          const session = params.get('session');
          const chat = params.get('chat');
          if (!validIdentifier(session) || !validIdentifier(chat)) {
            fail(400, 'Не указан идентификатор сессии или чата.');
            return;
          }
          const child = spawn('python', [script, '--history', session, chat], {
            ...processOptions, stdio: ['ignore', 'pipe', 'ignore'],
          });
          response.on('close', () => {
            if (!response.writableFinished) child.kill();
          });
          child.on('error', (error) => unavailable(error.name));
          child.stdout.pipe(response, { end: false });
          child.on('close', (code, signal) => {
            if (response.destroyed || response.writableEnded) return;
            if (code === 0) response.end();
            else if (code === 3 && !response.headersSent) fail(404, 'Чат не найден в индексе Copilot Insights.');
            else unavailable(code ?? signal ?? 'history export failed');
          });
          return;
        }
        if (path !== '/') {
          fail(404, 'Такого ресурса Copilot Insights нет.');
          return;
        }

        execFile('python', [script, '--chat-links'],
          { ...processOptions, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
            if (error) unavailable(error.code ?? error.signal ?? 'export failed');
            else if (!response.destroyed) response.end(stdout);
        });
      });
    },
  };
}

export default defineConfig({ base: './', server: { host: '127.0.0.1' }, plugins: [react(), insightsApi(), agentApi()] });
