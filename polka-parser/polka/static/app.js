(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const form = $('catalog-form');
  const categorySelect = $('category');
  const pagesInput = $('pages');
  const maxPriceInput = $('max-price');
  const minRatingSelect = $('min-rating');
  const submitBtn = $('submit-btn');
  const formError = $('form-error');
  const summary = $('summary');
  const statusLine = $('status');
  const resultArea = $('result-area');
  const xlsxBtn = $('download-xlsx');
  const csvBtn = $('download-csv');
  const downloadsNote = $('downloads-note');
  const downloadStatus = $('download-status');

  const state = { lastParams: null, lastData: null, lastAttempt: null };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function safeUrl(raw) {
    if (!raw) return null;
    try {
      const url = new URL(String(raw), window.location.origin);
      if (url.protocol === 'https:' && url.hostname === 'books.toscrape.com') return url.href;
    } catch (error) {
      return null;
    }
    return null;
  }

  function formatSeconds(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return 'нет данных';
    return number.toFixed(2).replace('.', ',') + ' с';
  }

  function formatCollected(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'время не указано';
    return new Intl.DateTimeFormat('ru-RU', {
      day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
    }).format(date);
  }

  async function errorFrom(response) {
    try {
      const data = await response.json();
      if (data && data.error && data.error.message) return data.error.message;
      if (data && typeof data.detail === 'string') return data.detail;
    } catch (error) {
      // Ответ без JSON: покажем код состояния.
    }
    return 'Сервис ответил с кодом ' + response.status + '. Повторите запрос.';
  }

  function showPanel(kind, title, text, withRetry) {
    resultArea.replaceChildren();
    const box = el('div', 'message-block ' + kind);
    if (kind === 'message-error') box.setAttribute('role', 'alert');
    box.append(el('h3', null, title), el('p', null, text));
    if (withRetry) {
      const retry = el('button', 'btn secondary', 'Повторить');
      retry.type = 'button';
      retry.addEventListener('click', () => {
        if (state.lastAttempt) runCollection(state.lastAttempt);
      });
      box.append(retry);
    }
    resultArea.append(box);
  }

  function renderSummary(data) {
    const s = data.summary;
    const pagesText = s.pages_fetched < s.pages ? s.pages_fetched + ' из ' + s.pages : String(s.pages_fetched);
    const items = [
      ['Найдено', s.found],
      ['В выборке', s.returned],
      ['Страниц', pagesText],
      ['Время', formatSeconds(s.elapsed_seconds)],
      ['Отфильтровано', s.filtered]
    ];
    const dl = el('dl', 'summary');
    for (const [label, value] of items) {
      const item = el('div', 'summary-item');
      item.append(el('dt', null, label), el('dd', null, value));
      dl.append(item);
    }
    summary.replaceChildren(dl);
  }

  function buildSkeletonTable() {
    const table = el('table', 'books skeleton-table');
    table.setAttribute('aria-hidden', 'true');
    table.innerHTML = '<thead><tr><th class="col-cover">Обложка</th><th>Название</th><th class="col-rating">Рейтинг</th><th class="col-price">Цена</th><th class="col-stock">Наличие</th></tr></thead>';
    const tbody = el('tbody');
    for (let i = 0; i < 7; i += 1) {
      const row = el('tr');
      const cover = el('td', 'cover');
      cover.append(el('span', 'sk sk-cover'));
      const title = el('td', 'title');
      title.append(el('span', 'sk sk-w70'), el('span', 'sk sk-w35'));
      const rating = el('td', 'rating');
      rating.append(el('span', 'sk sk-rating'));
      const price = el('td', 'price');
      price.append(el('span', 'sk sk-price'));
      const stock = el('td', 'stock');
      stock.append(el('span', 'sk sk-stock'));
      row.append(cover, title, rating, price, stock);
      tbody.append(row);
    }
    table.append(tbody);
    return table;
  }

  function renderLoading(params) {
    const selected = categorySelect.options[categorySelect.selectedIndex];
    const title = selected ? selected.textContent : params.category;
    summary.replaceChildren(el('p', 'summary-idle', 'Идёт сбор: «' + title + '», страницы 1-' + params.pages + '.'));
    statusLine.textContent = 'Запрашиваем каталог «' + title + '», страницы 1-' + params.pages + '. Обычно это занимает несколько секунд.';
    resultArea.setAttribute('aria-busy', 'true');
    resultArea.replaceChildren(buildSkeletonTable());
  }

  function renderResults(data) {
    const s = data.summary;
    renderSummary(data);
    if (data.books.length === 0) {
      resultArea.setAttribute('aria-busy', 'false');
      showPanel(
        'message-empty',
        'В выборке нет книг',
        'Ослабьте фильтры: поднимите цену или снизьте минимальный рейтинг. Можно увеличить число страниц.'
      );
      return;
    }
    const table = el('table', 'books');
    const caption = el('caption', 'sr-only', 'Книги: ' + s.category_title + '. В выборке ' + data.books.length + '.');
    table.append(caption);
    const thead = document.createElement('thead');
    thead.innerHTML = '<tr><th class="col-cover">Обложка</th><th>Название</th><th class="col-rating">Рейтинг</th><th class="col-price">Цена</th><th class="col-stock">Наличие</th></tr>';
    table.append(thead);
    const tbody = el('tbody');
    for (const book of data.books) {
      const row = el('tr');
      const coverCell = el('td', 'cover');
      const cover = el('div', 'cover');
      const fallback = el('span', 'cover-fallback', 'Нет обложки');
      const imageUrl = safeUrl(book.image_url);
      if (imageUrl) {
        const img = el('img', 'cover-image');
        img.src = imageUrl;
        img.alt = '';
        img.width = 36;
        img.height = 48;
        img.loading = 'lazy';
        img.decoding = 'async';
        fallback.hidden = true;
        cover.append(img, fallback);
      } else {
        cover.append(fallback);
      }
      coverCell.append(cover);

      const titleCell = el('td', 'title');
      const link = safeUrl(book.url);
      const title = book.title || 'Название не указано';
      if (link) {
        const anchor = el('a', 'book-link', title);
        anchor.href = link;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        titleCell.append(anchor);
      } else {
        titleCell.append(el('span', 'book-link', title));
      }
      titleCell.append(el('small', 'book-category', book.category || ''));

      const ratingCell = el('td', 'rating', book.rating ? book.rating + '/5' : 'нет данных');
      const priceCell = el('td', 'price', book.price === null || book.price === undefined ? 'нет данных' : '£' + Number(book.price).toFixed(2));
      const available = book.availability === 'In stock' ? 'В наличии' : (book.availability || 'нет данных');
      const stockCell = el('td', available === 'В наличии' ? 'stock is-stock' : 'stock', available);
      row.append(coverCell, titleCell, ratingCell, priceCell, stockCell);
      tbody.append(row);
    }
    table.append(tbody);
    resultArea.replaceChildren(table);
    resultArea.setAttribute('aria-busy', 'false');
  }

  function setBusy(busy) {
    submitBtn.disabled = busy;
    submitBtn.textContent = busy ? 'Собираем каталог...' : 'Собрать каталог';
  }

  function resetDownloads() {
    xlsxBtn.disabled = true;
    csvBtn.disabled = true;
    downloadsNote.textContent = 'Кнопки откроются после первого сбора.';
  }

  function readForm() {
    const category = categorySelect.value;
    if (!category) return { error: 'Выберите категорию.' };
    const pagesRaw = pagesInput.value.trim();
    const pages = Number(pagesRaw);
    if (pagesRaw === '' || !Number.isInteger(pages) || pages < 1 || pages > 5) {
      return { error: 'Число страниц: целое число от 1 до 5.' };
    }
    const priceRaw = maxPriceInput.value.trim();
    let maxPrice = null;
    if (priceRaw !== '') {
      maxPrice = Number(priceRaw);
      if (!Number.isFinite(maxPrice) || maxPrice < 0) {
        return { error: 'Максимальная цена: число не меньше 0. Оставьте поле пустым, чтобы не ограничивать цену.' };
      }
    }
    const minRating = Number(minRatingSelect.value);
    if (!Number.isInteger(minRating) || minRating < 0 || minRating > 5) {
      return { error: 'Минимальный рейтинг: целое число от 0 до 5.' };
    }
    return { params: { category: category, pages: pages, max_price: maxPrice, min_rating: minRating } };
  }

  async function runCollection(params) {
    state.lastAttempt = params;
    formError.textContent = '';
    setBusy(true);
    resetDownloads();
    downloadStatus.textContent = '';
    downloadStatus.className = 'status export-status';
    renderLoading(params);
    try {
      const response = await fetch('/api/books', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params)
      });
      if (!response.ok) throw new Error(await errorFrom(response));
      const data = await response.json();
      if (!data || !Array.isArray(data.books) || !data.summary) {
        throw new Error('Сервер вернул неожиданный ответ. Повторите запрос.');
      }
      state.lastData = data;
      state.lastParams = params;
      renderResults(data);
      setBusy(false);
      xlsxBtn.disabled = false;
      csvBtn.disabled = false;
      downloadsNote.textContent = 'Файлы собираются из этой же выборки.';
      const s = data.summary;
      statusLine.textContent = 'Готово. ' + (s.cached ? 'Ответ из памяти демо.' : 'Данные получены с books.toscrape.com.') + ' Сбор: ' + formatCollected(s.collected_at) + '.';
    } catch (error) {
      state.lastData = null;
      state.lastParams = null;
      setBusy(false);
      resetDownloads();
      summary.replaceChildren(el('p', 'summary-idle', 'Данных нет: запрос завершился ошибкой.'));
      statusLine.textContent = '';
      const message = error instanceof TypeError
        ? 'Сервер не отвечает. Проверьте, что демо запущено, и повторите запрос.'
        : (error instanceof Error && !(error instanceof SyntaxError) && error.message ? error.message : 'Неизвестная ошибка. Повторите запрос.');
      showPanel('message-error', 'Не удалось собрать каталог', message, true);
      resultArea.setAttribute('aria-busy', 'false');
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const parsed = readForm();
    if (parsed.error) {
      formError.textContent = parsed.error;
      return;
    }
    runCollection(parsed.params);
  });

  async function download(fmt, button) {
    if (!state.lastParams || !state.lastData) return;
    const params = state.lastParams;
    const original = button.textContent;
    button.disabled = true;
    button.textContent = 'Готовим файл...';
    downloadStatus.className = 'status export-status';
    downloadStatus.textContent = 'Собираем ' + fmt.toUpperCase() + ' из той же выборки.';
    try {
      const query = new URLSearchParams({
        category: params.category,
        pages: String(params.pages),
        min_rating: String(params.min_rating)
      });
      if (params.max_price !== null && params.max_price !== undefined) {
        query.set('max_price', String(params.max_price));
      }
      const response = await fetch('/api/export.' + fmt + '?' + query.toString());
      if (!response.ok) throw new Error(await errorFrom(response));
      const blob = await response.blob();
      if (!blob.size) throw new Error('Сервер вернул пустой файл. Повторите запрос.');
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      const filename = 'polka-' + params.category + '.' + fmt;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      downloadStatus.textContent = 'Файл ' + filename + ' готов и передан браузеру.';
    } catch (error) {
      downloadStatus.className = 'status export-status is-error';
      const message = error instanceof TypeError
        ? 'Сервер не отвечает. Повторите попытку.'
        : (error instanceof Error && !(error instanceof SyntaxError) && error.message ? error.message : 'Не удалось получить файл. Повторите запрос.');
      downloadStatus.textContent = message;
    } finally {
      button.textContent = original;
      button.disabled = !state.lastData;
    }
  }

  xlsxBtn.addEventListener('click', () => download('xlsx', xlsxBtn));
  csvBtn.addEventListener('click', () => download('csv', csvBtn));

  resultArea.addEventListener('error', (event) => {
    const target = event.target;
    if (target instanceof HTMLImageElement) {
      const fallback = target.nextElementSibling;
      target.hidden = true;
      if (fallback && fallback.classList.contains('cover-fallback')) fallback.hidden = false;
    }
  }, true);

  async function loadCategories() {
    try {
      const response = await fetch('/api/categories');
      if (!response.ok) throw new Error(await errorFrom(response));
      const data = await response.json();
      if (!data || !Array.isArray(data.categories) || data.categories.length === 0) {
        throw new Error('Список категорий пуст.');
      }
      categorySelect.replaceChildren();
      for (const category of data.categories) {
        const option = el('option', null, category.title);
        option.value = category.slug;
        categorySelect.append(option);
      }
      const preferred = data.categories.find((item) => item.slug === 'travel');
      categorySelect.value = preferred ? preferred.slug : data.categories[0].slug;
    } catch (error) {
      categorySelect.replaceChildren(el('option', null, 'Список недоступен'));
      categorySelect.options[0].value = '';
      formError.textContent = 'Не удалось загрузить категории. Перезагрузите страницу.';
      submitBtn.disabled = true;
    }
  }

  loadCategories();
})();
