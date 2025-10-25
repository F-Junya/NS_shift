// ShiftTable-SPA (Vanilla JS)
// Single-file runtime: routing, storage, schedule grid, staff settings, import/export

(function () {
  'use strict';

  // ------------------------------
  // Utilities
  // ------------------------------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  const pad2 = (n) => String(n).padStart(2, '0');
  const ymKey = (y, m) => `${y}-${pad2(m)}`;
  const isWeekend = (y, m, d) => {
    const wd = new Date(y, m - 1, d).getDay();
    return wd === 0 || wd === 6; // Sun=0, Sat=6
  };
  const weekdayLabel = (y, m, d) => '日月火水木金土'[new Date(y, m - 1, d).getDay()];
  const uuid = () => 'xxxxxxxx'.replace(/x/g, () => (Math.random() * 16 | 0).toString(16));
  const formatYearMonth = (y, m) => `${y}年${m}月`;
  const teamDisplayName = (team, opts) => {
    if (!team) return '未設定';
    const names = (opts && opts.teamNames) || {};
    return names[team] || `チーム${team}`;
  };
  const dayOfMonthIfCurrent = (y, m) => {
    const today = new Date();
    if (today.getFullYear() !== y) return null;
    if ((today.getMonth() + 1) !== m) return null;
    return today.getDate();
  };

  // ------------------------------
  // Storage
  // ------------------------------
  const LS = {
    get(key, def) {
      try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : def; } catch { return def; }
    },
    set(key, val) { localStorage.setItem(key, JSON.stringify(val)); },
    del(key) { localStorage.removeItem(key); },
    keys() { return Object.keys(localStorage); },
  };

  // ------------------------------
  // Defaults and models
  // ------------------------------
  const DEFAULT_SHIFTS = [
    { id: 'D', label: '日勤', abbrev: '日' },
    { id: 'NIN', label: '夜勤入り', abbrev: '入' },
    { id: 'NOUT', label: '夜勤明け', abbrev: '明' },
    { id: 'OFF', label: '休み', abbrev: '休' },
  ];

  const OPTIONS_KEY = 'ui:options';
  const STAFF_KEY = 'staff:list';
  const CUSTOM_SHIFT_KEY = 'shift:custom';
  const SCHEDULE_PREFIX = 'schedule:'; // schedule:YYYY-MM

  const defaultOptions = () => ({
    allowMonthEndNightOnly: false,
    allowMonthStartPostNight: false,
    teamNames: { A: 'チームA', B: 'チームB', C: 'チームC' },
  });

  function getOptions() { return LS.get(OPTIONS_KEY, defaultOptions()); }
  function setOptions(next) { LS.set(OPTIONS_KEY, next); }

  function getCustomShifts() { return LS.get(CUSTOM_SHIFT_KEY, []); }
  function setCustomShifts(list) { LS.set(CUSTOM_SHIFT_KEY, (list || []).slice(0, 7)); }

  function getAllShifts() { return DEFAULT_SHIFTS.concat(getCustomShifts()); }
  function shiftById(id) { return getAllShifts().find(s => s.id === id) || null; }

  function initialStaffIfEmpty() {
    let staff = LS.get(STAFF_KEY, null);
    if (!staff) {
      staff = Array.from({ length: 10 }).map((_, i) => ({
        id: uuid(), name: `職員${i + 1}`, team: null, order: i, active: true,
      }));
      LS.set(STAFF_KEY, staff);
    }
    return staff;
  }
  function getStaff() { return LS.get(STAFF_KEY, initialStaffIfEmpty()); }
  function setStaff(list) { LS.set(STAFF_KEY, list); }

  function getSchedule(year, month) {
    const key = `${SCHEDULE_PREFIX}${ymKey(year, month)}`;
    return LS.get(key, { year, month, assignments: {} });
  }
  function setSchedule(year, month, schedule) {
    const key = `${SCHEDULE_PREFIX}${ymKey(year, month)}`;
    LS.set(key, schedule);
  }

  function monthDays(year, month) { // 1..N
    return new Date(year, month, 0).getDate();
  }

  // ------------------------------
  // Global app state (lightweight)
  // ------------------------------
  const AppState = {
    route: '#/schedule',
    year: new Date().getFullYear(),
    month: new Date().getMonth() + 1,
    undo: [], // stack of { y,m, staffId, day, prev, prevAuto, next }
    redo: [],
    pending: {},
  };

  // ------------------------------
  // Routing
  // ------------------------------
  function setActiveTab() {
    const r = AppState.route;
    $('#tab-schedule').setAttribute('aria-current', r === '#/schedule' ? 'page' : 'false');
    $('#tab-staff').setAttribute('aria-current', r === '#/staff' ? 'page' : 'false');
  }
  function navigate(hash) {
    AppState.route = hash || '#/schedule';
    setActiveTab();
    if (AppState.route === '#/schedule') renderSchedulePage();
    else if (AppState.route === '#/staff') renderStaffPage();
  }
  window.addEventListener('hashchange', () => navigate(location.hash));

  // ------------------------------
  // Schedule Page
  // ------------------------------
  function renderSchedulePage() {
    const app = $('#app');
    app.innerHTML = '';

    const options = getOptions();
    const toolbar = document.createElement('div');
    toolbar.className = 'toolbar';
    toolbar.innerHTML = '';

    const monthLabel = document.createElement('label');
    monthLabel.innerText = '対象月';
    const monthInput = document.createElement('input');
    monthInput.type = 'month';
    monthInput.value = `${AppState.year}-${pad2(AppState.month)}`;
    monthInput.addEventListener('change', () => {
      const [y, m] = monthInput.value.split('-').map(Number);
      AppState.year = y; AppState.month = m;
      // Reset redo/undo when month changes
      AppState.undo = []; AppState.redo = [];
      renderSchedulePage();
    });
    monthLabel.appendChild(monthInput);

    const cbEndOnly = document.createElement('label');
    const cb1 = document.createElement('input');
    cb1.type = 'checkbox'; cb1.id = 'allow-month-end-night-only'; cb1.checked = !!options.allowMonthEndNightOnly;
    cb1.addEventListener('change', () => { setOptions({ ...getOptions(), allowMonthEndNightOnly: cb1.checked }); renderScheduleTableOnly();
    updatePendingUI(); });
    cbEndOnly.appendChild(cb1);
    cbEndOnly.appendChild(document.createTextNode('月末のみ『夜勤入り』単独を許可'));

    const cbStartPost = document.createElement('label');
    const cb2 = document.createElement('input');
    cb2.type = 'checkbox'; cb2.id = 'allow-month-start-post-night'; cb2.checked = !!options.allowMonthStartPostNight;
    cb2.addEventListener('change', () => { setOptions({ ...getOptions(), allowMonthStartPostNight: cb2.checked }); renderScheduleTableOnly();
    updatePendingUI(); });
    cbStartPost.appendChild(cb2);
    cbStartPost.appendChild(document.createTextNode('月初に『明け』の設定を許可'));

    const importBtn = document.createElement('button');
    importBtn.id = 'import-json'; importBtn.textContent = 'インポート';
    importBtn.addEventListener('click', onImportJSON);

    const exportBtn = document.createElement('button');
    exportBtn.id = 'export-json'; exportBtn.textContent = 'エクスポート';
    exportBtn.addEventListener('click', onExportJSON);

    // Pending apply/cancel controls
    const pendingInfo = document.createElement('span');
    pendingInfo.id = 'pending-info'; pendingInfo.className = 'muted';
    const applyBtn = document.createElement('button'); applyBtn.id = 'apply-pending'; applyBtn.textContent = '変更を反映';
    const cancelBtn = document.createElement('button'); cancelBtn.id = 'discard-pending'; cancelBtn.textContent = '取消';
    applyBtn.addEventListener('click', () => { applyPendingChanges(); });
    cancelBtn.addEventListener('click', () => { discardPendingChanges(); });

    toolbar.append(monthLabel, cbEndOnly, cbStartPost, importBtn, exportBtn, pendingInfo, applyBtn, cancelBtn);
    app.appendChild(toolbar);

    const headline = document.createElement('div');
    headline.className = 'schedule-headline';
    const title = document.createElement('h1');
    title.className = 'schedule-title';
    title.textContent = `${formatYearMonth(AppState.year, AppState.month)} 勤務表`;
    headline.appendChild(title);
    const stats = document.createElement('div');
    stats.className = 'schedule-stats';
    const activeStaffCount = getStaff().filter(s => s.active !== false).length;
    const shiftCount = getAllShifts().length;
    stats.innerHTML = `<span>職員 <strong>${activeStaffCount}</strong> 名</span><span>シフト <strong>${shiftCount}</strong> 種</span>`;
    headline.appendChild(stats);
    app.appendChild(headline);

    const legend = createShiftLegend();
    if (legend) app.appendChild(legend);

    const wrap = document.createElement('div');
    wrap.className = 'grid-wrap';
    const table = document.createElement('table');
    table.className = 'grid';
    table.setAttribute('role', 'grid');
    table.setAttribute('aria-label', '勤務表');
    wrap.appendChild(table);
    app.appendChild(wrap);

    // keyboard handlers at table-level
    table.addEventListener('keydown', onScheduleKeyDown);

    renderScheduleTableOnly();
    updatePendingUI();

    function renderScheduleTableOnly() {
      const y = AppState.year, m = AppState.month;
      const days = monthDays(y, m);
      const highlightDay = dayOfMonthIfCurrent(y, m);
      const staff = getStaff().filter(s => s.active !== false);
      staff.sort((a, b) => {
        // order by team then order
        const rank = (t) => ({ A: 1, B: 2, C: 3 }[t] || 9);
        return (rank(a.team) - rank(b.team)) || (a.order - b.order);
      });

      const saved = getSchedule(y, m);
      const sched = getWorkingSchedule(y, m);
      const dayCounts = Array.from({ length: days }, () => ({}));
      const shiftsList = getAllShifts();
      for (const st2 of staff) {
        const asg2 = (sched.assignments[st2.id] || {});
        for (let d2 = 1; d2 <= days; d2++) {
          const sid = asg2[String(d2)] || null;
          if (sid) { dayCounts[d2 - 1][sid] = (dayCounts[d2 - 1][sid] || 0) + 1; }
        }
      }
      // Build table structure
      table.innerHTML = '';
      const caption = document.createElement('caption');
      caption.className = 'visually-hidden';
      caption.textContent = `${formatYearMonth(y, m)}の勤務表`;
      table.appendChild(caption);

      const thead = document.createElement('thead');
      const trh = document.createElement('tr');
      const thName = document.createElement('th');
      thName.textContent = '氏名';
      thName.style.minWidth = '200px';
      trh.appendChild(thName);
      for (let d = 1; d <= days; d++) {
        const th = document.createElement('th');
        th.dataset.day = String(d);
        const headerCell = document.createElement('div');
        headerCell.className = 'day-header';
        const num = document.createElement('span'); num.className = 'day-num'; num.textContent = pad2(d);
        const wk = document.createElement('span'); wk.className = 'day-week'; wk.textContent = weekdayLabel(y, m, d);
        headerCell.append(num, wk);
        const countsDiv = document.createElement('div'); countsDiv.className = 'day-counts';
        (shiftsList || getAllShifts()).forEach((s) => { const c = (dayCounts[d-1]||{})[s.id] || 0; if (c > 0) { const b = document.createElement('span'); b.className = 'day-count'; b.textContent = (s.abbrev || s.id) + ' ' + c; countsDiv.appendChild(b); } });
        headerCell.appendChild(countsDiv);
        th.appendChild(headerCell);
        if (isWeekend(y, m, d)) th.classList.add('weekend');
        if (highlightDay && d === highlightDay) {
          th.classList.add('today');
          th.setAttribute('aria-current', 'date');
        }
        trh.appendChild(th);
      }
      thead.appendChild(trh);
      table.appendChild(thead);

      // Build tbody
      const tbody = document.createElement('tbody');
      const shifts = getAllShifts();
      if (!staff.length) {
        const emptyRow = document.createElement('tr');
        const emptyCell = document.createElement('td');
        emptyCell.className = 'empty-state-cell';
        emptyCell.setAttribute('colspan', days + 1);
        emptyCell.innerHTML = '<strong>表示できる職員がいません。</strong><div>「職員設定」タブから職員を追加してください。</div>';
        emptyRow.appendChild(emptyCell);
        tbody.appendChild(emptyRow);
        table.appendChild(tbody);
        return;
      }

      for (let r = 0; r < staff.length; r++) {
        const st = staff[r];
        const row = document.createElement('tr');
        row.dataset.team = st.team || '';
        row.dataset.staffId = st.id;
        const nameCell = document.createElement('td');
        nameCell.className = 'name-cell';
        nameCell.title = st.name;
        const index = document.createElement('span'); index.className = 'row-index'; index.textContent = pad2(r + 1);
        const info = document.createElement('div'); info.className = 'name-info';
        const primary = document.createElement('span'); primary.className = 'name-primary'; primary.textContent = st.name;
        info.appendChild(primary);
        if (st.team) {
          const badge = document.createElement('span'); badge.className = 'team-badge'; badge.textContent = teamDisplayName(st.team, options);
          info.appendChild(badge);
        }
        const statsBtn = document.createElement('button'); statsBtn.type='button'; statsBtn.className='btn-mini'; statsBtn.textContent='集計'; statsBtn.addEventListener('click', () => togglePersonStats(row, st.id)); nameCell.append(index, info, statsBtn);
        row.appendChild(nameCell);
        const assign = sched.assignments[st.id] || {};
        for (let d = 1; d <= days; d++) {
          const td = document.createElement('td');
          if (isWeekend(y, m, d)) td.classList.add('weekend');
          if (highlightDay && d === highlightDay) td.classList.add('today');
          const cell = document.createElement('div');
          cell.className = 'cell';
          cell.setAttribute('tabindex', '0');
          cell.setAttribute('role', 'gridcell');
          cell.dataset.staffId = st.id;
          cell.dataset.day = String(d);
          const wrap = document.createElement('div');
          wrap.className = 'cell-wrap';
          const val = assign[String(d)] || null;
          const savedAssign = (saved.assignments[st.id] || {});
          const savedVal = savedAssign[String(d)] || null;
          if (val !== savedVal) td.classList.add('staged');
          if (val) td.classList.add('has-value');
          wrap.append(renderCellText(val, shifts));
          // Warning check
          const warn = computeWarningForCell(sched, y, m, st.id, d, options);
          if (warn) {
            const w = document.createElement('span'); w.className = 'warn-flag'; w.textContent = '⚠'; w.title = '勤務規則と矛盾しています。夜勤入りの翌日は「明け」、翌々日は「休」が基本です。';
            wrap.appendChild(w);
            td.classList.add('has-warning');
          }
          const shiftObj = val ? shifts.find(s => s.id === val) : null;
          cell.title = shiftObj ? shiftObj.label || shiftObj.abbrev || shiftObj.id : '未設定';
          cell.setAttribute('aria-label', shiftObj ? (shiftObj.label || shiftObj.abbrev || shiftObj.id) : '未設定');
          cell.dataset.shiftId = val || '';
          cell.appendChild(wrap);
          cell.addEventListener('dblclick', () => openEditorForCell(cell));
          cell.addEventListener('click', (e) => { if (document.activeElement !== cell) cell.focus(); });
          td.appendChild(cell);
          row.appendChild(td);
        }
        tbody.appendChild(row);
      }
      table.appendChild(tbody);
    }

    function togglePersonStats(row, staffId) {
      const existing = row.querySelector('.person-stats');
      if (existing) { existing.remove(); return; }
      const y = AppState.year, m = AppState.month;
      const sched = getWorkingSchedule(y, m);
      const days = monthDays(y, m);
      const asg = sched.assignments[staffId] || {};
      const counts = new Map();
      for (let d = 1; d <= days; d++) {
        const v = asg[String(d)] || null; if (!v) continue;
        counts.set(v, (counts.get(v) || 0) + 1);
      }
      const shifts = getAllShifts();
      const infoCell = row.querySelector('.name-cell');
      const box = document.createElement('div'); box.className = 'person-stats'; box.setAttribute('data-staff', staffId);
      for (const s of shifts) {
        const n = counts.get(s.id) || 0; if (!n) continue;
        const span = document.createElement('span'); span.className = 'stat'; span.textContent = (s.abbrev || s.id) + ' ' + n; box.appendChild(span);
      }
      infoCell.appendChild(box);
    }

    function createShiftLegend() {
      const shifts = getAllShifts();
      if (!shifts.length) return null;
      const legendWrap = document.createElement('div');
      legendWrap.className = 'shift-legend';
      const label = document.createElement('span');
      label.className = 'legend-title';
      label.textContent = 'シフト凡例';
      legendWrap.appendChild(label);
      shifts.forEach((s) => {
        const item = document.createElement('span');
        item.className = 'legend-item';
        const abbrev = document.createElement('span');
        abbrev.className = 'legend-abbrev';
        abbrev.textContent = s.abbrev || s.id;
        const name = document.createElement('span');
        name.className = 'legend-name';
        name.textContent = s.label || s.id;
        item.append(abbrev, name);
        legendWrap.appendChild(item);
      });
      return legendWrap;
    }
  }

  function renderCellText(shiftId, shifts) {
    const span = document.createElement('span');
    if (!shiftId) { span.textContent = ''; return span; }
    const s = (shifts || getAllShifts()).find(x => x.id === shiftId);
    span.textContent = s ? (s.abbrev || s.label || s.id) : shiftId;
    return span;
  }

  function computeWarningForCell(schedule, y, m, staffId, day, options) {
    const days = monthDays(y, m);
    const asg = schedule.assignments[staffId] || {};
    const v = asg[String(day)] || null;
    const opts = options || getOptions();
    if (v === 'NIN') {
      if (day === days) {
        return !opts.allowMonthEndNightOnly; // at month end: only allowed if option set
      }
      const next = asg[String(day + 1)] || null;
      if (next !== 'NOUT') return true;
      if (day + 2 <= days) {
        const nn = asg[String(day + 2)] || null;
        if (nn !== 'OFF') return true;
      }
      return false;
    }
    if (day === 1 && (asg['1'] === 'NOUT') && !opts.allowMonthStartPostNight) {
      return true;
    }
    return false;
  }

  // Floating editor
  function openEditorForCell(cell) {
    const editor = $('#cell-editor');
    const select = $('#cell-editor-select');
    const staffId = cell.dataset.staffId; const day = Number(cell.dataset.day);
    const rect = cell.getBoundingClientRect();
    const top = rect.top + window.scrollY; const left = rect.left + window.scrollX;
    editor.style.top = `${top - 2}px`; editor.style.left = `${left - 2}px`;
    // populate options
    const shifts = getAllShifts();
    select.innerHTML = '';
    const emptyOpt = document.createElement('option'); emptyOpt.value = ''; emptyOpt.textContent = '(空)'; select.appendChild(emptyOpt);
    for (const s of shifts) {
      const opt = document.createElement('option');
      opt.value = s.id; opt.textContent = `${s.abbrev || s.id} - ${s.label}`;
      select.appendChild(opt);
    }
    // set current value
    const sch = getSchedule(AppState.year, AppState.month);
    const cur = (sch.assignments[staffId] || {})[String(day)] || '';
    select.value = cur;
    // show
    editor.setAttribute('aria-hidden', 'false');
    select.focus();

    const onBlur = (e) => {
      // commit on blur? Only if target is not editor
      setTimeout(() => {
        if (!editor.contains(document.activeElement)) closeEditor();
      }, 0);
    };
    select.addEventListener('blur', onBlur, { once: true });

    function closeEditor() {
      editor.setAttribute('aria-hidden', 'true');
    }

    function commit(val) {
      const v = val || select.value;
      stageCellEdit(staffId, day, v || null);
      closeEditor();
      // re-focus the cell after commit
      requestAnimationFrame(() => {
        const refocus = document.querySelector(`.cell[data-staff-id="${staffId}"][data-day="${day}"]`);
        if (refocus) refocus.focus();
      });
    }

    select.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeEditor(); }
      else if (e.key === 'Tab') { // commit and move
        e.preventDefault(); const forward = !e.shiftKey; commit(); moveFocusFromCell(staffId, day, forward ? 'Tab' : 'Shift+Tab');
      }
    };
    select.onchange = () => commit();
  }

  function moveFocusFromCell(staffId, day, key) {
    const cells = $$('.grid tbody .cell');
    const idx = cells.findIndex(c => c.dataset.staffId === staffId && Number(c.dataset.day) === day);
    if (idx < 0) return;
    const cols = monthDays(AppState.year, AppState.month);
    const staff = getStaff().filter(s => s.active !== false);
    staff.sort((a, b) => {
      const rank = (t) => ({ A: 1, B: 2, C: 3 }[t] || 9);
      return (rank(a.team) - rank(b.team)) || (a.order - b.order);
    });
    const rows = staff.length;
    const r = Math.floor(idx / cols);
    const c = idx % cols;
    let nr = r, nc = c;
    switch (key) {
      case 'ArrowRight': nc = clamp(c + 1, 0, cols - 1); break;
      case 'ArrowLeft': nc = clamp(c - 1, 0, cols - 1); break;
      case 'ArrowDown': nr = clamp(r + 1, 0, rows - 1); break;
      case 'ArrowUp': nr = clamp(r - 1, 0, rows - 1); break;
      case 'Tab': if (c === cols - 1) { nc = 0; nr = clamp(r + 1, 0, rows - 1); } else { nc = c + 1; } break;
      case 'Shift+Tab': if (c === 0) { nc = cols - 1; nr = clamp(r - 1, 0, rows - 1); } else { nc = c - 1; } break;
    }
    const target = cells[nr * cols + nc];
    if (target) target.focus();
  }

  function onScheduleKeyDown(e) {
    const cell = e.target.closest('.cell');
    if (!cell) return;
    const staffId = cell.dataset.staffId; const day = Number(cell.dataset.day);
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault(); moveFocusFromCell(staffId, day, e.key); return;
    }
    if (e.key === 'Enter') { e.preventDefault(); openEditorForCell(cell); return; }
    if (e.key === 'Escape') { e.preventDefault(); cell.blur(); return; }
    if (e.key === 'Tab') { e.preventDefault(); moveFocusFromCell(staffId, day, e.shiftKey ? 'Shift+Tab' : 'Tab'); return; }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); undo(); return; }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'y' || (e.shiftKey && (e.key === 'Z' || e.key === 'z')))) { e.preventDefault(); redo(); return; }
  }

  // ------------------------------
  // Pending edit helpers (batch apply)
  // ------------------------------
  function getWorkingSchedule(y, m) {
    const saved = getSchedule(y, m);
    const out = { year: saved.year, month: saved.month, assignments: {} };
    for (const sid of Object.keys(saved.assignments || {})) {
      out.assignments[sid] = { ...(saved.assignments[sid] || {}) };
    }
    const p = (AppState.pending[ymKey(y, m)]) || {};
    for (const sid of Object.keys(p)) {
      out.assignments[sid] = { ...(out.assignments[sid] || {}), ...(p[sid] || {}) };
    }
    return out;
  }

  function updatePendingUI() {
    const y = AppState.year, m = AppState.month;
    const ym = ymKey(y, m);
    const p = (AppState.pending[ym]) || {};
    let count = 0;
    for (const sid of Object.keys(p)) count += Object.keys(p[sid] || {}).length;
    const info = document.getElementById('pending-info');
    const apply = document.getElementById('apply-pending');
    const discard = document.getElementById('discard-pending');
    if (info) info.textContent = `保留中: ${count} 件`;
    if (apply) apply.disabled = count === 0;
    if (discard) discard.disabled = count === 0;
  }

  function stageCellEdit(staffId, day, value) {
    const y = AppState.year, m = AppState.month; const ym = ymKey(y, m);
    const saved = getSchedule(y, m);
    const savedVal = ((saved.assignments[staffId] || {})[String(day)] ?? null);
    const v = (value == null || value === '') ? null : value;
    if (v === savedVal) {
      if (AppState.pending[ym] && AppState.pending[ym][staffId]) {
        delete AppState.pending[ym][staffId][String(day)];
      }
    } else {
      if (!AppState.pending[ym]) AppState.pending[ym] = {};
      if (!AppState.pending[ym][staffId]) AppState.pending[ym][staffId] = {};
      AppState.pending[ym][staffId][String(day)] = v;
      // simple cascade preview for NIN
      if (v === 'NIN') {
        const work = getWorkingSchedule(y, m);
        const days = monthDays(y, m);
        if (day < days) {
          const d1 = String(day + 1);
          const cur1 = (work.assignments[staffId] || {})[d1] || null;
          if (!cur1) {
            AppState.pending[ym][staffId][d1] = 'NOUT';
          }
        }
        if (day + 1 < days) {
          const d2 = String(day + 2);
          const cur2 = (getWorkingSchedule(y, m).assignments[staffId] || {})[d2] || null;
          if (!cur2) {
            AppState.pending[ym][staffId][d2] = 'OFF';
          }
        }
      }
    }
    // Refresh schedule view while keeping scroll position
    const wrap = document.querySelector('.grid-wrap');
    const sl = wrap ? wrap.scrollLeft : 0, st = wrap ? wrap.scrollTop : 0;
    const active = document.activeElement && document.activeElement.classList.contains('cell') ? document.activeElement : null;
    const sid = active ? active.getAttribute('data-staff-id') : null;
    const dy = active ? active.getAttribute('data-day') : null;
    renderSchedulePage();
    const wrap2 = document.querySelector('.grid-wrap');
    if (wrap2) { wrap2.scrollLeft = sl; wrap2.scrollTop = st; }
    if (sid && dy) {
      const refocus = document.querySelector(`.cell[data-staff-id="${sid}"][data-day="${dy}"]`);
      if (refocus) refocus.focus();
    }
  }

  function applyPendingChanges() {
    const y = AppState.year, m = AppState.month; const ym = ymKey(y, m);
    const p = AppState.pending[ym]; if (!p) { renderSchedulePage(); return; }
    const sch = getSchedule(y, m);
    for (const sid of Object.keys(p)) {
      for (const dk of Object.keys(p[sid] || {})) {
        const day = Number(dk);
        applyAssignmentToSchedule(sch, sid, day, p[sid][dk]);
      }
    }
    setSchedule(y, m, sch);
    delete AppState.pending[ym];
    renderSchedulePage();
  }

  function discardPendingChanges() {
    const y = AppState.year, m = AppState.month; const ym = ymKey(y, m);
    delete AppState.pending[ym];
    renderSchedulePage();
  }

  function applyAssignmentToSchedule(sch, staffId, day, value) {
    const asg = sch.assignments[staffId] || (sch.assignments[staffId] = {});
    const key = String(day);
    const prev = asg[key] ?? null;
    if (prev === value) return;
    if (prev === 'NIN') {
      clearAutoChainFromSource(sch, staffId, day);
    }
    if (value == null || value === '') delete asg[key]; else asg[key] = value;
    if (value === 'NIN') {
      const days = monthDays(sch.year, sch.month);
      if (day !== days) {
        const d1k = String(day + 1);
        const d2k = String(day + 2);
        if (!asg[d1k] || asg[`__auto:${d1k}`]) { asg[d1k] = 'NOUT'; asg[`__auto:${d1k}`] = day; }
        if (day + 2 <= days) { if (!asg[d2k] || asg[`__auto:${d2k}`]) { asg[d2k] = 'OFF'; asg[`__auto:${d2k}`] = day; } }
      }
    } else {
      if (asg[`__auto:${key}`]) delete asg[`__auto:${key}`];
    }
  }

  function undo() {
    const item = AppState.undo.pop();
    if (!item) return;
    const { y, m, staffId, day, prev, prevAuto } = item;
    const sch = getSchedule(y, m);
    const asg = sch.assignments[staffId] || (sch.assignments[staffId] = {});
    if (prev == null) delete asg[String(day)]; else asg[String(day)] = prev;
    // clear auto chain if needed
    clearAutoChainFromSource(sch, staffId, day);
    setSchedule(y, m, sch);
    AppState.redo.push(item);
    renderSchedulePage();
  }
  function redo() {
    const item = AppState.redo.pop();
    if (!item) return;
    const { y, m, staffId, day, next } = item;
    applyCellCommit(staffId, day, next, true, false); // push to undo again
  }

  function applyCellCommit(staffId, day, value, userInitiated, pushUndo = true) {
    const y = AppState.year, m = AppState.month;
    const sch = getSchedule(y, m);
    const asg = sch.assignments[staffId] || (sch.assignments[staffId] = {});
    const key = String(day);
    const prev = asg[key] ?? null;
    if (prev === value) return; // no-op

    // If changing away from NIN, clear chain from this source
    if (prev === 'NIN') {
      clearAutoChainFromSource(sch, staffId, day);
    }

    // Assign new value
    if (value == null || value === '') delete asg[key]; else asg[key] = value;

    // Cascade rules if NIN
    if (value === 'NIN') {
      const opts = getOptions();
      const days = monthDays(y, m);
      if (day === days) {
        // last day
        if (!opts.allowMonthEndNightOnly) {
          // set warning only; keep as is
        }
      } else {
        const d1k = String(day + 1);
        const d2k = String(day + 2);
        // setIfEmptyOrAuto
        if (!asg[d1k] || asg[`__auto:${d1k}`]) {
          asg[d1k] = 'NOUT';
          asg[`__auto:${d1k}`] = day; // store source day
        }
        if (day + 2 <= days) {
          if (!asg[d2k] || asg[`__auto:${d2k}`]) {
            asg[d2k] = 'OFF';
            asg[`__auto:${d2k}`] = day;
          }
        }
      }
    } else {
      // If overwriting an auto cell value that came from a prior source, clear its auto flag
      if (asg[`__auto:${key}`]) delete asg[`__auto:${key}`];
    }

    if (pushUndo) {
      AppState.undo.push({ y, m, staffId, day, prev, prevAuto: false, next: value });
      if (AppState.undo.length > 50) AppState.undo.shift();
      AppState.redo = [];
    }

    setSchedule(y, m, sch);
    // Re-render only the table to keep performance OK
    const wrap = $('.grid');
    if (wrap) {
      // minimal rerender by re-calling schedule page renderer (simple & safe)
      renderSchedulePage();
    }
  }

  function clearAutoChainFromSource(schedule, staffId, sourceDay) {
    const asg = schedule.assignments[staffId] || {};
    const y = schedule.year, m = schedule.month; const days = monthDays(y, m);
    for (let d = sourceDay + 1; d <= Math.min(sourceDay + 2, days); d++) {
      const k = String(d);
      if (asg[`__auto:${k}`] === sourceDay) {
        delete asg[k];
        delete asg[`__auto:${k}`];
      }
    }
  }

  // ------------------------------
  // Staff Page
  // ------------------------------
  function renderStaffPage() {
    const app = $('#app');
    app.innerHTML = '';
    const section = document.createElement('div');
    section.className = 'section';

    const toolbar = document.createElement('div');
    toolbar.className = 'toolbar';

    const opts = getOptions();
    const teamNameInput = (key, label) => {
      const lab = document.createElement('label'); lab.textContent = label + ' ';
      const inp = document.createElement('input'); inp.type = 'text'; inp.value = opts.teamNames[key] || '';
      inp.size = 8; inp.setAttribute('aria-label', label);
      inp.addEventListener('change', () => {
        const o = getOptions(); o.teamNames[key] = sanitizeText(inp.value).slice(0, 20); setOptions(o); renderSchedulePage();
      });
      lab.appendChild(inp); return lab;
    };

    const addBtn = document.createElement('button'); addBtn.id = 'add-staff'; addBtn.textContent = '職員を追加';
    addBtn.addEventListener('click', () => {
      const name = prompt('新しい職員の氏名');
      if (!name) return;
      const staff = getStaff();
      const maxOrder = staff.reduce((p, s) => Math.max(p, s.order || 0), 0);
      staff.push({ id: uuid(), name: sanitizeText(name).slice(0, 40), team: null, order: maxOrder + 1, active: true });
      setStaff(staff);
      renderStaffPage(); if (AppState.route === '#/schedule') renderSchedulePage();
    });

    const sortBtn = document.createElement('button'); sortBtn.textContent = 'チーム→氏名かな順でソート';
    sortBtn.addEventListener('click', () => {
      const staff = getStaff();
      const rank = (t) => ({ A: 1, B: 2, C: 3 }[t] || 9);
      staff.sort((a, b) => rank(a.team) - rank(b.team) || (a.name || '').localeCompare(b.name || '', 'ja'));
      staff.forEach((s, i) => s.order = i);
      setStaff(staff);
      renderStaffPage();
      if (AppState.route === '#/schedule') renderSchedulePage();
    });

    const autoBtn = document.createElement('button'); autoBtn.id = 'auto-distribute'; autoBtn.textContent = '勤務表を自動振り分け';
    autoBtn.addEventListener('click', () => autoDistributeShiftsForMonth());
    const autoInfo = document.createElement('span'); autoInfo.className = 'muted';
    autoInfo.textContent = `対象: ${formatYearMonth(AppState.year, AppState.month)}`;

    toolbar.append(
      teamNameInput('A', 'チーム1 名称'),
      teamNameInput('B', 'チーム2 名称'),
      teamNameInput('C', 'チーム3 名称'),
      addBtn,
      sortBtn,
      autoBtn,
      autoInfo,
    );
    section.appendChild(toolbar);

    const groups = groupStaffByTeam();
    const container = document.createElement('div'); container.className = 'staff-list';

    for (const g of groups) {
      const title = document.createElement('div'); title.className = 'group-title'; title.textContent = g.title; container.appendChild(title);
      for (const s of g.items) {
        container.appendChild(renderStaffRow(s));
      }
      if (!g.items.length) {
        const em = document.createElement('div'); em.className = 'muted'; em.textContent = '（なし）'; container.appendChild(em);
      }
    }

    section.appendChild(container);
    app.appendChild(section);
  }

  function groupStaffByTeam() {
    const opts = getOptions();
    const staff = getStaff();
    staff.sort((a, b) => {
      const rank = (t) => ({ A: 1, B: 2, C: 3 }[t] || 9);
      return (rank(a.team) - rank(b.team)) || (a.order - b.order);
    });
    const groups = [
      { key: 'A', title: opts.teamNames.A || 'チームA', items: [] },
      { key: 'B', title: opts.teamNames.B || 'チームB', items: [] },
      { key: 'C', title: opts.teamNames.C || 'チームC', items: [] },
      { key: null, title: '（未設定）', items: [] },
      { key: 'inactive', title: '（削除済み）', items: [] },
    ];
    for (const s of staff) {
      if (s.active === false) groups[4].items.push(s);
      else if (s.team === 'A') groups[0].items.push(s);
      else if (s.team === 'B') groups[1].items.push(s);
      else if (s.team === 'C') groups[2].items.push(s);
      else groups[3].items.push(s);
    }
    return groups;
  }

  function renderStaffRow(s) {
    const row = document.createElement('div'); row.className = 'staff-row'; row.draggable = false;
    if (s.active === false) row.setAttribute('aria-disabled', 'true');
    row.dataset.id = s.id;
    // drag
    row.addEventListener('dragend', () => row.classList.remove('dragging'));
    row.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; });
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      const fromId = e.dataTransfer.getData('text/plain');
      const toId = s.id;
      if (!fromId || fromId === toId) return;
      reorderStaff(fromId, toId);
    });

    // removed left grab icon; previously used for drag
    const name = document.createElement('div');
    const nameInput = document.createElement('input'); nameInput.type = 'text'; nameInput.value = s.name || '';
    nameInput.className = 'w-100';
    nameInput.addEventListener('change', () => { s.name = sanitizeText(nameInput.value).slice(0, 40); updateStaff(s); });
    name.appendChild(nameInput);

    const team = document.createElement('div');
    const teamSel = document.createElement('select');
    const opts = getOptions();
    const addOpt = (val, label) => { const o = document.createElement('option'); o.value = val; o.textContent = label; teamSel.appendChild(o); };
    addOpt('', '（未設定）'); addOpt('A', opts.teamNames.A); addOpt('B', opts.teamNames.B); addOpt('C', opts.teamNames.C);
    teamSel.value = s.team || '';
    teamSel.addEventListener('change', () => { s.team = teamSel.value || null; updateStaff(s); renderStaffPage(); if (AppState.route === '#/schedule') renderSchedulePage(); });
    team.appendChild(teamSel);

    const daysInMonth = monthDays(AppState.year, AppState.month);
    const defaultRest = Math.max(Math.ceil(daysInMonth / 5), 0);
    const defaultNight = Math.min(4, Math.max(0, Math.floor(daysInMonth / 2)));

    const quotas = document.createElement('div'); quotas.className = 'staff-quotas';
    const restLabel = document.createElement('label'); restLabel.className = 'field-inline'; restLabel.textContent = '休';
    const restInput = document.createElement('input'); restInput.type = 'number'; restInput.min = 0; restInput.max = daysInMonth;
    restInput.value = s.restDays != null ? s.restDays : defaultRest;
    restInput.addEventListener('change', () => {
      let val = Number(restInput.value);
      if (!Number.isFinite(val)) val = defaultRest;
      val = Math.round(val);
      val = clamp(val, 0, daysInMonth);
      restInput.value = val;
      s.restDays = val;
      updateStaff(s);
    });
    restLabel.appendChild(restInput);

    const nightLabel = document.createElement('label'); nightLabel.className = 'field-inline'; nightLabel.textContent = '夜勤';
    const nightInput = document.createElement('input'); nightInput.type = 'number'; nightInput.min = 0; nightInput.max = Math.max(0, Math.floor(daysInMonth / 2));
    nightInput.value = s.nightQuota != null ? s.nightQuota : Math.min(defaultNight, Number(nightInput.max));
    nightInput.addEventListener('change', () => {
      let val = Number(nightInput.value);
      if (!Number.isFinite(val)) val = Math.min(defaultNight, Number(nightInput.max));
      val = Math.round(val);
      val = clamp(val, 0, Number(nightInput.max));
      nightInput.value = val;
      s.nightQuota = val;
      updateStaff(s);
    });
    nightLabel.appendChild(nightInput);
    quotas.append(restLabel, nightLabel);

    const controls = document.createElement('div'); controls.className = 'staff-controls';
    const prevLabel = document.createElement('label'); prevLabel.className = 'field-inline';
    const prevCheck = document.createElement('input'); prevCheck.type = 'checkbox'; prevCheck.checked = !!s.startWithPostNight;
    prevCheck.addEventListener('change', () => { s.startWithPostNight = !!prevCheck.checked; updateStaff(s); });
    prevLabel.append(prevCheck, document.createTextNode('月初は明け'));

    const actions = document.createElement('div'); actions.className = 'staff-actions';
    const delBtn = document.createElement('button'); delBtn.textContent = s.active === false ? '復元' : '削除';
    delBtn.addEventListener('click', () => { s.active = s.active === false ? true : false; updateStaff(s); renderStaffPage(); if (AppState.route === '#/schedule') renderSchedulePage(); });
    const upBtn = document.createElement('button'); upBtn.textContent = '↑'; upBtn.addEventListener('click', () => moveStaffRelative(s.id, -1));
    const downBtn = document.createElement('button'); downBtn.textContent = '↓'; downBtn.addEventListener('click', () => moveStaffRelative(s.id, +1));
    actions.appendChild(upBtn); actions.appendChild(downBtn); actions.appendChild(delBtn);

    controls.append(prevLabel, actions);

    row.append(name, team, quotas, controls);
    return row;
  }

  function updateStaff(next) {
    const staff = getStaff();
    const idx = staff.findIndex(x => x.id === next.id);
    if (idx >= 0) staff[idx] = next; else staff.push(next);
    setStaff(staff);
  }

  function reorderStaff(fromId, toId) {
    const staff = getStaff();
    const a = staff.findIndex(s => s.id === fromId);
    const b = staff.findIndex(s => s.id === toId);
    if (a < 0 || b < 0) return;
    const [item] = staff.splice(a, 1);
    staff.splice(b, 0, item);
    staff.forEach((s, i) => s.order = i);
    setStaff(staff);
    renderStaffPage(); if (AppState.route === '#/schedule') renderSchedulePage();
  }

  function moveStaffRelative(staffId, delta) {
    const staff = getStaff().slice();
    staff.sort((a, b) => (a.order - b.order));
    const idx = staff.findIndex(s => s.id === staffId);
    if (idx < 0) return;
    const j = Math.max(0, Math.min(staff.length - 1, idx + delta));
    if (j === idx) return;
    const tmp = staff[idx].order;
    staff[idx].order = staff[j].order;
    staff[j].order = tmp;
    staff.sort((a, b) => a.order - b.order).forEach((s, i) => s.order = i);
    setStaff(staff);
    renderStaffPage(); if (AppState.route === '#/schedule') renderSchedulePage();
  }

  function autoDistributeShiftsForMonth() {
    const year = AppState.year, month = AppState.month;
    const staff = getStaff().filter(s => s.active !== false);
    if (!staff.length) { alert('有効な職員がいません。'); return; }
    if (!confirm(`${formatYearMonth(year, month)}の勤務表を自動で作成します。\n既存の勤務表は上書きされます。よろしいですか？`)) return;
    const result = buildAutoSchedule(year, month, staff);
    if (!result.ok) {
      alert(result.message || '自動振り分けに失敗しました。設定を見直してください。');
      return;
    }
    const schedule = getSchedule(year, month);
    schedule.assignments = result.assignments;
    setSchedule(year, month, schedule);
    AppState.undo = [];
    AppState.redo = [];
    delete AppState.pending[ymKey(year, month)];
    renderSchedulePage();
    const lines = ['自動振り分けを完了しました。'];
    if (result.warnings && result.warnings.length) {
      lines.push('達成できなかった夜勤回数があります:');
      lines.push(...result.warnings);
    }
    alert(lines.join('\n'));
  }

  function buildAutoSchedule(year, month, staffList) {
    const days = monthDays(year, month);
    const assignments = {};
    const warnings = [];
    const errors = [];
    for (const member of staffList) {
      const restDefault = Math.max(Math.ceil(days / 5), 0);
      const nightDefault = Math.min(4, Math.max(0, Math.floor(days / 2)));
      let restDays = member.restDays != null ? Number(member.restDays) : restDefault;
      let nightQuota = member.nightQuota != null ? Number(member.nightQuota) : nightDefault;
      restDays = clamp(Math.round(Number.isFinite(restDays) ? restDays : restDefault), 0, days);
      nightQuota = clamp(Math.round(Number.isFinite(nightQuota) ? nightQuota : nightDefault), 0, Math.max(0, Math.floor(days / 2)));
      const startWithPostNight = !!member.startWithPostNight;
      const plan = buildAutoScheduleForStaff(days, {
        restDays,
        nightQuota,
        startWithPostNight,
        name: member.name || '',
      });
      if (!plan.ok) {
        errors.push(`${member.name || '（氏名未設定）'}: ${plan.reason || '条件を満たせませんでした'}`);
        continue;
      }
      assignments[member.id] = plan.map;
      if (plan.scheduledNights !== plan.targetNights) {
        warnings.push(`${member.name || '（氏名未設定）'} 夜勤 ${plan.scheduledNights}/${plan.targetNights}`);
      }
    }
    if (errors.length) {
      return { ok: false, message: errors.join('\n') };
    }
    return { ok: true, assignments, warnings };
  }

  function buildAutoScheduleForStaff(days, config) {
    const MAX_STREAK = 4;
    const assignments = new Array(days).fill(null);
    const lockedOff = new Set();
    const restTarget = clamp(config.restDays ?? 0, 0, days);
    let restRemaining = restTarget;

    const setValue = (day, value) => {
      if (day < 1 || day > days) return false;
      const idx = day - 1;
      if (assignments[idx] && assignments[idx] !== value) return false;
      assignments[idx] = value;
      return true;
    };

    const setOff = (day, lock = false) => {
      if (!setValue(day, 'OFF')) return false;
      if (lock) lockedOff.add(day);
      return true;
    };

    if (config.startWithPostNight) {
      if (!setValue(1, 'NOUT')) return { ok: false, reason: '月初を「明け」に設定できませんでした' };
      if (restRemaining > 0) {
        if (!setOff(2, true)) return { ok: false, reason: '月初の休みを確保できませんでした' };
        restRemaining -= 1;
      }
    }

    const initialOff = assignments.filter(v => v === 'OFF').length;
    restRemaining = restTarget - initialOff;
    if (restRemaining < 0) {
      return { ok: false, reason: '設定された休み回数が不足しています' };
    }

    const maxNightsByDays = Math.max(0, Math.floor((days - 2) / 3));
    const requestedNights = clamp(config.nightQuota ?? 0, 0, maxNightsByDays);
    let targetNights = Math.min(requestedNights, restRemaining);
    let scheduledNights = 0;

    const canPlaceNight = (day) => {
      if (day < 1 || day > days - 2) return false;
      const idx = day - 1;
      return [idx, idx + 1, idx + 2].every(i => assignments[i] == null);
    };

    const placeNight = (day) => {
      if (restRemaining <= 0) return false;
      if (!canPlaceNight(day)) return false;
      const idx = day - 1;
      assignments[idx] = 'NIN';
      assignments[idx + 1] = 'NOUT';
      assignments[idx + 2] = 'OFF';
      lockedOff.add(day + 2);
      restRemaining -= 1;
      scheduledNights += 1;
      return true;
    };

    const tryPlaceNightNear = (target) => {
      for (let offset = 0; offset <= days; offset++) {
        const forward = target + offset;
        if (forward >= 1 && forward <= days - 2 && canPlaceNight(forward)) {
          return placeNight(forward);
        }
        if (offset === 0) continue;
        const backward = target - offset;
        if (backward >= 1 && backward <= days - 2 && canPlaceNight(backward)) {
          return placeNight(backward);
        }
      }
      return false;
    };

    if (targetNights > 0) {
      const spacing = (days - 2) / targetNights;
      for (let i = 0; i < targetNights; i++) {
        if (restRemaining <= 0) break;
        const ideal = Math.max(1, Math.round((i + 0.5) * spacing));
        const placed = tryPlaceNightNear(ideal);
        if (!placed) {
          break;
        }
      }
    }

    for (let i = 0; i < days; i++) {
      if (assignments[i] == null) assignments[i] = 'D';
    }

    const currentOff = assignments.filter(v => v === 'OFF').length;
    restRemaining = restTarget - currentOff;
    if (restRemaining < 0) {
      return { ok: false, reason: '休みの配置が過剰になりました' };
    }

    if (!insertAdditionalOffs(assignments, restRemaining, lockedOff)) {
      return { ok: false, reason: '休みを十分に配置できませんでした' };
    }

    if (!enforceMaxWorkingStreak(assignments, MAX_STREAK, lockedOff)) {
      return { ok: false, reason: '設定された休みでは5連勤を避けられません' };
    }

    const finalOff = assignments.filter(v => v === 'OFF').length;
    if (finalOff !== restTarget) {
      return { ok: false, reason: '休みの日数が設定値と一致しません' };
    }

    const maxStreak = maxWorkingRunLength(assignments);
    if (maxStreak > MAX_STREAK) {
      return { ok: false, reason: '5連勤未満に抑えられませんでした' };
    }

    const map = {};
    for (let i = 0; i < days; i++) {
      const val = assignments[i];
      if (val && val !== '') {
        map[String(i + 1)] = val;
      }
    }

    return {
      ok: true,
      map,
      scheduledNights,
      targetNights: requestedNights,
      restTarget,
    };
  }

  function insertAdditionalOffs(assignments, count, lockedOff) {
    let remaining = count;
    while (remaining > 0) {
      const run = findLongestWorkingRun(assignments);
      if (!run || !run.dIndices.length) return false;
      const idx = run.dIndices[Math.floor(run.dIndices.length / 2)];
      assignments[idx] = 'OFF';
      remaining -= 1;
    }
    return true;
  }

  function enforceMaxWorkingStreak(assignments, limit, lockedOff) {
    while (true) {
      const run = findWorkingRunExceeding(assignments, limit);
      if (!run) return true;
      const candidates = run.dIndices.filter(i => assignments[i] === 'D');
      if (!candidates.length) return false;
      const target = candidates[Math.floor(candidates.length / 2)];
      assignments[target] = 'OFF';
      const donor = findRemovableOff(assignments, lockedOff, run.start, run.end);
      if (donor == null) return false;
      assignments[donor] = 'D';
    }
  }

  function isWorkingShift(value) {
    return value && value !== 'OFF' && value !== 'NOUT';
  }

  function findLongestWorkingRun(assignments) {
    let best = null;
    let i = 0;
    while (i < assignments.length) {
      if (!isWorkingShift(assignments[i])) { i += 1; continue; }
      const start = i;
      const dIndices = [];
      while (i < assignments.length && isWorkingShift(assignments[i])) {
        if (assignments[i] === 'D') dIndices.push(i);
        i += 1;
      }
      const length = i - start;
      if (!best || length > best.length) {
        best = { start, end: i - 1, length, dIndices };
      }
    }
    return best;
  }

  function findWorkingRunExceeding(assignments, limit) {
    let i = 0;
    while (i < assignments.length) {
      if (!isWorkingShift(assignments[i])) { i += 1; continue; }
      const start = i;
      const dIndices = [];
      while (i < assignments.length && isWorkingShift(assignments[i])) {
        if (assignments[i] === 'D') dIndices.push(i);
        i += 1;
      }
      const length = i - start;
      if (length > limit) {
        return { start, end: i - 1, length, dIndices };
      }
    }
    return null;
  }

  function findRemovableOff(assignments, lockedOff, blockedStart, blockedEnd) {
    for (let i = assignments.length - 1; i >= 0; i--) {
      if (i >= blockedStart && i <= blockedEnd) continue;
      if (assignments[i] === 'OFF' && !lockedOff.has(i + 1)) {
        return i;
      }
    }
    return null;
  }

  function maxWorkingRunLength(assignments) {
    const run = findLongestWorkingRun(assignments);
    return run ? run.length : 0;
  }

  // ------------------------------
  // Import / Export
  // ------------------------------
  function onExportJSON() {
    const out = {};
    out.staff = getStaff();
    out.shifts = getCustomShifts();
    out.options = getOptions();
    out.schedules = {};
    for (const k of LS.keys()) {
      if (k.startsWith(SCHEDULE_PREFIX)) {
        out.schedules[k.slice(SCHEDULE_PREFIX.length)] = LS.get(k, null);
      }
    }
    const data = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(data);
    const a = document.createElement('a'); a.href = url; a.download = 'shift-data.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function onImportJSON() {
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json';
    inp.onchange = async () => {
      const file = inp.files && inp.files[0]; if (!file) return;
      const text = await file.text();
      let data; try { data = JSON.parse(text); } catch { alert('JSONの読み込みに失敗しました'); return; }
      const overwrite = confirm('読み込み：OKで上書き、キャンセルでマージ');
      importData(data, overwrite ? 'overwrite' : 'merge');
      renderSchedulePage(); renderStaffPage();
    };
    inp.click();
  }

  function importData(data, mode) {
    // Staff
    if (Array.isArray(data.staff)) {
      if (mode === 'overwrite') {
        setStaff(data.staff);
      } else {
        const existing = getStaff();
        const map = new Map(existing.map(s => [s.id, s]));
        for (const s of data.staff) map.set(s.id, s);
        setStaff(Array.from(map.values()));
      }
    }
    // Shifts (custom)
    if (Array.isArray(data.shifts)) {
      if (mode === 'overwrite') setCustomShifts(data.shifts);
      else setCustomShifts([...(getCustomShifts() || []), ...data.shifts].slice(0, 7));
    }
    // Options
    if (data.options && typeof data.options === 'object') {
      if (mode === 'overwrite') setOptions({ ...defaultOptions(), ...data.options });
      else setOptions({ ...getOptions(), ...data.options });
    }
    // Schedules
    if (data.schedules && typeof data.schedules === 'object') {
      for (const k of Object.keys(data.schedules)) {
        const sc = data.schedules[k];
        if (!sc || typeof sc !== 'object') continue;
        if (mode === 'overwrite') LS.set(`${SCHEDULE_PREFIX}${k}`, sc);
        else {
          const cur = LS.get(`${SCHEDULE_PREFIX}${k}`, null);
          if (!cur) LS.set(`${SCHEDULE_PREFIX}${k}`, sc);
          else {
            // simple merge: assignments by staff/day override existing
            for (const sid of Object.keys(sc.assignments || {})) {
              cur.assignments[sid] = { ...(cur.assignments[sid] || {}), ...(sc.assignments[sid] || {}) };
            }
            LS.set(`${SCHEDULE_PREFIX}${k}`, cur);
          }
        }
      }
    }
  }

  // ------------------------------
  // Helpers
  // ------------------------------
  function sanitizeText(s) {
    return (s == null ? '' : String(s)).replace(/[\u0000-\u001F\u007F]/g, '').trim();
  }

  // ------------------------------
  // Boot
  // ------------------------------
  // Ensure defaults
  initialStaffIfEmpty();

  // First render
  navigate(location.hash || '#/schedule');

})();
