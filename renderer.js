/* ============================================================
   SECTION EIGHT CLEAN — renderer
   ============================================================ */
(() => {
  'use strict';

  const api = window.s8;
  const ICONS = window.ICONS || {};
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const TAB_LABEL = { home: 'ГЛАВНАЯ', clean: 'ОЧИСТКА', optimization: 'ОПТИМИЗАЦИЯ', settings: 'НАСТРОЙКИ' };
  const SHADES = ['#eef1f4', '#c3cad3', '#9aa2ac', '#7b838d', '#aab3bd', '#8f979f'];
  const LOG_PREFIX = { ok: '✓', warn: '!', skip: '·', info: '–', head: '»' };
  const PHASE_LABEL = {
    scan: 'Сканирование выбранных категорий…',
    clean: 'Удаление файлов и кэша…',
    finish: 'Завершение и проверка…',
  };

  const state = {
    tab: 'home',
    cleanCategory: 'windows',
    booted: false,
    transitioning: false,
    reduceMotion: false,
    windowOpacity: 100,
    customAccent: false,
    showNotifications: true,
    drives: [],
    drivesLoading: false,
    drivesLoadingSilent: false,
    drivesError: null,
    windowsUsage: { loading: true, bytes: 0, driveLetter: null, error: false, partial: false },
    windowsUsageRequested: false,
    heroShown: 0,
    targets: [],
    targetsLoaded: false,
    targetsLoadPromise: null,
    stats: {},
    selected: new Set(),
    scanning: false,
    cleaning: false,
    finished: false,
    progressShown: 0,
    progressTarget: 0,
    progressRaf: null,
    logText: '',
    domText: '',
    logCount: 0,
    toastTimer: null,
    cleanSummary: null,
    pendingCleanIds: [],
  };

  let cachedTransitionFrame = null;
  let transitionFrameCapture = null;

  /* ------------------------------ helpers ------------------------------ */

  const nfCache = new Map();
  function nf(n, digits = 1) {
    if (!nfCache.has(digits)) {
      nfCache.set(digits, new Intl.NumberFormat('ru-RU', { maximumFractionDigits: digits, minimumFractionDigits: 0 }));
    }
    return nfCache.get(digits).format(n);
  }

  const intFmt = new Intl.NumberFormat('ru-RU');

  function fmtBytes(bytes, forceDigits) {
    let n = Number(bytes) || 0;
    const units = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ', 'ПБ'];
    let i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
    const digits = forceDigits != null ? forceDigits : i === 0 ? 0 : n >= 100 ? 0 : n >= 10 ? 1 : 2;
    return `${nf(n, digits)} ${units[i]}`;
  }

  const plural = (n, one, few, many) => {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b > 1 && b < 5) return few;
    if (b === 1) return one;
    return many;
  };

  const countText = (n, forms) => `${intFmt.format(n)} ${plural(n, ...forms)}`;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function iconSvg(name) {
    const body = ICONS[name] || '';
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  function hydrateIcons(root = document) {
    $$('[data-icon]', root).forEach((el) => {
      const name = el.getAttribute('data-icon');
      if (!name || el.dataset.hydrated === '1') return;
      el.innerHTML = iconSvg(name);
      el.dataset.hydrated = '1';
    });
  }

  function setStatus(text) {
    const el = $('#statusText');
    if (el) el.textContent = text;
  }

  let toastTimer = null;
  function toast(message, icon = 'check') {
    if (!state.showNotifications) return;
    const el = $('#toast');
    const text = $('#toastText');
    const ico = el.querySelector('.ico');
    const tone = icon === 'triangle-exclamation-point' ? 'warning' : icon === 'circle-x' ? 'error' : 'success';
    text.textContent = message;
    el.dataset.tone = tone;
    if (ico) ico.innerHTML = iconSvg(icon);
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function bindUpdater() {
    const notice = $('#updateNotice');
    const title = $('#updateTitle');
    const message = $('#updateMessage');
    const actions = $('#updateActions');
    const progress = $('#updateProgress');
    const progressFill = $('#updateProgressFill');
    const progressLabel = $('#updateProgressLabel');
    const action = $('#updateAction');
    if (!notice || !api.onUpdateEvent) return;

    let downloaded = false;
    let activeVersion = null;
    let dismissedVersion = null;
    const hide = () => notice.classList.remove('show');
    const show = () => notice.classList.add('show');
    const dismiss = () => {
      dismissedVersion = activeVersion;
      hide();
    };
    const startDownload = async () => {
      if (downloaded) {
        await api.installUpdate();
        return;
      }
      action.disabled = true;
      actions.classList.add('is-downloading');
      title.textContent = 'Загружаем обновление';
      message.textContent = 'Приложение останется доступно во время загрузки.';
      progress.hidden = false;
      progressFill.style.width = '0%';
      progressLabel.textContent = '0%';
      show();
      try {
        await api.downloadUpdate();
      } catch {
        action.disabled = false;
        actions.classList.remove('is-downloading');
        title.textContent = 'Не удалось загрузить обновление';
        message.textContent = 'Проверьте подключение и попробуйте позже.';
        progress.hidden = true;
      }
    };

    action.addEventListener('click', startDownload);
    $('#updateSkip').addEventListener('click', dismiss);
    $('#updateLater').addEventListener('click', dismiss);
    api.onUpdateEvent((event) => {
      if (!event) return;
      if (event.type === 'available') {
        activeVersion = event.version;
        if (dismissedVersion === activeVersion) return;
        downloaded = false;
        action.disabled = false;
        actions.classList.remove('is-downloading');
        action.textContent = 'Обновить';
        title.textContent = `Доступно обновление ${event.version}`;
        message.textContent = 'Установите последнюю версию Section Eight Clean.';
        progress.hidden = true;
        show();
      } else if (event.type === 'progress') {
        const percent = Math.max(0, Math.min(100, Math.round(Number(event.percent) || 0)));
        progressFill.style.width = `${percent}%`;
        progressLabel.textContent = `${percent}%`;
      } else if (event.type === 'downloaded') {
        downloaded = true;
        activeVersion = event.version;
        if (dismissedVersion === activeVersion) return;
        action.disabled = false;
        actions.classList.remove('is-downloading');
        action.textContent = 'Перезапустить';
        title.textContent = 'Обновление готово';
        message.textContent = `Версия ${event.version} установится после перезапуска.`;
        progressFill.style.width = '100%';
        progressLabel.textContent = '100%';
        progress.hidden = false;
        show();
      } else if (event.type === 'error') {
        if (actions.classList.contains('is-downloading')) {
          title.textContent = 'Не удалось загрузить обновление';
          message.textContent = 'Проверьте подключение и попробуйте позже.';
          progress.hidden = true;
          action.disabled = false;
          actions.classList.remove('is-downloading');
          action.textContent = 'Повторить';
          show();
        }
      }
    });
  }

  /* ------------------------------ drives ------------------------------ */

  function renderDriveSkeletons(n = 2) {
    $('#driveGrid').innerHTML = Array.from({ length: n }).map(() => `
      <article class="drive-card skeleton-card">
        <div class="drive-top">
          <div class="sk" style="width:38px;height:38px;border-radius:11px"></div>
          <div style="flex:1">
            <div class="sk" style="width:42%;height:11px"></div>
            <div class="sk" style="width:26%;height:9px;margin-top:9px"></div>
          </div>
          <div class="sk" style="width:36px;height:20px;border-radius:7px"></div>
        </div>
        <div class="sk" style="height:7px;border-radius:99px;margin:16px 0 11px"></div>
        <div class="sk" style="width:64%;height:9px"></div>
      </article>`).join('');
  }

  function animateHero(targetUsed, targetPct, animate = true) {
    const el = $('#totalUsed');
    const pctEl = $('#heroPct');
    const from = state.heroShown || 0;
    state.heroShown = targetUsed;
    if (state.reduceMotion || !animate || !from) {
      el.textContent = fmtBytes(targetUsed);
      pctEl.textContent = Math.round(targetPct);
      return;
    }
    const start = performance.now();
    const dur = 750;
    const step = (now) => {
      const t = Math.min(1, (now - start) / dur);
      const e = 1 - Math.pow(1 - t, 3);
      el.textContent = fmtBytes(from + (targetUsed - from) * e);
      pctEl.textContent = Math.round(targetPct * e);
      if (t < 1) requestAnimationFrame(step);
      else pctEl.textContent = Math.round(targetPct);
    };
    requestAnimationFrame(step);
  }

  function renderDrives() {
    const grid = $('#driveGrid');
    const empty = $('#driveEmpty');

    if (!state.drives.length) {
      if (state.drivesLoading || (!state.drivesError && !state.booted)) {
        renderDriveSkeletons(2);
      } else {
        grid.innerHTML = '';
        grid.dataset.renderMarkup = '';
      }
      empty.hidden = !state.drivesError || state.drivesLoading;
      $('#driveCount').textContent = '—';
      $('#storageCount').textContent = '—';
      $('#totalUsed').textContent = '—';
      $('#totalSub').textContent = state.drivesError ? 'Не удалось получить данные о дисках' : 'Считываем диски…';
      $('#heroLegend').innerHTML = '';
      $('#heroPct').textContent = '—';
      $('#ringFill').style.strokeDashoffset = '314.16';
      return;
    }

    empty.hidden = true;
    const total = state.drives.reduce((n, d) => n + d.total, 0);
    const used = state.drives.reduce((n, d) => n + d.used, 0);
    const free = Math.max(0, total - used);
    const pct = total ? (used / total) * 100 : 0;

    $('#totalSub').textContent = `${fmtBytes(free)} свободно · ${countText(state.drives.length, ['диск', 'диска', 'дисков'])}`;
    $('#heroLegend').innerHTML = state.drives.map((d, i) => `
      <span class="legend-item" style="--c:${SHADES[i % SHADES.length]}">
        <i></i>${escapeHtml(d.letter)}: ${Math.round(d.percent)}%
      </span>`).join('');
    $('#driveCount').textContent = state.drives.length;
    $('#storageCount').textContent = state.drives.length;
    animateHero(used, pct, !state.drivesLoadingSilent);

    const ring = $('#ringFill');
    const circumference = 2 * Math.PI * 50;
    ring.style.strokeDasharray = circumference.toFixed(2);
    const roundedPct = Math.round(pct);
    if (ring.dataset.roundedPct !== String(roundedPct)) {
      ring.dataset.roundedPct = String(roundedPct);
      ring.style.strokeDashoffset = (circumference * (1 - pct / 100)).toFixed(2);
    }

    const markup = state.drives.map((d, i) => {
      const shade = SHADES[i % SHADES.length];
      const name = d.label ? escapeHtml(d.label) : d.removable ? 'Съёмный диск' : `Локальный диск`;
      const freeText = fmtBytes(d.free);
      const usedText = fmtBytes(d.used);
      const isSystemDrive = d.system || d.letter.toUpperCase() === state.windowsUsage.driveLetter;
      const componentLabels = {
        winsxs: 'WinSxS', system32: 'System32', syswow64: 'SysWOW64',
        installer: 'Installer', drivers: 'Драйверы',
      };
      const componentRows = Object.entries(componentLabels).map(([key, label]) => `
            <span>${label}</span><b>${fmtBytes(state.windowsUsage.components && state.windowsUsage.components[key] || 0)}</b>`).join('');
      const windowsBreakdown = isSystemDrive ? `
          <div class="drive-breakdown" title="Сумма размеров уникальных файлов папки Windows; жёсткие ссылки не считаются повторно. Папки ниже входят в общий размер, DriverStore входит в System32 — строки нельзя складывать. Остаток диска включает приложения, данные и служебные области файловой системы.">
            <span>Windows · файлы ${state.windowsUsage.partial ? '(частичный подсчёт)' : '(без повторов)'}</span>
            <b>${state.windowsUsage.loading ? 'считаем…' : state.windowsUsage.error ? 'недоступно' : fmtBytes(state.windowsUsage.bytes)}</b>
            ${state.windowsUsage.loading || state.windowsUsage.error ? '' : componentRows}
            <span>Остальные занятые данные (оценка)</span>
            <b>${state.windowsUsage.loading || state.windowsUsage.error ? '—' : fmtBytes(Math.max(0, d.used - state.windowsUsage.bytes))}</b>
          </div>` : '';
      return `
        <article class="drive-card ${d.removable ? 'is-removable' : ''}" data-drive-card="${escapeHtml(d.letter)}" style="--shade:${shade};--i:${i}">
          <div class="drive-top">
            <div class="drive-badge">${escapeHtml(d.letter)}</div>
            <div class="drive-info">
              <div class="drive-name">${name}<span class="fs">${escapeHtml(d.fs || '')}</span></div>
              <div class="drive-sub">${usedText} из ${fmtBytes(d.total, 1)}</div>
            </div>
            <div class="drive-pct">${Math.round(d.percent)}%</div>
          </div>
          <div class="bar"><i data-width="${d.percent.toFixed(2)}"></i></div>
          <div class="drive-meta">
            <span>занято <b>${usedText}</b></span>
            <span>свободно <b>${freeText}</b></span>
          </div>
          ${windowsBreakdown}
        </article>`;
    }).join('');

    if (grid.dataset.renderMarkup !== markup) {
      grid.dataset.renderMarkup = markup;
      grid.innerHTML = markup;
      const bars = $$('#driveGrid .bar > i');
      bars.forEach((bar) => {
        bar.style.transition = 'none';
        bar.style.width = `${bar.dataset.width}%`;
      });
    }
  }

  async function loadDrives(silent = false) {
    if (state.drivesLoading) return;
    state.drivesLoading = true;
    state.drivesLoadingSilent = silent;
    state.drivesError = null;

    const btn = $('#refreshDrives');
    if (!silent && btn) {
      btn.classList.add('spinning');
      const ico = btn.querySelector('.ico');
      if (ico) ico.classList.add('spin');
    }
    if (!state.drives.length) renderDriveSkeletons(2);

    try {
      const drives = await api.drives();
      state.drives = Array.isArray(drives) ? drives : [];
      state.drivesError = !state.drives.length;
    } catch {
      state.drivesError = true;
    } finally {
      state.drivesLoading = false;
    }

    if (btn) {
      btn.classList.remove('spinning');
      const ico = btn.querySelector('.ico');
      if (ico) ico.classList.remove('spin');
    }
    renderDrives();
  }

  async function loadWindowsUsage() {
    if (state.windowsUsageRequested) return;
    state.windowsUsageRequested = true;
    state.windowsUsage = { ...state.windowsUsage, loading: true, error: false };
    renderDrives();
    try {
      state.windowsUsage = { ...await api.windowsUsage(), loading: false, error: false };
    } catch {
      state.windowsUsage = { ...state.windowsUsage, loading: false, error: true };
    }
    renderDrives();
  }

  /* ------------------------------ targets ------------------------------ */

  function sizeCell(t) {
    if (state.scanning) {
      return `<span class="size-value"><span class="sk sk-text"></span></span><span class="size-meta">сканирование</span>`;
    }
    const st = state.stats[t.id];
    if (!st) {
      return `<span class="size-value">—</span><span class="size-meta">не просканировано</span>`;
    }
    if (st.error) {
      return `<span class="size-value" style="color:var(--text-mute)">—</span><span class="size-meta">ошибка сканирования</span>`;
    }
    if (st.operation) return `<span class="size-value">${escapeHtml(st.operationLabel || 'ОПЕРАЦИЯ')}</span><span class="size-meta">системная операция</span>`;
    if (!st.exists) {
      return `<span class="size-value" style="color:var(--text-mute)">0 Б</span><span class="size-meta">папка не найдена</span>`;
    }
    const meta = st.files ? countText(st.files, ['файл', 'файла', 'файлов']) : 'пусто';
    const suffix = st.partial ? ' · частично' : '';
    return `<span class="size-value">${fmtBytes(st.bytes)}</span><span class="size-meta">${meta}${suffix}</span>`;
  }

  function renderTargets() {
    const list = $('#cleanList');
    if (!state.targets.length) {
      list.innerHTML = `<div class="target" style="grid-template-columns:1fr"><div class="target-text"><span class="target-name">Загрузка категорий…</span></div></div>`;
      updateTotals();
      return;
    }
    const visibleTargets = state.targets.filter((target) => (target.category || 'windows') === state.cleanCategory);
    const categoryNames = { windows: 'WINDOWS', browsers: 'БРАУЗЕРЫ', graphics: 'ГРАФИКА', personal: 'ЛИЧНЫЕ ПАПКИ', advanced: 'РАСШИРЕННЫЕ' };
    $('#cleanCategoryTitle').textContent = categoryNames[state.cleanCategory] || 'ОЧИСТКА';
    $('#advancedCleanNotice').hidden = state.cleanCategory !== 'advanced';
    $('#cleanCount').textContent = visibleTargets.length;
    $$('[data-category-count]').forEach((el) => {
      const count = state.targets.filter((target) => target.category === el.dataset.categoryCount).length;
      el.textContent = count;
    });

    list.innerHTML = visibleTargets.length ? visibleTargets.map((t) => {
      const selected = state.selected.has(t.id);
      const missing = state.stats[t.id] && !state.stats[t.id].exists;
      return `
        <label class="target ${selected ? 'selected' : ''} ${missing ? 'missing' : ''} ${t.warningType ? `has-warning warning-${escapeHtml(t.warningType)}` : ''}" data-id="${t.id}">
          <input type="checkbox" ${selected ? 'checked' : ''} data-id="${t.id}" aria-label="${escapeHtml(t.name)}" />
          <span class="check"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg></span>
          <span class="target-icon"><span class="ico">${iconSvg(t.icon)}</span></span>
          <span class="target-text">
            <span class="target-name">${escapeHtml(t.name)}</span>
            <span class="target-desc">${escapeHtml(t.description)}</span>
            <span class="target-path">${escapeHtml(t.display)}</span>
            ${t.warning ? `<span class="target-warning">${escapeHtml(t.warning)}</span>` : ''}
          </span>
          <span class="target-size">${sizeCell(t)}</span>
        </label>`;
    }).join('') : `<div class="clean-empty">В этом разделе пока нет доступных категорий.</div>`;

    updateTotals();
  }

  function updateTotals() {
    const ids = [...state.selected].filter((id) => state.targets.some((t) => t.id === id));
    let bytes = 0;
    let files = 0;
    let known = 0;
    for (const id of ids) {
      const st = state.stats[id];
      if (st) { bytes += st.bytes; files += st.files; known += 1; }
    }

    const totalEl = $('#cleanTotal');
    const subEl = $('#cleanTotalSub');
    const btn = $('#cleanBtn');

    if (state.scanning) {
      totalEl.textContent = '…';
      subEl.textContent = 'сканирование категорий…';
    } else if (!state.targets.length) {
      totalEl.textContent = '—';
      subEl.textContent = 'загрузка категорий…';
    } else {
      totalEl.textContent = fmtBytes(bytes);
      if (!ids.length) {
        subEl.textContent = 'ничего не выбрано';
      } else if (known < ids.length) {
        subEl.textContent = `${ids.length} ${plural(ids.length, 'категория выбрана', 'категории выбрано', 'категорий выбрано')}`;
      } else {
        subEl.textContent = `${countText(files, ['файл', 'файла', 'файлов'])} · ${ids.length} из ${state.targets.length} категорий`;
      }
    }

    btn.disabled = state.scanning || state.cleaning || !ids.length || !state.targets.length;
    const visibleTargets = state.targets.filter((target) => (target.category || 'windows') === state.cleanCategory);
    const allVisibleSelected = visibleTargets.length > 0 && visibleTargets.every((target) => state.selected.has(target.id));
    $('#selectAll').textContent = allVisibleSelected ? 'Снять выбор' : 'Выбрать все';
  }

  async function loadTargets() {
    if (state.targetsLoaded) return;
    if (state.targetsLoadPromise) return state.targetsLoadPromise;
    state.targetsLoadPromise = (async () => {
      try {
        const list = await api.targets();
        state.targets = Array.isArray(list) ? list : [];
        state.targetsLoaded = true;
        if (!state.selected.size) state.targets.filter((t) => t.defaultSelected !== false).forEach((t) => state.selected.add(t.id));
        state.selected = new Set([...state.selected].filter((id) => state.targets.some((t) => t.id === id)));
        renderTargets();
      } catch {
        toast('Не удалось загрузить категории', 'triangle-exclamation-point');
      } finally {
        state.targetsLoadPromise = null;
      }
    })();
    return state.targetsLoadPromise;
  }

  async function scanTargets() {
    if (state.scanning) return;
    if (!state.targets.length) await loadTargets();
    state.scanning = true;
    renderTargets();
    updateTotals();
    const ico = $('#rescan .ico');
    if (ico) ico.classList.add('spin');
    try {
      const res = await api.scan();
      state.stats = Object.fromEntries((res || []).map((r) => [r.id, r]));
    } catch {
      toast('Сканирование не удалось', 'triangle-exclamation-point');
    } finally {
      state.scanning = false;
      if (ico) ico.classList.remove('spin');
      renderTargets();
      updateTotals();
    }
  }

  function bindTargets() {
    $('#cleanList').addEventListener('change', (e) => {
      const input = e.target.closest('input[type="checkbox"]');
      if (!input) return;
      const id = input.dataset.id;
      if (input.checked) state.selected.add(id);
      else state.selected.delete(id);
      const row = input.closest('.target');
      if (row) row.classList.toggle('selected', input.checked);
      updateTotals();
    });

    $('#selectAll').addEventListener('click', () => {
      const visibleTargets = state.targets.filter((target) => (target.category || 'windows') === state.cleanCategory);
      const all = visibleTargets.length > 0 && visibleTargets.every((target) => state.selected.has(target.id));
      visibleTargets.forEach((target) => all ? state.selected.delete(target.id) : state.selected.add(target.id));
      renderTargets();
    });

    $('#rescan').addEventListener('click', () => scanTargets());

    $('#cleanCategoryTabs').addEventListener('click', (e) => {
      const button = e.target.closest('.clean-category-tab');
      if (!button || button.dataset.category === state.cleanCategory) return;
      state.cleanCategory = button.dataset.category;
      $$('.clean-category-tab').forEach((tab) => {
        const active = tab === button;
        tab.classList.toggle('active', active);
        tab.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      renderTargets();
    });
  }

  /* ------------------------------ modal ------------------------------ */

  function resetModal() {
    state.logText = '';
    state.domText = '';
    state.logCount = 0;
    state.progressShown = 0;
    state.progressTarget = 0;
    state.finished = false;
    state.cleanSummary = null;

    $('#log').textContent = '';
    $('#logCount').textContent = '0 строк';
    $('#modalFill').style.width = '0%';
    $('#modalPct').textContent = '0%';
    $('#modalEyebrow').textContent = 'ОЧИСТКА';
    $('#modalTitle').textContent = 'Подготовка…';
    $('#modalStatus').textContent = 'Сканирование выбранных категорий…';
    $('#modalProgress').classList.remove('done');
    $('#statDeleted').textContent = '0';
    $('#statFreed').textContent = '0 Б';
    $('#statSkipped').textContent = '0';
    $('#doneBtn').disabled = true;
    $('#modalBadge').className = 'modal-badge busy';
    const badge = $('#modalBadge .ico');
    if (badge) { badge.innerHTML = iconSvg('sparkles'); badge.dataset.hydrated = '1'; }
  }

  function openModal() {
    const layer = $('#modalLayer');
    layer.classList.add('open');
    layer.setAttribute('aria-hidden', 'false');
    $('#doneBtn').disabled = true;
    requestAnimationFrame(() => $('#log').scrollTop = $('#log').scrollHeight);
  }

  function closeModal() {
    if (state.cleaning) return;
    const layer = $('#modalLayer');
    layer.classList.remove('open');
    layer.setAttribute('aria-hidden', 'true');
  }

  function setProgress(p) {
    state.progressTarget = Math.max(0, Math.min(100, p));
    if (state.progressRaf) return;
    const step = () => {
      const diff = state.progressTarget - state.progressShown;
      if (Math.abs(diff) < 0.15) {
        state.progressShown = state.progressTarget;
        state.progressRaf = null;
      } else {
        state.progressShown += diff * 0.16;
        state.progressRaf = requestAnimationFrame(step);
      }
      $('#modalFill').style.width = `${state.progressShown}%`;
      $('#modalPct').textContent = `${Math.round(state.progressShown)}%`;
    };
    state.progressRaf = requestAnimationFrame(step);
  }

  function formatLogLine(line) {
    const d = new Date(line.t || Date.now());
    const time = [d.getHours(), d.getMinutes(), d.getSeconds()].map((v) => String(v).padStart(2, '0')).join(':');
    const prefix = LOG_PREFIX[line.level] || '·';
    return `[${time}] ${prefix}  ${line.text}`;
  }

  function pushLog(lines) {
    if (!lines || !lines.length) return;
    const logEl = $('#log');
    const nearBottom = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 48;
    const chunk = lines.map(formatLogLine).join('\n') + '\n';
    state.logText += chunk;
    state.logCount += lines.length;

    if (state.domText.length > 600000) {
      const cut = state.domText.length - 420000;
      const idx = state.domText.indexOf('\n', cut);
      state.domText = `… ранние записи скрыты · полный журнал доступен для копирования\n${state.domText.slice(idx + 1)}`;
      logEl.textContent = state.domText;
    } else {
      logEl.appendChild(document.createTextNode(chunk));
    }
    state.domText += chunk;
    $('#logCount').textContent = `${intFmt.format(state.logCount)} строк`;

    if (nearBottom) logEl.scrollTop = logEl.scrollHeight;
  }

  function finalizeClean(summary) {
    if (!summary || state.finished) return;
    state.finished = true;
    state.cleaning = false;
    state.cleanSummary = summary;
    state.progressRaf = null;
    state.progressShown = 100;
    state.progressTarget = 100;

    document.body.classList.remove('cleaning');
    setStatus('v0.1.1 beta');

    $('#modalFill').style.width = '100%';
    $('#modalPct').textContent = '100%';
    $('#modalProgress').classList.add('done');
    $('#modalBadge').className = 'modal-badge done';
    const badge = $('#modalBadge .ico');
    if (badge) { badge.innerHTML = iconSvg('check'); badge.dataset.hydrated = '1'; }
    $('#modalEyebrow').textContent = 'ЗАВЕРШЕНО';
    const didWork = summary.deleted || summary.operations;
    const statusParts = [];
    if (summary.movedToRecycle) statusParts.push(`в Корзину ${intFmt.format(summary.movedToRecycle)} файлов`);
    statusParts.push(`освобождено ${fmtBytes(summary.freed)}`);
    if (summary.operations) statusParts.push(`системных операций ${intFmt.format(summary.operations)}`);
    statusParts.push(`${summary.elapsed} с`);
    $('#modalTitle').textContent = didWork ? 'Очистка завершена' : 'Нечего очищать';
    $('#modalStatus').textContent = statusParts.join(' · ');
    $('#statDeleted').textContent = intFmt.format(summary.deleted || 0);
    $('#statFreed').textContent = fmtBytes(summary.freed || 0);
    $('#statSkipped').textContent = intFmt.format(summary.skipped || 0);
    $('#doneBtn').disabled = false;

    const logEl = $('#log');
    logEl.scrollTop = logEl.scrollHeight;
    toast(didWork ? `Очистка завершена · освобождено ${fmtBytes(summary.freed)}` : 'Временные файлы уже чисты');

    scanTargets();
    loadDrives(true);
  }

  function failClean(message) {
    state.cleaning = false;
    state.finished = true;
    document.body.classList.remove('cleaning');
    setStatus('v0.1.1 beta');
    $('#modalEyebrow').textContent = 'ОШИБКА';
    $('#modalTitle').textContent = 'Очистка не выполнена';
    $('#modalStatus').textContent = message || 'Неизвестная ошибка';
    $('#modalBadge').className = 'modal-badge';
    const badge = $('#modalBadge .ico');
    if (badge) { badge.innerHTML = iconSvg('triangle-exclamation-point'); badge.dataset.hydrated = '1'; }
    $('#doneBtn').disabled = false;
    pushLog([{ level: 'warn', text: message || 'Неизвестная ошибка', t: Date.now() }]);
  }

  function handleCleanEvent(evt) {
    if (!evt || !evt.type) return;
    switch (evt.type) {
      case 'phase':
        $('#modalStatus').textContent = PHASE_LABEL[evt.phase] || evt.label || '';
        if (evt.phase === 'clean') $('#modalTitle').textContent = 'Очистка выполняется…';
        if (evt.phase === 'finish') $('#modalTitle').textContent = 'Финализация…';
        break;
      case 'log':
        pushLog(evt.lines);
        break;
      case 'progress':
        setProgress(evt.percent);
        if (typeof evt.deleted === 'number') $('#statDeleted').textContent = intFmt.format(evt.deleted);
        if (typeof evt.freed === 'number') $('#statFreed').textContent = fmtBytes(evt.freed);
        if (typeof evt.skipped === 'number') $('#statSkipped').textContent = intFmt.format(evt.skipped);
        break;
      case 'done':
        finalizeClean(evt.summary);
        break;
      default:
        break;
    }
  }

  function closeConfirm() {
    const layer = $('#confirmLayer');
    layer.classList.remove('open');
    layer.setAttribute('aria-hidden', 'true');
    state.pendingCleanIds = [];
  }

  function requestClean(requestedIds) {
    if (state.cleaning) return;
    const availableTargets = state.targets;
    const ids = (requestedIds || [...state.selected]).filter((id) => availableTargets.some((t) => t.id === id));
    if (!ids.length) {
      toast('Выберите хотя бы одну категорию', 'circle-x');
      return;
    }
    const selectedTargets = availableTargets.filter((target) => ids.includes(target.id));
    state.pendingCleanIds = ids;
    $('#confirmItems').innerHTML = selectedTargets.map((t) => `
      <div class="confirm-item ${t.warningType === 'danger' ? 'is-danger' : ''}">
        <b>${escapeHtml(t.name)}</b>
        <span>${escapeHtml(t.description || '')}</span>
        ${t.warning ? `<span class="confirm-warning">${escapeHtml(t.warning)}</span>` : ''}
      </div>`).join('');
    $('#confirmTitle').textContent = 'Подтвердите очистку';
    const layer = $('#confirmLayer');
    layer.classList.add('open');
    layer.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(() => $('#confirmClean').focus());
  }

  async function runClean(ids) {
    resetModal();
    openModal();
    state.cleaning = true;
    state.finished = false;
    document.body.classList.add('cleaning');
    setStatus('CLEANING');
    updateTotals();

    try {
      const res = await api.clean(ids);
      if (!res || !res.ok) {
        if (!state.finished) failClean(res && res.error);
      } else if (!state.finished && res.summary) {
        setTimeout(() => {
          if (!state.finished) finalizeClean(res.summary);
        }, 350);
      }
    } catch (err) {
      if (!state.finished) failClean((err && err.message) || 'Неизвестная ошибка');
    }
  }

  function bindModal() {
    $('#cleanBtn').addEventListener('click', () => requestClean());
    $('#cancelClean').addEventListener('click', closeConfirm);
    $('#confirmClean').addEventListener('click', () => {
      const ids = state.pendingCleanIds.slice();
      closeConfirm();
      if (ids.length) runClean(ids);
    });
    $('#doneBtn').addEventListener('click', () => closeModal());
    $('#copyLogs').addEventListener('click', async () => {
      const text = state.logText || 'Section Eight Clean — журнал пуст';
      try {
        await api.copyText(text);
        toast('Логи скопированы в буфер');
      } catch {
        toast('Не удалось скопировать', 'triangle-exclamation-point');
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if ($('#confirmLayer').classList.contains('open')) closeConfirm();
      else if ($('#modalLayer').classList.contains('open')) closeModal();
    });
    $('#confirmLayer').addEventListener('mousedown', (e) => {
      if (e.target === $('#confirmLayer')) closeConfirm();
    });
    $('#modalLayer').addEventListener('mousedown', (e) => {
      if (e.target === $('#modalLayer')) closeModal();
    });
    api.onCleanEvent(handleCleanEvent);
  }

  /* ------------------------------ tabs ------------------------------ */

  function warmTransitionFrame() {
    if (transitionFrameCapture) return transitionFrameCapture;
    if (!api.captureTransitionFrame) return Promise.resolve(null);
    transitionFrameCapture = (async () => {
      const frame = await api.captureTransitionFrame().catch(() => null);
      if (!frame) return null;
      const frameImage = $('#veilFrame');
      frameImage.hidden = true;
      frameImage.src = frame;
      await frameImage.decode();
      cachedTransitionFrame = frame;
      return frame;
    })().catch(() => null).finally(() => {
      transitionFrameCapture = null;
    });
    return transitionFrameCapture;
  }

  function moveGlider(tab = state.tab, instant = false) {
    const dock = $('#dock');
    const glider = $('#glider');
    const btn = dock.querySelector(`.tab[data-tab="${tab}"]`);
    if (!btn || !glider) return;
    const dockRect = dock.getBoundingClientRect();
    const rect = btn.getBoundingClientRect();
    if (instant) glider.classList.add('no-anim');
    glider.style.left = `${rect.left - dockRect.left}px`;
    glider.style.width = `${rect.width}px`;
    if (instant) requestAnimationFrame(() => requestAnimationFrame(() => glider.classList.remove('no-anim')));
  }

  function switchPage(tab) {
    state.tab = tab;
    $$('.page').forEach((p) => p.classList.toggle('active', p.dataset.page === tab));
    $$('.tab').forEach((t) => {
      const active = t.dataset.tab === tab;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    const page = $(`.page[data-page="${tab}"]`);
    if (page) page.scrollTop = 0;
    moveGlider(tab);

    if (tab === 'clean') {
      if (!state.targets.length) loadTargets();
      else if (!Object.keys(state.stats).length && !state.scanning) scanTargets();
    }
    if (tab === 'home' && !state.drives.length) loadDrives(true);
    if (tab === 'home') loadWindowsUsage();
    if (tab === 'settings') loadInfo();
  }

  async function gotoTab(tab, instant = false) {
    if (state.transitioning) return;
    if (tab === state.tab && !instant) return;

    if (instant || state.reduceMotion) {
      switchPage(tab);
      return;
    }

    state.transitioning = true;
    const veil = $('#veil');
    const fill = $('#veilFill');
    const frameImage = $('#veilFrame');
    if (cachedTransitionFrame && !transitionFrameCapture) {
      frameImage.hidden = false;
      veil.classList.add('has-frame');
    } else {
      frameImage.hidden = true;
      veil.classList.remove('has-frame');
    }
    $('#veilSub').textContent = `ПЕРЕХОД · ${TAB_LABEL[tab] || tab.toUpperCase()}`;
    fill.getAnimations().forEach((animation) => animation.cancel());
    fill.style.transition = 'none';
    fill.style.width = '0%';
    const progressAnimation = fill.animate(
      [{ width: '0%' }, { width: '100%' }],
      { duration: 850, easing: 'cubic-bezier(.4,0,.2,1)', fill: 'forwards' },
    );
    veil.classList.add('show');
    // Update the page immediately; the cached, blurred frame masks all repainting.
    switchPage(tab);
    await progressAnimation.finished.catch(() => {});
    veil.classList.remove('show');
    await sleep(160);
    veil.classList.remove('has-frame');
    frameImage.hidden = true;
    state.transitioning = false;
    void warmTransitionFrame();
  }

  function bindTabs() {
    const dockWrap = $('#dockWrap');
    const dockToggle = $('#dockToggle');
    const setDockCollapsed = (collapsed, persist = true) => {
      dockWrap.classList.toggle('is-collapsed', collapsed);
      dockToggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      dockToggle.setAttribute('aria-label', collapsed ? 'Показать вкладки' : 'Скрыть вкладки');
      dockToggle.title = collapsed ? 'Показать вкладки' : 'Скрыть вкладки';
      if (persist) localStorage.setItem('s8.dockCollapsed', collapsed ? '1' : '0');
    };
    setDockCollapsed(localStorage.getItem('s8.dockCollapsed') === '1', false);
    dockToggle.addEventListener('click', () => setDockCollapsed(!dockWrap.classList.contains('is-collapsed')));

    $('#dock').addEventListener('click', (e) => {
      const btn = e.target.closest('.tab');
      if (!btn || state.transitioning) return;
      const tab = btn.dataset.tab;
      if (!tab || tab === state.tab) return;
      gotoTab(tab);
    });
    window.addEventListener('resize', () => moveGlider(state.tab, true));
    if (window.ResizeObserver) {
      new ResizeObserver(() => moveGlider(state.tab, true)).observe($('#dock'));
    }
  }

  function bindFunctionSearch() {
    const root = $('#functionSearch');
    const input = $('#functionSearchInput');
    const results = $('#functionSearchResults');
    const clear = $('#clearFunctionSearch');
    const pages = [
      { tab: 'home', title: 'Хранилище', detail: 'Диски, свободное место и общий запас', terms: 'диски c d пространство заполнение память', icon: 'hard-drive' },
      { tab: 'clean', title: 'Очистка системы', detail: 'Windows, браузеры, графика, личные папки и расширенные операции', terms: 'очистка очистить windows браузеры графика личные расширенные кэш мусор временные файлы', icon: 'sparkles' },
      { tab: 'optimization', title: 'Оптимизация', detail: 'Игровой режим и обои', terms: 'оптимизация игры игровой режим обои wallpaper', icon: 'gamepad' },
      { tab: 'settings', title: 'Настройки', detail: 'Фон, цвета, прозрачность и эффекты', terms: 'настройки фон цвет акцент прозрачность размытие стекло анимация', icon: 'settings' },
    ];

    const hide = () => {
      results.hidden = true;
      input.setAttribute('aria-expanded', 'false');
    };

    const render = async () => {
      const query = input.value.trim().toLocaleLowerCase('ru-RU');
      clear.hidden = !query;
      if (!query) { hide(); return; }
      if (!state.targetsLoaded) await loadTargets();
      // Ignore a stale render if another keystroke arrived while the targets loaded.
      if (input.value.trim().toLocaleLowerCase('ru-RU') !== query) return;

      const matches = [];
      pages.forEach((page) => {
        const haystack = `${page.title} ${page.detail} ${page.terms}`.toLocaleLowerCase('ru-RU');
        if (haystack.includes(query)) matches.push({ type: 'page', score: page.title.toLocaleLowerCase('ru-RU').startsWith(query) ? 0 : 1, ...page });
      });
      const categoryLabels = { windows: 'Windows', browsers: 'Браузеры', graphics: 'Графика', personal: 'Личные папки', advanced: 'Расширенные' };
      state.targets.forEach((target) => {
        const haystack = `${target.name} ${target.short || ''} ${target.description || ''} ${target.display || ''} ${categoryLabels[target.category] || ''}`.toLocaleLowerCase('ru-RU');
        if (haystack.includes(query)) matches.push({
          type: 'target',
          score: target.name.toLocaleLowerCase('ru-RU').startsWith(query) ? 0 : 1,
          id: target.id,
          title: target.name,
          detail: categoryLabels[target.category] || 'Очистка Windows',
          icon: target.icon || 'sparkles',
        });
      });
      matches.sort((a, b) => a.score - b.score);
      const visible = matches.slice(0, 8);
      results.innerHTML = visible.length ? visible.map((item) => `
        <button class="function-search-result" type="button" role="option" data-search-${item.type}="${escapeHtml(item.type === 'page' ? item.tab : item.id)}">
          <span class="function-result-icon">${iconSvg(item.icon)}</span>
          <span class="function-result-copy"><b>${escapeHtml(item.title)}</b><small>${escapeHtml(item.detail)}</small></span>
          <span class="function-result-kind">${item.type === 'page' ? 'РАЗДЕЛ' : 'ФУНКЦИЯ'}</span>
        </button>`).join('') : '<div class="function-search-empty">Ничего не найдено</div>';
      results.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    };

    input.addEventListener('input', () => { render(); });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { hide(); return; }
      if (event.key === 'ArrowDown') {
        const first = $('.function-search-result', results);
        if (first) { event.preventDefault(); first.focus(); }
      }
      if (event.key === 'Enter') {
        const first = $('.function-search-result', results);
        if (first) { event.preventDefault(); first.click(); }
      }
    });
    results.addEventListener('keydown', (event) => {
      const items = $$('.function-search-result', results);
      const index = items.indexOf(document.activeElement);
      if (event.key === 'ArrowDown' && index < items.length - 1) {
        event.preventDefault();
        items[index + 1]?.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (index <= 0) input.focus();
        else items[index - 1]?.focus();
      } else if (event.key === 'Escape') {
        hide();
        input.focus();
      }
    });
    clear.addEventListener('click', () => {
      input.value = '';
      clear.hidden = true;
      hide();
      input.focus();
    });
    results.addEventListener('click', async (event) => {
      const result = event.target.closest('.function-search-result');
      if (!result) return;
      const tab = result.dataset.searchPage;
      const targetId = result.dataset.searchTarget;
      input.value = '';
      clear.hidden = true;
      hide();
      input.blur();
      if (tab) { await gotoTab(tab); return; }
      const target = state.targets.find((entry) => String(entry.id) === targetId);
      if (!target) return;
      await gotoTab('clean');
      state.cleanCategory = target.category || 'windows';
      $$('.clean-category-tab').forEach((button) => {
        const active = button.dataset.category === state.cleanCategory;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      renderTargets();
      requestAnimationFrame(() => {
        const row = $$('.target').find((element) => element.dataset.id === String(target.id));
        if (!row) return;
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row.classList.add('search-target-focus');
        setTimeout(() => row.classList.remove('search-target-focus'), 1700);
      });
    });
    document.addEventListener('mousedown', (event) => {
      if (!root.contains(event.target)) hide();
    });
  }

  /* ------------------------------ settings ------------------------------ */

  function applyReduceMotion(value) {
    state.reduceMotion = !!value;
    document.documentElement.classList.toggle('reduce-motion', state.reduceMotion);
    const input = $('#reduceMotion');
    if (input) input.checked = state.reduceMotion;
  }

  function applyTheme(theme) {
    const allowed = ['steel', 'warm', 'cold'];
    state.theme = allowed.includes(theme) ? theme : 'steel';
    state.customAccent = false;
    ['--accent', '--accent-strong', '--accent-soft'].forEach((name) => document.documentElement.style.removeProperty(name));
    document.documentElement.dataset.theme = state.theme;
    $$('.swatch').forEach((button) => {
      const active = button.dataset.theme === state.theme;
      button.classList.toggle('is-on', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function applyGlassStrength(value) {
    const strength = Math.max(0, Math.min(100, Number(value) || 0));
    const px = strength * 0.24;
    document.documentElement.style.setProperty('--glass-blur', `${px.toFixed(1)}px`);
    // Stronger glass blur pairs with a lighter, more transparent search surface.
    document.documentElement.style.setProperty('--search-surface-alpha', (0.085 - strength * 0.00037).toFixed(3));
    document.documentElement.style.setProperty('--search-focus-alpha', (0.10 - strength * 0.00037).toFixed(3));
    document.documentElement.style.setProperty('--search-dropdown-alpha', (0.12 - strength * 0.00035).toFixed(3));
    $('#glassStrength').value = String(strength);
    $('#glassStrength').style.setProperty('--range-progress', `${strength}%`);
    $('#glassStrengthValue').textContent = `${px.toFixed(1)}px`;
  }

  function applyBackgroundBlur(value) {
    const strength = Math.max(0, Math.min(100, Number(value) || 0));
    const px = strength * 0.2;
    document.documentElement.style.setProperty('--background-blur', `${px.toFixed(1)}px`);
    $('#backgroundBlur').value = String(strength);
    $('#backgroundBlur').style.setProperty('--range-progress', `${strength}%`);
    $('#backgroundBlurValue').textContent = `${px.toFixed(1)}px`;
  }

  function applyHeaderBlur(value) {
    const strength = Math.max(0, Math.min(100, Number(value) || 0));
    const px = strength * 0.28;
    document.documentElement.style.setProperty('--header-blur', `${px.toFixed(1)}px`);
    $('#headerBlur').value = String(strength);
    $('#headerBlur').style.setProperty('--range-progress', `${strength}%`);
    $('#headerBlurValue').textContent = `${px.toFixed(1)}px`;
  }

  function applyWindowOpacity(value, updateNative = true) {
    const opacity = Math.max(65, Math.min(100, Number(value) || 100));
    state.windowOpacity = opacity;
    $('#windowOpacity').value = String(opacity);
    $('#windowOpacity').style.setProperty('--range-progress', `${((opacity - 65) / 35) * 100}%`);
    $('#windowOpacityValue').textContent = `${opacity}%`;
    if (updateNative) api.setWindowOpacity(opacity / 100).catch(() => {});
  }

  function imageToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const sourceUrl = URL.createObjectURL(file);
      const image = new Image();
      image.onload = () => {
        try {
          const scale = Math.min(1, 1920 / Math.max(image.naturalWidth, image.naturalHeight));
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
          const context = canvas.getContext('2d');
          if (!context) throw new Error('Не удалось обработать изображение');
          context.fillStyle = '#0b0d10';
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/jpeg', 0.84));
        } catch (error) { reject(error); }
        finally { URL.revokeObjectURL(sourceUrl); }
      };
      image.onerror = () => { URL.revokeObjectURL(sourceUrl); reject(new Error('Не удалось открыть изображение')); };
      image.src = sourceUrl;
    });
  }

  function colorHex(h, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs((h / 60) % 2 - 1));
    const m = l - c / 2;
    const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return `#${[r, g, b].map((part) => Math.round((part + m) * 255).toString(16).padStart(2, '0')).join('')}`;
  }

  async function applyAccentFromImage(dataUrl) {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = dataUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = 48;
    canvas.height = 48;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return;
    context.drawImage(image, 0, 0, 48, 48);
    const pixels = context.getImageData(0, 0, 48, 48).data;
    const bins = Array.from({ length: 36 }, () => ({ weight: 0, hueX: 0, hueY: 0, sat: 0, light: 0 }));
    let neutralLight = 0;
    let neutralSamples = 0;
    for (let i = 0; i < pixels.length; i += 16) {
      const r = pixels[i] / 255, g = pixels[i + 1] / 255, b = pixels[i + 2] / 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
      const light = (max + min) / 2;
      neutralLight += light;
      neutralSamples += 1;
      if (light < .15 || light > .88 || delta < .035) continue;
      const sat = delta / (1 - Math.abs(2 * light - 1));
      if (sat < .18) continue;
      let hue = 0;
      if (max === r) hue = 60 * (((g - b) / delta) % 6);
      else if (max === g) hue = 60 * ((b - r) / delta + 2);
      else hue = 60 * ((r - g) / delta + 4);
      if (hue < 0) hue += 360;
      const weight = sat * (1 - Math.abs(light - .55) * .65);
      const bin = bins[Math.floor(hue / 10) % bins.length];
      const rad = hue * Math.PI / 180;
      bin.weight += weight;
      bin.hueX += Math.cos(rad) * weight;
      bin.hueY += Math.sin(rad) * weight;
      bin.sat += sat * weight;
      bin.light += light * weight;
    }
    const best = bins.reduce((winner, bin) => bin.weight > winner.weight ? bin : winner, { weight: 0 });
    if (!best.weight) {
      const neutral = Math.max(.6, Math.min(.82, 1 - (neutralLight / Math.max(1, neutralSamples)) * .3));
      const accent = colorHex(0, .035, neutral);
      const strong = colorHex(0, .025, Math.min(.93, neutral + .13));
      const accentRgb = accent.match(/[\da-f]{2}/gi).map((part) => parseInt(part, 16)).join(', ');
      document.documentElement.style.setProperty('--accent', accent);
      document.documentElement.style.setProperty('--accent-strong', strong);
      document.documentElement.style.setProperty('--accent-soft', `rgba(${accentRgb}, .2)`);
      state.customAccent = true;
      $$('.swatch[data-theme]').forEach((button) => {
        button.classList.remove('is-on');
        button.setAttribute('aria-pressed', 'false');
      });
      return;
    }
    let hue = Math.atan2(best.hueY, best.hueX) * 180 / Math.PI;
    if (hue < 0) hue += 360;
    const sat = Math.max(.42, Math.min(.82, (best.sat / best.weight) * .7 + .18));
    const accent = colorHex(hue, sat, .70);
    const strong = colorHex(hue, Math.max(.3, sat * .72), .86);
    const accentRgb = accent.match(/[\da-f]{2}/gi).map((part) => parseInt(part, 16)).join(', ');
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty('--accent', accent);
    rootStyle.setProperty('--accent-strong', strong);
    rootStyle.setProperty('--accent-soft', `rgba(${accentRgb}, .2)`);
    state.customAccent = true;
    $$('.swatch[data-theme]').forEach((button) => {
      button.classList.remove('is-on');
      button.setAttribute('aria-pressed', 'false');
    });
  }

  function showBackground(dataUrl, name = '') {
    const layer = $('#customBackground');
    const hasBackground = !!dataUrl;
    layer.style.backgroundImage = hasBackground ? `url("${dataUrl}")` : '';
    $('#app').classList.toggle('has-custom-background', hasBackground);
    $('#backgroundName').textContent = hasBackground ? name || 'Пользовательское изображение' : 'Выберите изображение с компьютера';
    $('#clearBackground').disabled = !hasBackground;
  }

  function bindSettings() {
    const stored = localStorage.getItem('s8.reduceMotion');
    applyReduceMotion(stored === '1');
    $('#reduceMotion').addEventListener('change', (e) => {
      applyReduceMotion(e.target.checked);
      localStorage.setItem('s8.reduceMotion', e.target.checked ? '1' : '0');
      toast(e.target.checked ? 'Движение уменьшено' : 'Анимации включены');
    });

    applyTheme(localStorage.getItem('s8.theme'));
    $$('.swatch[data-theme]').forEach((button) => {
      button.addEventListener('click', () => {
        applyTheme(button.dataset.theme);
        localStorage.setItem('s8.theme', state.theme);
        localStorage.setItem('s8.autoAccent', '0');
      });
    });

    const backgroundInput = $('#backgroundInput');
    const savedBackground = localStorage.getItem('s8.customBackground');
    const savedBackgroundName = localStorage.getItem('s8.customBackgroundName') || '';
    showBackground(savedBackground, savedBackgroundName);
    if (savedBackground && localStorage.getItem('s8.autoAccent') !== '0') {
      applyAccentFromImage(savedBackground).catch(() => toast('Не удалось подобрать акцентный цвет'));
    }
    $('#chooseBackground').addEventListener('click', () => backgroundInput.click());
    backgroundInput.addEventListener('change', async () => {
      const file = backgroundInput.files && backgroundInput.files[0];
      backgroundInput.value = '';
      if (!file || !file.type.startsWith('image/')) return;
      try {
        const imageData = await imageToDataUrl(file);
        localStorage.setItem('s8.customBackground', imageData);
        localStorage.setItem('s8.customBackgroundName', file.name);
        localStorage.setItem('s8.autoAccent', '1');
        showBackground(imageData, file.name);
        await applyAccentFromImage(imageData);
      } catch (error) {
        toast(error && error.name === 'QuotaExceededError' ? 'Изображение слишком большое для сохранения' : 'Не удалось применить фон', 'triangle-exclamation-point');
      }
    });
    $('#clearBackground').addEventListener('click', () => {
      localStorage.removeItem('s8.customBackground');
      localStorage.removeItem('s8.customBackgroundName');
      localStorage.removeItem('s8.autoAccent');
      showBackground(null);
      applyTheme(localStorage.getItem('s8.theme'));
    });

    const storedOpacity = Number(localStorage.getItem('s8.windowOpacity'));
    applyWindowOpacity(localStorage.getItem('s8.windowOpacity') === null || !Number.isFinite(storedOpacity) ? 100 : storedOpacity, false);
    $('#windowOpacity').addEventListener('input', (e) => {
      applyWindowOpacity(e.target.value);
      localStorage.setItem('s8.windowOpacity', e.target.value);
    });

    const storedBackgroundBlur = Number(localStorage.getItem('s8.backgroundBlur'));
    applyBackgroundBlur(localStorage.getItem('s8.backgroundBlur') === null || !Number.isFinite(storedBackgroundBlur) ? 18 : storedBackgroundBlur);
    $('#backgroundBlur').addEventListener('input', (e) => {
      applyBackgroundBlur(e.target.value);
      localStorage.setItem('s8.backgroundBlur', e.target.value);
    });

    const storedGlass = Number(localStorage.getItem('s8.glassStrength'));
    applyGlassStrength(Number.isFinite(storedGlass) && localStorage.getItem('s8.glassStrength') !== null ? storedGlass : 62);
    $('#glassStrength').addEventListener('input', (e) => {
      applyGlassStrength(e.target.value);
      localStorage.setItem('s8.glassStrength', e.target.value);
    });

    const storedHeaderBlur = Number(localStorage.getItem('s8.headerBlur'));
    applyHeaderBlur(localStorage.getItem('s8.headerBlur') === null || !Number.isFinite(storedHeaderBlur) ? 48 : storedHeaderBlur);
    $('#headerBlur').addEventListener('input', (e) => {
      applyHeaderBlur(e.target.value);
      localStorage.setItem('s8.headerBlur', e.target.value);
    });

    state.showNotifications = localStorage.getItem('s8.notifications') !== '0';
    $('#showNotifications').checked = state.showNotifications;
    $('#showNotifications').addEventListener('change', (e) => {
      state.showNotifications = e.target.checked;
      localStorage.setItem('s8.notifications', e.target.checked ? '1' : '0');
      if (state.showNotifications) toast('Уведомления включены');
    });

    $$('.social-button[data-community]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          await api.openCommunity(button.dataset.community);
        } catch {
          toast('Не удалось открыть ссылку', 'triangle-exclamation-point');
        }
      });
    });
  }

  function bindOptimization() {
    const button = $('#setWallpaper');
    button.addEventListener('click', async () => {
      const label = button.querySelector('span:not(.ico)');
      button.disabled = true;
      if (label) label.textContent = 'Устанавливаем…';
      try {
        await api.setWallpaper();
        if (label) label.textContent = 'Обои установлены';
        toast('Обои Section Eight установлены');
      } catch (err) {
        if (label) label.textContent = 'Установить обои';
        toast((err && err.message) || 'Не удалось установить обои', 'triangle-exclamation-point');
      } finally {
        button.disabled = false;
      }
    });

    const taskbarSwitch = $('#taskbarEndTaskSwitch');
    const taskbarRow = $('#taskbarEndTaskRow');
    const taskbarDescription = $('#taskbarEndTaskDescription');
    let taskbarSupported = false;
    let taskbarWritePending = false;

    const syncTaskbarEndTask = async () => {
      if (taskbarWritePending) return;
      taskbarSwitch.disabled = true;
      try {
        const setting = await api.getTaskbarEndTaskState();
        taskbarSupported = !!setting.supported;
        taskbarSwitch.checked = !!setting.enabled;
        taskbarSwitch.disabled = !taskbarSupported;
        taskbarRow.classList.toggle('is-disabled', !taskbarSupported);
        if (!taskbarSupported) {
          taskbarDescription.textContent = 'Доступно в Windows 11 версии 22H2 или новее.';
        } else if (setting.enabled) {
          taskbarDescription.textContent = 'Уже включено в Windows — оставили настройку без изменений.';
        } else {
          taskbarDescription.textContent = 'Добавляет пункт в меню правого щелчка по значку приложения на панели задач.';
        }
      } catch (err) {
        taskbarSupported = false;
        taskbarSwitch.disabled = true;
        taskbarRow.classList.add('is-disabled');
        taskbarDescription.textContent = 'Не удалось прочитать параметр Windows.';
        console.error('Не удалось проверить TaskbarEndTask:', err);
      }
    };

    taskbarSwitch.addEventListener('change', async () => {
      const requested = taskbarSwitch.checked;
      const previous = !requested;
      taskbarWritePending = true;
      taskbarSwitch.disabled = true;
      taskbarRow.classList.add('is-disabled');
      taskbarDescription.textContent = 'Сохраняем параметр Windows…';
      try {
        const setting = await api.setTaskbarEndTask(requested);
        taskbarSupported = !!setting.supported;
        taskbarSwitch.checked = !!setting.enabled;
        taskbarDescription.textContent = setting.enabled
          ? 'Пункт «Завершить задачу» включён в Windows.'
          : 'Пункт «Завершить задачу» выключен в Windows.';
        toast(setting.enabled ? 'Пункт «Завершить задачу» включён' : 'Пункт «Завершить задачу» выключен');
      } catch (err) {
        taskbarSwitch.checked = previous;
        taskbarDescription.textContent = 'Windows не удалось изменить этот параметр.';
        toast((err && err.message) || 'Не удалось изменить параметр Windows', 'triangle-exclamation-point');
      } finally {
        taskbarWritePending = false;
        taskbarSwitch.disabled = !taskbarSupported;
        taskbarRow.classList.toggle('is-disabled', !taskbarSupported);
      }
    });

    window.addEventListener('focus', () => {
      if (state.tab === 'optimization') syncTaskbarEndTask();
    });
    syncTaskbarEndTask();
  }

  function bindMachineProfile() {
    const input = $('#avatarInput');
    const imageEl = $('#machineAvatar');
    const fallback = $('#avatarFallback');
    const applyAvatar = (dataUrl) => {
      if (dataUrl) {
        imageEl.src = dataUrl;
        imageEl.hidden = false;
        fallback.hidden = true;
      } else {
        imageEl.removeAttribute('src');
        imageEl.hidden = true;
        fallback.hidden = false;
      }
    };

    try { applyAvatar(localStorage.getItem('s8.machineAvatar')); }
    catch { applyAvatar(null); }

    $('#changeAvatar').addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      input.value = '';
      if (!file || !file.type.startsWith('image/')) return;

      const reader = new FileReader();
      reader.onload = () => {
        const source = new Image();
        source.onload = () => {
          const side = Math.min(source.naturalWidth, source.naturalHeight);
          if (!side) return;
          const canvas = document.createElement('canvas');
          canvas.width = 256;
          canvas.height = 256;
          const context = canvas.getContext('2d');
          if (!context) return;
          context.drawImage(source,
            (source.naturalWidth - side) / 2, (source.naturalHeight - side) / 2, side, side,
            0, 0, canvas.width, canvas.height);
          try {
            const avatar = canvas.toDataURL('image/jpeg', 0.82);
            localStorage.setItem('s8.machineAvatar', avatar);
            applyAvatar(avatar);
          } catch {
            toast('Не удалось сохранить аватар');
          }
        };
        source.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
  }

  async function loadInfo() {
    try {
      const info = await api.info();
      if (!info) return;
      $('#aboutVersion').textContent = info.version;
      $('#versionChip').textContent = info.version;
      $('#aboutElectron').textContent = `Electron ${info.electron}`;
      $('#aboutPlatform').textContent = `${info.platform === 'win32' ? 'Windows' : info.platform} ${info.arch}`;
      $('#computerName').textContent = info.hostname || 'Этот компьютер';
    } catch { /* noop */ }
  }

  /* ------------------------------ window ------------------------------ */

  function bindWindow() {
    $('#btnClose').addEventListener('click', () => api.controls.close());
    $('#btnMin').addEventListener('click', () => api.controls.minimize());
    $('#btnMax').addEventListener('click', () => api.controls.toggleMaximize());
    $('#refreshDrives').addEventListener('click', () => loadDrives());

    api.controls.onState((st) => {
      document.body.classList.toggle('maximized', !!(st && st.maximized));
    });

    $$('.rz').forEach((handle) => {
      handle.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const dir = handle.dataset.dir;
        handle.setPointerCapture(e.pointerId);
        api.controls.resizeStart(dir);

        let raf = null;
        const move = () => {
          if (raf) return;
          raf = requestAnimationFrame(() => {
            raf = null;
            api.controls.resizeMove();
          });
        };
        const finish = () => {
          if (raf) { cancelAnimationFrame(raf); raf = null; }
          handle.removeEventListener('pointermove', move);
          handle.removeEventListener('pointerup', finish);
          handle.removeEventListener('pointercancel', finish);
          api.controls.resizeEnd();
        };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', finish);
        handle.addEventListener('pointercancel', finish);
      });
    });

    window.addEventListener('focus', () => {
      if (state.tab === 'home' && !state.cleaning) loadDrives(true);
    });

    setInterval(() => {
      if (state.tab === 'home' && !state.cleaning && !state.drivesLoading && document.visibilityState === 'visible') {
        loadDrives(true);
      }
    }, 20000);
  }

  /* ------------------------------ boot ------------------------------ */

  async function boot() {
    hydrateIcons();
    bindWindow();
    bindTabs();
    bindFunctionSearch();
    bindTargets();
    bindModal();
    bindSettings();
    bindOptimization();
    bindMachineProfile();
    bindUpdater();

    const veil = $('#veil');
    const fill = $('#veilFill');
    veil.classList.add('show');
    $('#veilSub').textContent = 'ЗАГРУЗКА ИНТЕРФЕЙСА';
    fill.style.transition = 'none';
    fill.style.width = '0%';

    moveGlider('home', true);
    switchPage('home');

    const started = performance.now();
    loadWindowsUsage();
    await Promise.allSettled([loadInfo(), loadDrives(true), loadTargets()]);

    requestAnimationFrame(() => {
      fill.style.transition = 'width 460ms cubic-bezier(.4,0,.2,1)';
      fill.style.width = '100%';
    });

    await sleep(Math.max(120, 900 - (performance.now() - started)));
    veil.classList.remove('show');
    await sleep(340);
    await api.setWindowOpacity(state.windowOpacity / 100).catch(() => {});
    state.booted = true;

    // background scan of the cleaning categories
    scanTargets();
    void warmTransitionFrame();
  }

  /* ------------------------------ debug hooks ------------------------------ */

  window.__debug = {
    ready() {
      $('#veil').classList.remove('show');
      state.transitioning = false;
    },
    gotoTab(tab, instant) {
      return gotoTab(tab, !!instant);
    },
    demoModal() {
      resetModal();
      openModal();
      state.cleaning = true;
      const sample = [
        { level: 'info', text: 'Section Eight Clean · очистка запущена', t: Date.now() - 4200 },
        { level: 'info', text: 'Выбрано целей: 3', t: Date.now() - 4200 },
        { level: 'head', text: 'ЦЕЛЬ  Временные файлы — 1 842 файла · 986,4 МБ · %TEMP%', t: Date.now() - 4100 },
        { level: 'head', text: 'ЦЕЛЬ  D3D Shader Cache — 214 файлов · 64,1 МБ · %LOCALAPPDATA%\\D3DSCache', t: Date.now() - 4000 },
        { level: 'head', text: 'ЦЕЛЬ  Crash Dumps — 3 файла · 412,8 МБ · %LOCALAPPDATA%\\CrashDumps', t: Date.now() - 3900 },
        { level: 'info', text: 'Всего к удалению: 2 059 файлов · 1,43 ГБ', t: Date.now() - 3800 },
        { level: 'info', text: '──────── Временные файлы ────────', t: Date.now() - 3700 },
        { level: 'ok', text: 'удалён  npm-cache\\_logs\\2026-11-18T18_44_12_922Z-debug-0.log  182,4 КБ', t: Date.now() - 3200 },
        { level: 'ok', text: 'удалён  electron-builder\\cache\\nsis-3.0.4.1.7z  1,2 МБ', t: Date.now() - 3100 },
        { level: 'ok', text: 'удалён  Temp\\chrome_BITS_11420_1784391288\\download.tmp  24,6 МБ', t: Date.now() - 3000 },
        { level: 'ok', text: 'удалён  Temp\\scoped_dir9452_837119\\CrashpadMetrics.pma  4,1 КБ', t: Date.now() - 2900 },
        { level: 'skip', text: 'активен, пропущен  Temp\\s8-render-cache\\frame_0442.tmp', t: Date.now() - 2800 },
        { level: 'warn', text: 'пропущен  Temp\\setup_48412.tmp — файл занят системой', t: Date.now() - 2600 },
        { level: 'info', text: 'ИТОГ  Временные файлы: удалено 1 829 · освобождено 948,7 МБ · пропущено 13', t: Date.now() - 2200 },
        { level: 'info', text: '──────── D3D Shader Cache ────────', t: Date.now() - 2100 },
        { level: 'ok', text: 'удалён  b1a7f3c8e2d9d4f6\\dxil_6a92f13c.cso  1,8 МБ', t: Date.now() - 1900 },
        { level: 'ok', text: 'удалён  b1a7f3c8e2d9d4f6\\ps_5_0_9f2b7d.cso  812,4 КБ', t: Date.now() - 1800 },
        { level: 'info', text: 'ИТОГ  D3D Shader Cache: удалено 214 · освобождено 64,1 МБ · пропущено 0', t: Date.now() - 1500 },
        { level: 'info', text: '──────── Crash Dumps ────────', t: Date.now() - 1400 },
        { level: 'ok', text: 'удалён  explorer.exe.9184.dmp  208,3 МБ', t: Date.now() - 1200 },
        { level: 'ok', text: 'удалён  dwm.exe.7712.dmp  156,4 МБ', t: Date.now() - 1000 },
        { level: 'ok', text: 'удалён  SearchApp.exe.5136.dmp  48,1 МБ', t: Date.now() - 900 },
        { level: 'info', text: 'ИТОГ  Crash Dumps: удалено 3 · освобождено 412,8 МБ · пропущено 0', t: Date.now() - 600 },
        { level: 'head', text: '────────────────────────────────', t: Date.now() - 500 },
        { level: 'info', text: 'ГОТОВО за 3,8 с · удалено 2 046 файлов · освобождено 1,39 ГБ', t: Date.now() - 400 },
        { level: 'info', text: 'Пропущено 14 объектов (заняты или активны)', t: Date.now() - 300 },
      ];
      pushLog(sample);
      finalizeClean({ freed: 1495712256, deleted: 2046, skipped: 14, errors: 1, dirsRemoved: 0, elapsed: 3.8 });
    },
    settle() {
      state.booted = true;
    },
  };

  document.addEventListener('DOMContentLoaded', boot);
})();
