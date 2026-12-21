import test from 'node:test';
import assert from 'node:assert/strict';

import worker from '../src/index.js';
import { SqliteD1, installTelegramMock } from './helpers.mjs';

const SECRET = 'webhook-test-secret';
const SETUP_SECRET = 'setup-test-secret';
const OWNER_CODE = 'owner-test-code';

function makeEnv() {
  return {
    DB: new SqliteD1(),
    BOT_TOKEN: '123456:test-token-not-real',
    WEBHOOK_SECRET: SECRET,
    SETUP_SECRET,
    OWNER_CLAIM_CODE: OWNER_CODE,
    WORKSHOP: 'Мастерская «Тихий ключ»',
    TIMEZONE: 'Asia/Novosibirsk',
  };
}

function webhook(update, secret = SECRET) {
  return new Request('https://worker.example/telegram/webhook', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-telegram-bot-api-secret-token': secret,
    },
    body: JSON.stringify(update),
  });
}

function privateMessage(updateId, userId, text) {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      from: { id: userId, is_bot: false },
      chat: { id: userId, type: 'private' },
      text,
    },
  };
}

function callback(updateId, userId, data, messageId = 77) {
  return {
    update_id: updateId,
    callback_query: {
      id: `callback-${updateId}`,
      from: { id: userId, is_bot: false },
      message: { message_id: messageId, chat: { id: userId, type: 'private' } },
      data,
    },
  };
}

test('маршруты воркера, секрет вебхука и приватный диалог', async () => {
  const mock = installTelegramMock();
  try {
    const env = makeEnv();
    let response = await worker.fetch(new Request('https://worker.example/'), env);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);

    response = await worker.fetch(webhook(privateMessage(1, 700, '/start'), 'wrong'), env);
    assert.equal(response.status, 403);
    assert.equal(mock.calls.length, 0);

    response = await worker.fetch(webhook(privateMessage(1, 700, '/start')), env);
    assert.equal(response.status, 200);
    assert.equal(mock.calls.length, 1);
    assert.equal(mock.calls[0].method, 'sendMessage');
    assert.equal(mock.calls[0].params.chat_id, 700);
    assert.match(mock.calls[0].params.text, /Здравствуйте/);
    const keyboard = mock.calls[0].params.reply_markup.inline_keyboard.flat();
    assert.ok(keyboard.some((item) => item.callback_data === 'svc:diagnostics'));

    // Некорректный секрет diagnostics не раскрывает никаких данных.
    response = await worker.fetch(new Request('https://worker.example/diagnostics'), env);
    assert.equal(response.status, 403);
    response = await worker.fetch(
      new Request('https://worker.example/diagnostics', {
        headers: { authorization: `Bearer ${SETUP_SECRET}` },
      }),
      env,
    );
    let status = await response.json();
    assert.deepEqual(status.lastUpdate, { id: 1, at: status.lastUpdate.at, ok: true });
    assert.equal(status.bookings.total, 0);
    assert.equal(status.configuration.botToken, true);
    assert.equal('BOT_TOKEN' in status, false);

    // Сообщение из группы игнорируется и не попадает в Bot API.
    const callsBefore = mock.calls.length;
    response = await worker.fetch(
      webhook({
        update_id: 2,
        message: {
          message_id: 2,
          from: { id: 700, is_bot: false },
          chat: { id: -100, type: 'group' },
          text: '/start',
        },
      }),
      env,
    );
    assert.equal(response.status, 200);
    assert.equal(mock.calls.length, callsBefore);
  } finally {
    mock.restore();
  }
});

