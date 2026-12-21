import test from 'node:test';
import assert from 'node:assert/strict';

import { Engine } from '../src/engine.js';
import { D1Storage, SlotTakenError } from '../src/storage.js';
import { SqliteD1 } from './helpers.mjs';

const NOW = new Date('2026-12-21T03:00:00Z');
const OWNER_CODE = 'test-owner-code-123';

function allButtons(turn) {
  return turn.messages.flatMap((message) => message.buttons.flat());
}

function dataOf(turn, prefix) {
  const found = allButtons(turn).find((item) => item.data.startsWith(prefix));
  assert.ok(found, `нет кнопки ${prefix}`);
  return found.data;
}

function makeEngine(storage, adminIds = []) {
  return new Engine(storage, { adminIds, nowFn: () => NOW, ownerClaimCode: OWNER_CODE });
}

async function claimOwner(storage, userId = 500) {
  const engine = makeEngine(storage);
  const turn = await engine.handleText(userId, `/owner ${OWNER_CODE}`);
  assert.match(turn.messages[0].text, /назначены мастером/);
  return makeEngine(storage, await storage.listAdmins());
}

async function beginBooking(engine, userId, serviceId, time) {
  let turn = await engine.handleText(userId, '/start');
  assert.ok(allButtons(turn).some((item) => item.data === `svc:${serviceId}`));
  turn = await engine.handleCallback(userId, `svc:${serviceId}`);
  const day = dataOf(turn, 'date:');
  turn = await engine.handleCallback(userId, day);
  assert.ok(allButtons(turn).some((item) => item.data === `time:${time}`), `нет окна ${time}`);
  turn = await engine.handleCallback(userId, `time:${time}`);
  assert.match(turn.messages[0].text, /Как к вам обращаться/);
  return day;
}

async function fillContacts(engine, userId, name = 'Анна Петрова', phone = '+7 913 000-00-00') {
  let turn = await engine.handleText(userId, name);
  assert.match(turn.messages[0].text, /Теперь оставьте телефон/);
  turn = await engine.handleText(userId, phone);
  assert.match(turn.messages[0].text, /Проверьте заявку/);
  return turn;
}

async function bookCompletely(engine, userId, serviceId, time, name) {
  await beginBooking(engine, userId, serviceId, time);
  await fillContacts(engine, userId, name);
  return engine.handleCallback(userId, 'confirm');
}

test('SQLite-хранилище атомарно не даёт занять пересекающееся окно', async () => {
  const storage = new D1Storage(new SqliteD1());
  const base = {
    userId: 1,
    serviceId: 'diagnostics',
    date: '2026-12-21',
    time: '10:00',
    durationMin: 30,
    name: 'Тест',
    phone: '+79000000000',
  };
  const first = await storage.addBooking({ ...base, serviceId: 'cleaning', durationMin: 60 });
  assert.equal(first.status, 'new');
  await assert.rejects(() => storage.addBooking({ ...base, userId: 2 }), SlotTakenError);
  await assert.rejects(
    () => storage.addBooking({ ...base, userId: 2, time: '10:30' }),
    SlotTakenError,
  );
  const next = await storage.addBooking({ ...base, userId: 2, time: '11:00', durationMin: 30 });
  assert.equal(next.time, '11:00');
  assert.equal((await storage.listActive()).length, 2);
});

test('привязка мастера работает один раз и требует верный код', async () => {
  const storage = new D1Storage(new SqliteD1());
  const engine = makeEngine(storage);
  let turn = await engine.handleText(500, '/owner wrong');
  assert.match(turn.messages[0].text, /не подошёл/);
  assert.equal((await storage.listAdmins()).length, 0);
  turn = await engine.handleText(500, `/owner ${OWNER_CODE}`);
  assert.match(turn.messages[0].text, /назначены мастером/);
  assert.deepEqual(await storage.listAdmins(), [500]);
  turn = await engine.handleText(600, `/owner ${OWNER_CODE}`);
  assert.match(turn.messages[0].text, /уже назначен/);
  assert.deepEqual(await storage.listAdmins(), [500]);
  turn = await makeEngine(storage, await storage.listAdmins()).handleText(500, '/admin');
  assert.match(turn.messages[0].text, /Активных заявок нет/);
  turn = await makeEngine(storage, await storage.listAdmins()).handleText(600, '/admin');
  assert.match(turn.messages[0].text, /только мастеру/);
});

