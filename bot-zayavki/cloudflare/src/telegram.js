// Telegram-адаптер: превращает Turn в вызовы Bot API и обрабатывает Update.

export class TelegramApiError extends Error {
  constructor(method, description, code) {
    super(`Telegram ${method}: ${description}`);
    this.name = 'TelegramApiError';
    this.method = method;
    this.code = code;
    this.description = description;
  }
}

function apiBase(env) {
  return env.TELEGRAM_API_BASE || 'https://api.telegram.org';
}

export async function callTelegram(env, method, params = {}) {
  if (!env.BOT_TOKEN) throw new Error('BOT_TOKEN не настроен');
  let response;
  try {
    response = await fetch(`${apiBase(env)}/bot${env.BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(12000),
    });
  } catch (error) {
    throw new TelegramApiError(method, `сеть недоступна (${error?.message || 'fetch error'})`, 0);
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new TelegramApiError(method, `HTTP ${response.status}, не JSON`, response.status);
  }
  if (!data?.ok) {
    throw new TelegramApiError(method, data?.description || `HTTP ${response.status}`, data?.error_code || response.status);
  }
  return data.result;
}

export function replyMarkup(buttons) {
  if (!buttons || !buttons.length) return undefined;
  return {
    inline_keyboard: buttons.map((row) =>
      row.map((item) => ({ text: item.text, callback_data: item.data })),
    ),
  };
}

export async function sendOutgoing(env, chatId, outgoing) {
  const params = { chat_id: chatId, text: outgoing.text };
  const markup = replyMarkup(outgoing.buttons);
  if (markup) params.reply_markup = markup;
  return callTelegram(env, 'sendMessage', params);
}

function logFailure(error) {
  console.error('telegram delivery failed:', error?.message || 'unknown error');
}

/**
 * Отправляет ответ пользователю и уведомления. Первое сообщение ответа на
 * callback редактирует исходное сообщение. Ошибка одного адресата не мешает
 * доставить остальные сообщения.
 */
export async function deliverTurn(env, userId, turn, editSource = null) {
  let allOk = true;
  for (let index = 0; index < turn.messages.length; index += 1) {
    const outgoing = turn.messages[index];
    try {
      if (index === 0 && editSource) {
        const params = {
          chat_id: editSource.chatId,
          message_id: editSource.messageId,
          text: outgoing.text,
        };
        const markup = replyMarkup(outgoing.buttons);
        if (markup) params.reply_markup = markup;
        try {
          await callTelegram(env, 'editMessageText', params);
        } catch (error) {
          if (error instanceof TelegramApiError && /message is not modified/i.test(error.description || '')) {
            continue;
          }
          // Исходное сообщение могло быть удалено или слишком старым. Новый ответ
          // отправляем отдельным сообщением, как и Python-версия.
          await sendOutgoing(env, userId, outgoing);
        }
      } else {
        await sendOutgoing(env, userId, outgoing);
      }
    } catch (error) {
      allOk = false;
      logFailure(error);
    }
  }
  for (const notification of turn.notifications) {
    try {
      await sendOutgoing(env, notification.userId, notification.message);
    } catch (error) {
      allOk = false;
      logFailure(error);
    }
  }
  return allOk;
}

async function answerCallback(env, callbackQueryId) {
  try {
    await callTelegram(env, 'answerCallbackQuery', { callback_query_id: callbackQueryId });
  } catch (error) {
    // Просроченный callback уже нельзя погасить, но сам ответ всё равно отправляем.
    logFailure(error);
  }
}

export async function handleUpdate(env, engine, update) {
  if (!update || typeof update !== 'object') return true;

  if (update.callback_query && typeof update.callback_query === 'object') {
    const query = update.callback_query;
    if (!query.id || !query.from || query.from.is_bot) return true;
    await answerCallback(env, query.id);
    const chat = query.message?.chat;
    if (!chat || chat.type !== 'private' || query.from.id !== chat.id) return true;
    const turn = await engine.handleCallback(Number(query.from.id), String(query.data || ''));
    return deliverTurn(env, chat.id, turn, { chatId: chat.id, messageId: query.message.message_id });
  }

  if (update.message && typeof update.message === 'object') {
    const message = update.message;
    if (!message.from || message.from.is_bot) return true;
    if (!message.chat || message.chat.type !== 'private' || message.from.id !== message.chat.id) return true;
    if (typeof message.text !== 'string' || !message.text) return true;
    const turn = await engine.handleText(Number(message.from.id), message.text);
    return deliverTurn(env, message.chat.id, turn);
  }

  return true;
}
