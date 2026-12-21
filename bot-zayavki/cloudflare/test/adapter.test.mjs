import test from 'node:test';
import assert from 'node:assert/strict';

import { deliverTurn, handleUpdate } from '../src/telegram.js';

function captureFetch(responder) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const method = String(url).split('/').pop();
    const params = init.body ? JSON.parse(String(init.body)) : {};
    calls.push({ method, params });
    return responder(method, params);
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

function apiOk(result = { message_id: 1 }) {
  return new Response(JSON.stringify({ ok: true, result }));
}

test('если исходное сообщение не редактируется, ответ уходит новым сообщением', async () => {
  const fake = captureFetch((method) => {
    if (method === 'editMessageText') {
      return new Response(
        JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: message to edit not found' }),
      );
    }
    return apiOk();
  });
  try {
    const turn = {
      messages: [{ text: 'Первый ответ', buttons: [] }, { text: 'Второй ответ', buttons: [] }],
      notifications: [],
    };
    const ok = await deliverTurn(
      { BOT_TOKEN: '123:test' },
      700,
      turn,
      { chatId: 700, messageId: 42 },
    );
    assert.equal(ok, true);
    assert.deepEqual(fake.calls.map((item) => item.method), ['editMessageText', 'sendMessage', 'sendMessage']);
    assert.equal(fake.calls[1].params.text, 'Первый ответ');
    assert.equal(fake.calls[2].params.text, 'Второй ответ');
  } finally {
    fake.restore();
  }
});

test('ошибка доставки одному адресату не останавливает остальные уведомления', async () => {
  const fake = captureFetch((method, params) => {
    if (method === 'sendMessage' && params.chat_id === 500) {
      return new Response(JSON.stringify({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }));
    }
    return apiOk();
  });
  try {
    const turn = {
      messages: [{ text: 'Клиенту', buttons: [] }],
      notifications: [
        { userId: 500, message: { text: 'Админу 1', buttons: [] } },
        { userId: 501, message: { text: 'Админу 2', buttons: [] } },
      ],
    };
    const ok = await deliverTurn({ BOT_TOKEN: '123:test' }, 700, turn);
    assert.equal(ok, false);
    assert.equal(fake.calls.length, 3);
    assert.equal(fake.calls[2].params.chat_id, 501);
    assert.equal(fake.calls[2].params.text, 'Админу 2');
  } finally {
    fake.restore();
  }
});

test('сообщение от бота и группа не запускают движок', async () => {
  const fake = captureFetch(() => apiOk());
  try {
    let invoked = 0;
    const engine = {
      async handleText() {
        invoked += 1;
        return { messages: [], notifications: [] };
      },
      async handleCallback() {
        invoked += 1;
        return { messages: [], notifications: [] };
      },
    };
    const env = { BOT_TOKEN: '123:test' };
    await handleUpdate(env, engine, { message: { from: { id: 1, is_bot: true }, chat: { id: 1, type: 'private' }, text: '/start' } });
    await handleUpdate(env, engine, { message: { from: { id: 1, is_bot: false }, chat: { id: 1, type: 'supergroup' }, text: '/start' } });
    await handleUpdate(env, engine, { edited_message: { text: '/start' } });
    assert.equal(invoked, 0);
    assert.equal(fake.calls.length, 0);
  } finally {
    fake.restore();
  }
});