test('запись проходит весь диалог, сохраняется между вызовами и уведомляет мастеров', async () => {
  const storage = new D1Storage(new SqliteD1());
  let engine = await claimOwner(storage);
  await beginBooking(engine, 1001, 'strap', '10:30');
  // Новый экземпляр движка имитирует следующий serverless-вызов.
  engine = makeEngine(storage, await storage.listAdmins());
  let turn = await fillContacts(engine, 1001, 'Анна Петрова', '+7 913 000-00-00');
  assert.match(turn.messages[0].text, /Замена ремешка/);
  assert.match(turn.messages[0].text, /\+79130000000/);
  assert.match(turn.messages[0].text, /пн, 21\.12, 10:30/);

  turn = await engine.handleCallback(1001, 'confirm');
  assert.match(turn.messages[0].text, /Заявка №1 создана/);
  assert.match(turn.messages[0].text, /Мастер подтвердит запись/);
  assert.equal(turn.notifications.length, 1);
  assert.equal(turn.notifications[0].userId, 500);
  assert.match(turn.notifications[0].message.text, /Новая заявка №1/);
  assert.match(turn.notifications[0].message.text, /Анна Петрова/);
  assert.ok(turn.notifications[0].message.buttons[0].some((item) => item.data === 'adm:confirm:1'));

  const saved = await storage.get(1);
  assert.equal(saved.status, 'new');
  assert.equal(saved.userId, 1001);
  assert.equal(saved.durationMin, 20);
  assert.equal(await storage.getDialog(1001).then((dialog) => dialog.step), 'idle');

  turn = await engine.handleText(1001, '/my');
  assert.match(turn.messages[0].text, /№1 · Замена ремешка/);
  assert.match(turn.messages[0].text, /новая/);
  assert.ok(turn.messages[0].buttons.flat().some((item) => item.data === 'cancel:1'));

  turn = await engine.handleCallback(1001, 'cancel:1');
  assert.match(turn.messages[0].text, /Запись №1 отменена/);
  assert.equal((await storage.get(1)).status, 'cancelled');
  assert.ok(turn.notifications.some((item) => /Клиент отменил запись №1/.test(item.message.text)));
  turn = await engine.handleText(1001, '/my');
  assert.match(turn.messages[0].text, /нет активных записей/);
  // Отменённое окно снова доступно.
  turn = await engine.handleCallback(1002, 'svc:strap');
  turn = await engine.handleCallback(1002, 'date:2026-12-21');
  assert.ok(turn.messages[0].buttons.flat().some((item) => item.data === 'time:10:30'));
});

test('подтверждение и отмена мастером меняют статус и уведомляют клиента', async () => {
  const storage = new D1Storage(new SqliteD1());
  const engine = await claimOwner(storage);
  let turn = await bookCompletely(engine, 1001, 'diagnostics', '10:30', 'Иван Петров');
  assert.match(turn.messages[0].text, /Заявка №1 создана/);

  turn = await engine.handleCallback(500, 'adm:list');
  assert.match(turn.messages[0].text, /Заявки мастерской/);
  assert.match(turn.messages[0].text, /№1 · Диагностика · новая/);
  assert.match(turn.messages[0].text, /Иван Петров, \+79130000000/);
  assert.ok(turn.messages[0].buttons.flat().some((item) => item.data === 'adm:confirm:1'));

  turn = await engine.handleCallback(500, 'adm:confirm:1');
  assert.match(turn.messages[0].text, /Заявка №1 подтверждена/);
  assert.match(turn.messages[0].text, /подтверждена/);
  const clientNote = turn.notifications.find((item) => item.userId === 1001);
  assert.ok(clientNote);
  assert.match(clientNote.message.text, /Мастер подтвердил вашу запись №1/);
  assert.match(clientNote.message.text, /Ждём вас/);
  assert.equal((await storage.get(1)).status, 'confirmed');

  turn = await engine.handleCallback(500, 'adm:confirm:1');
  assert.match(turn.messages[0].text, /уже подтверждена/);
  assert.equal(turn.notifications.length, 0);

  turn = await engine.handleCallback(500, 'adm:cancel:1');
  assert.match(turn.messages[0].text, /Заявка №1 отменена/);
  const cancelNote = turn.notifications.find((item) => item.userId === 1001);
  assert.ok(cancelNote);
  assert.match(cancelNote.message.text, /Мастер отменил запись №1/);
  assert.equal((await storage.get(1)).status, 'cancelled');

  turn = await engine.handleCallback(500, 'adm:cancel:1');
  assert.match(turn.messages[0].text, /уже отменена/);
  assert.equal(turn.notifications.length, 0);

  turn = await engine.handleCallback(500, 'adm:confirm:999');
  assert.match(turn.messages[0].text, /не найдена/);
  turn = await engine.handleCallback(500, 'adm:confirm:abc');
  assert.match(turn.messages[0].text, /Неизвестное действие мастера/);
  turn = await engine.handleCallback(1001, 'adm:list');
  assert.match(turn.messages[0].text, /только мастеру/);
});

