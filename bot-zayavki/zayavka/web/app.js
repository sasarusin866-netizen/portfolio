/* Веб-песочница «Заявки». Без фреймворков: чат, журнал и опрос состояния. */
(() => {
  'use strict';

  const POLL_MS = 2500;
  const chatLog = document.getElementById('chat-log');
  const chatStatus = document.getElementById('chat-status');
  const chatStatusText = document.getElementById('chat-status-text');
  const chatForm = document.getElementById('chat-form');
  const chatInput = document.getElementById('chat-input');
  const chatSend = document.getElementById('chat-send');
  const chatError = document.getElementById('chat-error');
  const chatErrorText = document.getElementById('chat-error-text');
  const chatRetry = document.getElementById('chat-retry');
  const newDialog = document.getElementById('new-dialog');
  const journalList = document.getElementById('journal-list');
  const journalCounts = document.getElementById('journal-counts');
  const journalError = document.getElementById('journal-error');
  const journalErrorText = document.getElementById('journal-error-text');
  const journalRetry = document.getElementById('journal-retry');
  const refreshJournal = document.getElementById('refresh-journal');

  const state = {
    sid: null,
    busy: false,
    starting: false,
    polling: false,
    retryAction: null,
    pollErrorShown: false,
  };

  class ApiError extends Error {
    constructor(status, message) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
    }
  }

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function setStatus(text, mode) {
    chatStatusText.textContent = text;
    chatStatus.dataset.state = mode;
  }

  function syncControls() {
    const ready = Boolean(state.sid) && !state.busy;
    chatInput.disabled = !ready;
    chatSend.disabled = !ready;
    refreshJournal.disabled = !ready;
    newDialog.disabled = state.busy;
  }

  function setBusy(value) {
    state.busy = value;
    syncControls();
  }

  function showChatError(message) {
    chatErrorText.textContent = message;
    chatError.hidden = false;
  }

  function hideChatError() {
    chatError.hidden = true;
  }

  function showJournalError(message) {
    journalErrorText.textContent = message;
    journalError.hidden = false;
  }

  function hideJournalError() {
    journalError.hidden = true;
  }

  function scrollChat() {
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  function showChatSkeleton() {
    chatLog.replaceChildren();
    const one = node('div', 'skeleton bubble-left');
    const two = node('div', 'skeleton bubble-left bubble-short');
    const three = node('div', 'skeleton bubble-left bubble-mid');
    const note = node('p', 'loading-note', 'Открываем диалог. Сейчас появится приветствие.');
    one.setAttribute('aria-hidden', 'true');
    two.setAttribute('aria-hidden', 'true');
    three.setAttribute('aria-hidden', 'true');
    chatLog.append(one, two, three, note);
  }

  function showJournalSkeleton() {
    journalList.replaceChildren();
    const one = node('div', 'skeleton journal-skeleton');
    const two = node('div', 'skeleton journal-skeleton');
    const note = node('p', 'loading-note', 'Проверяем, есть ли заявки.');
    one.setAttribute('aria-hidden', 'true');
    two.setAttribute('aria-hidden', 'true');
    journalList.append(one, two, note);
    journalCounts.textContent = 'Загрузка журнала…';
  }

  function showChatLoadFailure() {
    chatLog.replaceChildren(
      node('p', 'loading-note', 'Диалог не открылся. Нажмите «Повторить», когда сервер будет доступен.')
    );
  }

  function showJournalLoadFailure() {
    journalList.replaceChildren(
      node('p', 'loading-note', 'Журнал не загрузился. Нажмите «Повторить» после ответа сервера.')
    );
    journalCounts.textContent = 'Журнал не загружен';
  }

  function appendMessage(message, options) {
    const opts = options || {};
    const hasButtons = Array.isArray(message.buttons) && message.buttons.length > 0;

    const wrapper = node('div', 'msg msg-bot');
    wrapper.appendChild(node('p', 'msg-bubble', message.text));
    if (hasButtons) {
      const actions = node('div', 'msg-actions');
      for (const row of message.buttons) {
        const rowNode = node('div', 'msg-actions-row');
        for (const button of row) {
          const element = node('button', 'inline-btn js-inline', button.text);
          element.type = 'button';
          element.dataset.data = button.data;
          element.addEventListener('click', onInlineClick);
          rowNode.appendChild(element);
        }
        actions.appendChild(rowNode);
      }
      wrapper.appendChild(actions);
    }
    chatLog.appendChild(wrapper);
  }

  function appendMessages(messages, options) {
    const opts = options || {};
    if (opts.staleOldButtons !== false && messages && messages.length > 0) disableOldInlineButtons();
    for (const message of messages || []) {
      appendMessage(message, { staleOldButtons: opts.staleOldButtons !== false });
    }
    scrollChat();
  }

  function disableOldInlineButtons() {
    chatLog.querySelectorAll('.js-inline:not(:disabled)').forEach((button) => {
      button.disabled = true;
    });
  }

  function appendUserMessage(text) {
    const wrapper = node('div', 'msg msg-user');
    wrapper.appendChild(node('p', 'msg-bubble', text));
    chatLog.appendChild(wrapper);
    scrollChat();
  }

  function appendInbox(messages) {
    if (!messages || messages.length === 0) return;
    for (const message of messages) appendMessage(message, { staleOldButtons: false });
    scrollChat();
  }

  function formatPhone(raw) {
    const text = String(raw || '');
    if (!/^\+7\d{10}$/.test(text)) return text;
    return '+7 ' + text.slice(2, 5) + ' ' + text.slice(5, 8) + '-' + text.slice(8, 10) + '-' + text.slice(10, 12);
  }

  function updateJournal(entries, counts) {
    const list = Array.isArray(entries) ? entries : [];
    const summary = counts || { new: 0, confirmed: 0, cancelled: 0 };
    journalCounts.textContent =
      'Новых: ' + (summary.new || 0) +
      ' · Подтверждено: ' + (summary.confirmed || 0) +
      ' · Отменено: ' + (summary.cancelled || 0);
    journalList.replaceChildren();

    if (list.length === 0) {
      journalList.append(
        node('p', 'journal-empty-title', 'Пока пусто'),
        node('p', 'journal-empty', 'Заявок ещё нет. Пройдите диалог в чате: выберите услугу, время, напишите имя и телефон, затем подтвердите заявку. Она появится здесь с кнопками мастера.')
      );
      return;
    }

    for (const entry of list) {
      const article = node('article', 'entry entry-' + entry.status);
      article.dataset.id = String(entry.id);

      const head = node('div', 'entry-head');
      head.append(node('span', 'entry-id', '№' + entry.id), node('span', 'entry-status', entry.status_label));
      article.appendChild(head);

      article.appendChild(node('h4', 'entry-title', entry.service + ' · ' + entry.duration + ' мин'));
      article.appendChild(node('p', 'entry-when', entry.day + ', ' + entry.time));

      const client = node('p', 'entry-client');
      client.append(document.createTextNode(entry.name + ' · '));
      const phone = node('a', '', formatPhone(entry.phone));
      phone.href = 'tel:' + entry.phone;
      client.appendChild(phone);
      article.appendChild(client);

      if (entry.status === 'new' || entry.status === 'confirmed') {
        const actions = node('div', 'entry-actions');
        if (entry.status === 'new') {
          const confirm = node('button', 'entry-btn entry-btn-confirm js-admin', 'Подтвердить');
          confirm.type = 'button';
          confirm.dataset.data = 'adm:confirm:' + entry.id;
          confirm.setAttribute('aria-label', 'Подтвердить заявку №' + entry.id);
          confirm.addEventListener('click', onAdminClick);
          actions.appendChild(confirm);
        }
        const cancel = node('button', 'entry-btn entry-btn-cancel js-admin', 'Отменить');
        cancel.type = 'button';
        cancel.dataset.data = 'adm:cancel:' + entry.id;
        cancel.setAttribute('aria-label', 'Отменить заявку №' + entry.id);
        cancel.addEventListener('click', onAdminClick);
        actions.appendChild(cancel);
        article.appendChild(actions);
      } else {
        article.appendChild(node('p', 'entry-client', 'Заявка снята.'));
      }
      journalList.appendChild(article);
    }
  }

  async function api(path, payload) {
    let response;
    try {
      response = await fetch(path, {
        method: payload === undefined ? 'GET' : 'POST',
        headers: payload === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: payload === undefined ? undefined : JSON.stringify(payload),
      });
    } catch (error) {
      throw new ApiError(0, 'Сервер не отвечает. Проверьте, что запущен python -m zayavka.demo, и повторите.');
    }
    let data = null;
    try {
      data = await response.json();
    } catch (error) {
      data = null;
    }
    if (!response.ok) {
      let detail = data && data.detail;
      if (Array.isArray(detail)) detail = 'Проверьте длину сообщения и попробуйте ещё раз.';
      throw new ApiError(response.status, detail || 'Сервер вернул ошибку. Попробуйте ещё раз.');
    }
    return data;
  }

  function handleTurnResponse(response) {
    appendMessages(response.messages || [], { staleOldButtons: true });
    updateJournal(response.journal, response.counts);
    hideJournalError();
    hideChatError();
    state.pollErrorShown = false;
    setStatus('бот на связи', 'online');
  }

  async function pollJournal() {
    if (!state.sid || state.polling || state.busy) return;
    const sid = state.sid;
    state.polling = true;
    try {
      const data = await api('/api/journal?sid=' + encodeURIComponent(sid));
      if (state.sid !== sid) return;
      updateJournal(data.journal, data.counts);
      appendInbox(data.inbox);
      hideJournalError();
      state.pollErrorShown = false;
      if (data.inbox && data.inbox.length) setStatus('бот на связи', 'online');
    } catch (error) {
      if (state.sid !== sid) return;
      if (error.status === 404) {
        state.sid = null;
        setStatus('сессия завершена', 'offline');
        state.retryAction = { type: 'start' };
        showChatError('Сессия больше не доступна. Нажмите «Повторить», чтобы открыть новый диалог.');
        syncControls();
      } else if (!state.pollErrorShown) {
        state.pollErrorShown = true;
        showJournalError(error.message);
      }
    } finally {
      state.polling = false;
    }
  }

  async function startNewDialog() {
    if (state.busy) return;
    state.starting = true;
    state.retryAction = { type: 'start' };
    state.sid = null;
    hideChatError();
    hideJournalError();
    setStatus('Подключаемся…', 'loading');
    showChatSkeleton();
    showJournalSkeleton();
    setBusy(true);
    try {
      const data = await api('/api/start', {});
      state.sid = data.sid;
      chatLog.replaceChildren();
      appendMessages(data.messages || [], { staleOldButtons: false });
      updateJournal(data.journal, data.counts);
      hideChatError();
      setStatus('бот на связи', 'online');
      state.retryAction = null;
    } catch (error) {
      state.sid = null;
      setStatus('нет связи', 'offline');
      showChatError(error.message);
      showJournalError('Журнал появится, когда сервер ответит.');
      showChatLoadFailure();
      showJournalLoadFailure();
    } finally {
      state.starting = false;
      setBusy(false);
      syncControls();
    }
  }

  function onInlineClick(event) {
    if (state.busy || !state.sid) return;
    const data = event.currentTarget.dataset.data;
    if (!data) return;
    runAction({ type: 'callback', data: data });
  }

  function onAdminClick(event) {
    if (state.busy || !state.sid) return;
    const data = event.currentTarget.dataset.data;
    if (!data) return;
    runAction({ type: 'admin', data: data });
  }

  async function runAction(action) {
    if (!state.sid) {
      if (action.type === 'start') startNewDialog();
      return;
    }
    if (state.busy) return;
    state.retryAction = action;
    hideChatError();
    hideJournalError();
    setBusy(true);
    try {
      let data;
      if (action.type === 'text') {
        data = await api('/api/message', { sid: state.sid, text: action.text });
      } else if (action.type === 'callback') {
        data = await api('/api/callback', { sid: state.sid, data: action.data });
      } else if (action.type === 'admin') {
        data = await api('/api/admin', { sid: state.sid, data: action.data });
      } else {
        throw new ApiError(0, 'Неизвестное действие.');
      }
      if (action.type === 'admin') {
        updateJournal(data.journal, data.counts);
        state.retryAction = null;
        setBusy(false);
        await pollJournal();
      } else {
        handleTurnResponse(data);
        state.retryAction = null;
        setBusy(false);
      }
    } catch (error) {
      setBusy(false);
      if (error.status === 404) {
        state.sid = null;
        state.retryAction = { type: 'start' };
        setStatus('сессия завершена', 'offline');
        showChatError('Сессия больше не доступна. Нажмите «Повторить», чтобы открыть новый диалог.');
      } else if (action.type === 'admin') {
        showJournalError(error.message);
      } else {
        if (error.status === 0 || error.status >= 500) setStatus('нет связи', 'offline');
        showChatError(error.message);
      }
    }
  }

  chatForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (state.busy || !state.sid) return;
    const text = chatInput.value.trim();
    if (!text) return;
    chatInput.value = '';
    appendUserMessage(text);
    runAction({ type: 'text', text: text });
  });

  newDialog.addEventListener('click', () => {
    if (!state.busy) startNewDialog();
  });

  refreshJournal.addEventListener('click', () => {
    if (!state.busy) pollJournal();
  });

  chatRetry.addEventListener('click', () => {
    if (state.busy) return;
    if (state.retryAction && state.retryAction.type === 'start') startNewDialog();
    else if (state.retryAction) runAction(state.retryAction);
    else startNewDialog();
  });

  journalRetry.addEventListener('click', () => {
    if (state.busy) return;
    if (!state.sid) startNewDialog();
    else pollJournal();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) pollJournal();
  });

  window.setInterval(() => {
    if (!document.hidden) pollJournal();
  }, POLL_MS);

  syncControls();
  startNewDialog();
})();
