import { BOT_COMMANDS } from './config.js';
import { Engine } from './engine.js';
import { D1Storage } from './storage.js';
import { callTelegram, handleUpdate } from './telegram.js';

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

function secureEqual(left, right) {
  const a = new TextEncoder().encode(String(left || ''));
  const b = new TextEncoder().encode(String(right || ''));
  if (!a.length || !b.length) return false;
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    diff |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return diff === 0;
}

function hasSetupAuth(request, env) {
  if (!env.SETUP_SECRET) return false;
  const value = request.headers.get('authorization') || '';
  if (!value.startsWith('Bearer ')) return false;
  return secureEqual(value.slice(7), env.SETUP_SECRET);
}

function configuredAdminIds(env) {
  return String(env.ADMIN_IDS || '')
    .split(/[\s,]+/)
    .filter((value) => /^\d+$/.test(value))
    .map(Number);
}

function errorSummary(error) {
  return {
    name: error?.name || 'Error',
    message: error?.message || 'Неизвестная ошибка',
    code: error?.code ?? null,
  };
}

async function buildEngine(env, storage) {
  const adminIds = new Set(await storage.listAdmins());
  for (const id of configuredAdminIds(env)) adminIds.add(id);
  return new Engine(storage, {
    adminIds,
    workshop: env.WORKSHOP,
    timezone: env.TIMEZONE,
    ownerClaimCode: env.OWNER_CLAIM_CODE,
  });
}

async function setupBot(request, env, url) {
  const me = await callTelegram(env, 'getMe');
  await callTelegram(env, 'setMyCommands', { commands: BOT_COMMANDS });
  await callTelegram(env, 'setWebhook', {
    url: new URL('/telegram/webhook', url).href,
    secret_token: env.WEBHOOK_SECRET,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: true,
  });
  const info = await callTelegram(env, 'getWebhookInfo');
  return {
    ok: true,
    bot: { id: me.id, username: me.username, link: me.username ? `https://t.me/${me.username}` : null },
    webhook: {
      url: info.url,
      pendingUpdateCount: info.pending_update_count,
      lastErrorDate: info.last_error_date ?? null,
      lastErrorMessage: info.last_error_message ?? null,
    },
  };
}

async function diagnostics(env, storage) {
  return {
    ok: true,
    configuration: {
      botToken: Boolean(env.BOT_TOKEN),
      webhookSecret: Boolean(env.WEBHOOK_SECRET),
      setupSecret: Boolean(env.SETUP_SECRET),
      ownerClaimCode: Boolean(env.OWNER_CLAIM_CODE),
      database: Boolean(env.DB),
    },
    ...(await storage.diagnostics()),
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/' && request.method === 'GET') {
        return json({ ok: true, service: 'zayavki-tihiy-klyuch' });
      }

      if (url.pathname === '/telegram/webhook') {
        if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405);
        if (!env.WEBHOOK_SECRET) return json({ ok: false, error: 'webhook is not configured' }, 503);
        const provided = request.headers.get('x-telegram-bot-api-secret-token');
        if (!secureEqual(provided, env.WEBHOOK_SECRET)) {
          return json({ ok: false, error: 'forbidden' }, 403);
        }
        let update;
        try {
          update = await request.json();
        } catch {
          return json({ ok: false, error: 'invalid json' }, 400);
        }
        const storage = new D1Storage(env.DB);
        let ok = false;
        try {
          const engine = await buildEngine(env, storage);
          ok = await handleUpdate(env, engine, update);
        } catch (error) {
          console.error('update failed:', error?.message || 'unknown error');
        }
        try {
          await storage.recordUpdate(update?.update_id, ok);
        } catch (error) {
          console.error('update journal failed:', error?.message || 'unknown error');
        }
        // Telegram не должен повторять уже обработанный update из-за ошибки доставки
        // одному из адресатов. Состояние и ошибки смотрим в журнале и diagnostics.
        return json({ ok: true });
      }

      if (url.pathname === '/setup') {
        if (request.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405);
        if (!hasSetupAuth(request, env)) return json({ ok: false, error: 'forbidden' }, 403);
        if (!env.BOT_TOKEN || !env.WEBHOOK_SECRET) {
          return json({ ok: false, error: 'bot secrets are not configured' }, 503);
        }
        try {
          return json(await setupBot(request, env, url));
        } catch (error) {
          console.error('setup failed:', error?.message || 'unknown error');
          return json({ ok: false, error: errorSummary(error) }, 502);
        }
      }

      if (url.pathname === '/diagnostics') {
        if (request.method !== 'GET') return json({ ok: false, error: 'method not allowed' }, 405);
        if (!hasSetupAuth(request, env)) return json({ ok: false, error: 'forbidden' }, 403);
        if (!env.DB) return json({ ok: false, error: 'database is not configured' }, 503);
        return json(await diagnostics(env, new D1Storage(env.DB)));
      }

      return json({ ok: false, error: 'not found' }, 404);
    } catch (error) {
      console.error('request failed:', error?.message || 'unknown error');
      return json({ ok: false, error: errorSummary(error) }, 500);
    }
  },
};