test('валидация имени и телефона не пускает черновик дальше', async () => {
  const storage = new D1Storage(new SqliteD1());
  const engine = makeEngine(storage);
  await beginBooking(engine, 1001, 'strap', '10:30');
  let turn = await engine.handleText(1001, 'А');
  assert.match(turn.messages[0].text, /имя от 2 до 60/);
  assert.equal((await storage.getDialog(1001)).step, 'name');
  turn = await engine.handleText(1001, '   ');
  assert.match(turn.messages[0].text, /имя от 2 до 60/);
  turn = await engine.handleText(1001, 'Анна');
  assert.equal((await storage.getDialog(1001)).step, 'phone');
  turn = await engine.handleText(1001, '123');
  assert.match(turn.messages[0].text, /Не получается разобрать номер/);
  assert.equal((await storage.getDialog(1001)).step, 'phone');
});

test('если окно заняли до подтверждения, движок предлагает другое время', async () => {
  const storage = new D1Storage(new SqliteD1());
  const engine = await claimOwner(storage);
  let turn = await beginBooking(engine, 1001, 'strap', '10:30');
  await fillContacts(engine, 1001, 'Анна Петрова');
  const claimed = await storage.addBooking({
    userId: 777,
    serviceId: 'strap',
    date: '2026-12-21',
    time: '10:30',
    durationMin: 20,
    name: 'Другой клиент',
    phone: '+79000000000',
  });
  assert.equal(claimed.id, 1);
  turn = await engine.handleCallback(1001, 'confirm');
  assert.match(turn.messages[0].text, /Это время только что заняли/);
  assert.equal(turn.notifications.length, 0);
  assert.equal((await storage.getDialog(1001)).step, 'choose_time');
  assert.equal((await storage.listActive()).length, 1);
});

test('устаревшие кнопки, /cancel и /forget не оставляют данных', async () => {
  const storage = new D1Storage(new SqliteD1());
  const engine = await claimOwner(storage);
  let turn = await engine.handleText(1001, 'привет');
  assert.match(turn.messages[0].text, /не понял сообщение/);
  turn = await engine.handleCallback(1001, 'confirm:лишнее');
  assert.match(turn.messages[0].text, /уже неактуальна/);
  turn = await engine.handleCallback(1001, 'svc:unknown');
  assert.match(turn.messages[0].text, /Услуга не найдена/);
  turn = await engine.handleText(1001, '/help');
  assert.match(turn.messages[0].text, /\/start - новая запись/);
  turn = await engine.handleText(1001, '/нетакой');
  assert.match(turn.messages[0].text, /Неизвестная команда/);

  await beginBooking(engine, 1001, 'strap', '10:30');
  turn = await engine.handleText(1001, '/cancel');
  assert.match(turn.messages[0].text, /Черновик записи удалён/);
  assert.equal((await storage.getDialog(1001)).step, 'idle');
  turn = await engine.handleText(1001, '/cancel');
  assert.match(turn.messages[0].text, /нечего отменять/);

  await bookCompletely(engine, 1001, 'diagnostics', '11:00', 'Анна Петрова');
  assert.equal((await storage.listForUser(1001)).length, 1);
  turn = await engine.handleText(1001, '/forget');
  assert.match(turn.messages[0].text, /Удалено записей: 1/);
  assert.equal((await storage.listForUser(1001)).length, 0);
  assert.equal((await storage.getDialog(1001)).step, 'idle');
  // Мастер не потерял права после /forget клиента.
  assert.deepEqual(await storage.listAdmins(), [500]);
});

test('журнал мастера показывает по восемь заявок на странице', async () => {
  const storage = new D1Storage(new SqliteD1());
  const engine = await claimOwner(storage);
  for (let index = 0; index < 9; index += 1) {
    const hour = 10 + Math.floor(index / 2);
    const minute = index % 2 === 0 ? '00' : '30';
    await storage.addBooking({
      userId: 2000 + index,
      serviceId: 'strap',
      date: '2026-12-22',
      time: `${String(hour).padStart(2, '0')}:${minute}`,
      durationMin: 20,
      name: `Клиент ${index + 1}`,
      phone: '+79000000000',
    });
  }
  let turn = await engine.handleText(500, '/admin');
  assert.match(turn.messages[0].text, /страница 1 из 2/);
  assert.equal(turn.messages[0].text.includes('№9'), false);
  assert.ok(turn.messages[0].buttons.flat().some((item) => item.data === 'adm:list:8'));
  turn = await engine.handleCallback(500, 'adm:list:8');
  assert.match(turn.messages[0].text, /страница 2 из 2/);
  assert.match(turn.messages[0].text, /№9 · Замена ремешка/);
});