test('setup вызывает getMe, команды и вебхук; /owner назначает мастера один раз', async () => {
  const mock = installTelegramMock();
  try {
    const env = makeEnv();
    let response = await worker.fetch(
      new Request('https://worker.example/setup', {
        method: 'POST',
        headers: { authorization: 'Bearer wrong' },
      }),
      env,
    );
    assert.equal(response.status, 403);

    response = await worker.fetch(
      new Request('https://worker.example/setup', {
        method: 'POST',
        headers: { authorization: `Bearer ${SETUP_SECRET}` },
      }),
      env,
    );
    assert.equal(response.status, 200);
    const setup = await response.json();
    assert.equal(setup.ok, true);
    assert.equal(setup.bot.username, 'test_bot');
    assert.equal(setup.bot.link, 'https://t.me/test_bot');
    assert.deepEqual(
      mock.calls.map((item) => item.method),
      ['getMe', 'setMyCommands', 'setWebhook', 'getWebhookInfo'],
    );
    assert.equal(mock.calls[2].params.url, 'https://worker.example/telegram/webhook');
    assert.equal(mock.calls[2].params.secret_token, SECRET);
    assert.deepEqual(mock.calls[2].params.allowed_updates, ['message', 'callback_query']);
    assert.ok(mock.calls[1].params.commands.some((item) => item.command === 'admin'));
    assert.equal('BOT_TOKEN' in setup, false);

    await worker.fetch(webhook(privateMessage(10, 500, `/owner ${OWNER_CODE}`)), env);
    assert.match(mock.calls.at(-1).params.text, /назначены мастером/);
    let diagnostics = await worker.fetch(
      new Request('https://worker.example/diagnostics', {
        headers: { authorization: `Bearer ${SETUP_SECRET}` },
      }),
      env,
    ).then((res) => res.json());
    assert.equal(diagnostics.admins, 1);
    assert.equal(diagnostics.lastUpdate.ok, true);

    await worker.fetch(webhook(privateMessage(11, 600, `/owner ${OWNER_CODE}`)), env);
    assert.match(mock.calls.at(-1).params.text, /уже назначен/);
    diagnostics = await worker.fetch(
      new Request('https://worker.example/diagnostics', {
        headers: { authorization: `Bearer ${SETUP_SECRET}` },
      }),
      env,
    ).then((res) => res.json());
    assert.equal(diagnostics.admins, 1);

    await worker.fetch(webhook(privateMessage(12, 500, '/admin')), env);
    assert.match(mock.calls.at(-1).params.text, /Активных заявок нет/);
    await worker.fetch(webhook(privateMessage(13, 600, '/admin')), env);
    assert.match(mock.calls.at(-1).params.text, /только мастеру/);
  } finally {
    mock.restore();
  }
});

test('callback гасит кнопку, редактирует сообщение и показывает услуги', async () => {
  const mock = installTelegramMock();
  try {
    const env = makeEnv();
    await worker.fetch(webhook(privateMessage(20, 700, '/start')), env);
    mock.calls.length = 0;
    const response = await worker.fetch(webhook(callback(21, 700, 'svc:diagnostics', 77)), env);
    assert.equal(response.status, 200);
    assert.equal(mock.calls[0].method, 'answerCallbackQuery');
    assert.equal(mock.calls[0].params.callback_query_id, 'callback-21');
    assert.equal(mock.calls[1].method, 'editMessageText');
    assert.equal(mock.calls[1].params.chat_id, 700);
    assert.equal(mock.calls[1].params.message_id, 77);
    assert.match(mock.calls[1].params.text, /Диагностика · 30 мин/);
    assert.match(mock.calls[1].params.text, /Выберите день/);
    assert.ok(mock.calls[1].params.reply_markup.inline_keyboard.flat().some((item) => item.callback_data.startsWith('date:')));
  } finally {
    mock.restore();
  }
});

test('воркер не принимает некорректный JSON и не раскрывает ошибки конфигурации', async () => {
  const env = makeEnv();
  env.WEBHOOK_SECRET = '';
  let response = await worker.fetch(webhook(privateMessage(1, 700, '/start'), 'anything'), env);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'webhook is not configured');
  env.WEBHOOK_SECRET = SECRET;
  response = await worker.fetch(
    new Request('https://worker.example/telegram/webhook', {
      method: 'POST',
      headers: { 'x-telegram-bot-api-secret-token': SECRET, 'content-type': 'application/json' },
      body: '{',
    }),
    env,
  );
  assert.equal(response.status, 400);
});
