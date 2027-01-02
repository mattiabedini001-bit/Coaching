/* Scheda allenamento — app per clienti e coach. Dati su Google Sheets tramite Apps Script. */
(function () {
  'use strict';

  const CFG = window.APP_CONFIG || {};
  const API = String(CFG.apiUrl || '');
  const COACH = CFG.coachName || 'il coach';
  const APP_NAME = CFG.appName || 'Scheda allenamento';

  /* ---------- helpers ---------- */
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const rich = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  function richBlock(arr) {
    if (!Array.isArray(arr)) arr = arr ? [String(arr)] : [];
    let html = '', list = null;
    for (const raw of arr) {
      const t = String(raw);
      if (t.startsWith('- ')) { (list = list || []).push('<li>' + rich(t.slice(2)) + '</li>'); continue; }
      if (list) { html += '<ul>' + list.join('') + '</ul>'; list = null; }
      html += '<p>' + rich(t) + '</p>';
    }
    if (list) html += '<ul>' + list.join('') + '</ul>';
    return html;
  }
  const clone = (o) => JSON.parse(JSON.stringify(o == null ? null : o));
  const num = (v) => { const t = String(v == null ? '' : v).trim().replace(',', '.'); if (t === '') return null; const n = Number(t); return Number.isFinite(n) ? n : null; };
  const fmt = (n) => (n == null || n === '' ? '' : String(n).replace('.', ','));
  const GG = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
  const MM = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
  /* "28 dicembre – 3 gennaio" → "28 dic – 3 gen": solo a schermo, il programma resta com'è */
  const shortMonths = (t) => String(t || '').replace(/\b(gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)\b/gi, (m) => m.slice(0, 3));
  function parseISO(s) { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; }
  function shortDate(s) { const d = parseISO(s); return d ? d.getDate() + ' ' + MM[d.getMonth()] : ''; }
  function longDate(s) { const d = parseISO(s); return d ? GG[d.getDay()] + ' ' + d.getDate() + ' ' + MM[d.getMonth()] : ''; }
  function stamp(iso) {
    const d = iso ? new Date(iso) : null;
    if (!d || isNaN(d)) return '';
    const p = (n) => String(n).padStart(2, '0');
    return d.getDate() + ' ' + MM[d.getMonth()] + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  const ICONS = {
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>', chev: '<path d="M9 5l7 7-7 7"/>', back: '<path d="M15 5l-7 7 7 7"/>',
    ref: '<path d="M20 11a8 8 0 1 0-2 6.5M20 4v7h-7"/>', warn: '<path d="M12 4L2.8 20h18.4zM12 10v4.5M12 17.4v.1"/>',
    cal: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h8"/>',
    paste: '<path d="M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14"/>', info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.8v.1"/>',
    list: '<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.1M4.5 12h.1M4.5 18h.1"/>'
  };
  const ic = (n) => '<svg class="i" viewBox="0 0 24 24" aria-hidden="true">' + ICONS[n] + '</svg>';
  const chev = '<span class="chev">' + ic('chev') + '</span>';
  const weekNum = (id) => { const m = /^w(\d+)$/.exec(id || ''); return m ? Number(m[1]) : 0; };

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* spazio non disponibile */ } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { /* ignora */ } }
  };
  const K = { code: 'sc:code', role: 'sc:role', bundle: 'sc:bundle', outbox: 'sc:outbox', view: 'sc:view', old: 'sc:old' };

  /* ---------- state ---------- */
  const S = {
    screen: 'boot', shell: null, code: null, role: null,
    online: navigator.onLine !== false,
    // cliente
    bundle: null, docs: {}, readOnly: false, netError: false, saveError: '', loadError: false,
    // coach
    clienti: null, coachClient: null, coachBundle: null, coachMeta: null, lastSync: '',
    ui: { importOpen: false, importText: '', parsed: null, importError: '', confirm: null, msg: '', busy: false },
    // vista
    weekId: null, dayId: null, weekManual: false, openNotes: {}, needsRender: false, loginError: '',
    openFor: null, openEx: '',   // esercizio aperto nella seduta mostrata
    coachView: 'sum'             // scheda del cliente (coach): 'sum' = riepilogo, 'day' = seduta aperta
  };
  const savedView = store.get(K.view, null);

  /* ---------- API ---------- */
  async function api(action, payload) {
    const body = Object.assign({ action: action, code: S.code }, payload || {});
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = setTimeout(() => { if (ctrl) ctrl.abort(); }, 25000);
    let res, j;
    try {
      res = await fetch(API, { method: 'POST', body: JSON.stringify(body), signal: ctrl ? ctrl.signal : undefined, redirect: 'follow' });
      j = await res.json();
    } catch (e) {
      const err = new Error('Connessione non disponibile.'); err.code = 'rete'; throw err;
    } finally { clearTimeout(timer); }
    if (!j || !j.ok) { const err = new Error((j && j.message) || 'Errore del server.'); err.code = (j && j.error) || 'errore'; throw err; }
    return j;
  }

  /* ---------- codice ---------- */
  function codeFromText(t) { const m = String(t || '').match(/[a-f0-9]{32,64}/i); return m ? m[0].toLowerCase() : null; }
  /* il codice sta dopo #c= (il browser non lo invia al server); ?c= resta letto per i link e le icone già in uso */
  function codeFromUrl() {
    try { return codeFromText(new URLSearchParams(location.hash.slice(1)).get('c')) || codeFromText(new URLSearchParams(location.search).get('c')); } catch (e) { return null; }
  }
  function clientLink(code) { const u = new URL('./', location.href); u.search = ''; u.hash = ''; return u.toString() + '#c=' + code; }

  /* titolo del programma senza il nome del cliente, che è già scritto accanto ("Scheda — Nome C." → "Scheda") */
  function programTitle(b) {
    const title = String((b && b.config && b.config.title) || '').trim();
    const name = String((b && b.cliente && b.cliente.nome) || '').trim().replace(/\.$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!title || !name) return title;
    const SEP = '[\\s—–\\-·:,|(]+';
    return title.replace(new RegExp('(^|' + SEP + ')((di|per)\\s+)?' + name + '\\.?\\)?(?=$|[^a-zà-ÿ0-9])', 'i'), '').replace(new RegExp('^' + SEP), '').trim();
  }

  /* quanti salvataggi non ancora inviati ci sono su questo dispositivo */
  function unsentCount() { const o = store.get(K.outbox, {}) || {}; return Object.keys(o).reduce((n, c) => n + Object.keys(o[c] || {}).length, 0); }
  /* toglie dalla copia locale i codici senza dati in sospeso */
  function cleanOutbox() {
    const o = store.get(K.outbox, null); if (!o) return;
    Object.keys(o).forEach((c) => { if (!o[c] || !Object.keys(o[c]).length) delete o[c]; });
    if (Object.keys(o).length) store.set(K.outbox, o); else store.del(K.outbox);
  }
  /* wipe = uscita voluntaria: sul dispositivo non resta nulla. Se invece è il codice a non valere più, i dati non inviati restano. */
  function logout(message, wipe) {
    store.del(K.code); store.del(K.role); store.del(K.bundle); store.del(K.view);
    if (wipe) { store.del(K.outbox); store.del(K.old); } else { if (S.code) store.set(K.old, S.code); cleanOutbox(); }
    Object.keys(W.timers).forEach((k) => clearTimeout(W.timers[k])); W.timers = {}; W.dirty.clear();
    S.code = null; S.role = null; S.bundle = null; S.docs = {}; S.clienti = null; S.coachBundle = null; S.coachClient = null;
    S.loginError = message || '';
    try { if (location.search || location.hash) history.replaceState(null, '', new URL('./', location.href).pathname); } catch (e) { /* ignora */ }
    go('login');
  }

  /* ---------- program accessors ---------- */
  function weeksOf(b) {
    return (b && b.weeks ? b.weeks : []).filter((w) => w && w.program)
      .map((w) => Object.assign({}, w.program, { id: w.id, _stato: w.stato, _note: w.note || '' }))
      .sort((a, b2) => (a.n || weekNum(a.id)) - (b2.n || weekNum(b2.id)));
  }
  function ctx() {
    if (S.role === 'coach') {
      const b = S.coachBundle;
      return { b: b, weeks: weeksOf(b), docs: (b && b.logs) || {}, readOnly: !canEdit(), coach: true, current: b && b.cliente.settimanaCorrente };
    }
    const b = S.bundle;
    return { b: b, weeks: weeksOf(b), docs: S.docs, readOnly: S.readOnly, coach: false, current: b && b.cliente.settimanaCorrente };
  }
  function curWeek(c) { return c.weeks.find((w) => w.id === S.weekId) || null; }
  function pickWeek(c) {
    if (!c.weeks.length) { S.weekId = null; return; }
    if (S.weekId && c.weeks.some((w) => w.id === S.weekId) && (S.weekManual || c.coach)) return;
    if (c.coach) { S.weekId = c.weeks[c.weeks.length - 1].id; return; }
    S.weekId = (c.current && c.weeks.some((w) => w.id === c.current)) ? c.current : c.weeks[c.weeks.length - 1].id;
  }
  function pickDay(c, w) {
    const ids = (w.days || []).map((d) => d.id).concat(['week']);
    if (S.dayId && ids.includes(S.dayId)) return;
    if (!c.coach && savedView && savedView.weekId === w.id && ids.includes(savedView.dayId)) { S.dayId = savedView.dayId; return; }
    const firstOpen = (w.days || []).find((d) => { const doc = c.docs[w.id + '_' + d.id]; return !(doc && doc.done); });
    S.dayId = firstOpen ? firstOpen.id : (w.days && w.days[0] ? w.days[0].id : 'week');
  }
  /* chi può scrivere: il cliente sulla sua scheda, il coach sulla scheda del cliente aperto */
  function canEdit() {
    if (S.role === 'cliente') return !S.readOnly;
    return S.role === 'coach' && S.screen === 'coach-client' && !!S.coachBundle;
  }
  /* documenti modificabili: quelli del cliente, oppure quelli del cliente aperto dal coach */
  function docsMap() {
    if (S.role === 'coach') { if (!S.coachBundle.logs) S.coachBundle.logs = {}; return S.coachBundle.logs; }
    return S.docs;
  }
  /* chiave di salvataggio: per il coach include il cliente (es. "alessio-b/w01_LUN") */
  const wkey = (doc) => (S.role === 'coach' ? S.coachClient + '/' + doc : doc);
  function splitKey(key) {
    const i = key.indexOf('/');
    return i < 0 ? { cliente: null, doc: key } : { cliente: key.slice(0, i), doc: key.slice(i + 1) };
  }
  function ensureSession(w, d) {
    const id = w + '_' + d; const m = docsMap();
    if (!m[id]) m[id] = { week: w, day: d, date: '', done: false, ex: {}, painMax: null, painWhere: '', morning: '', note: '', updatedAt: '' };
    if (!m[id].ex) m[id].ex = {};
    return m[id];
  }
  function ensureCheckin(w) {
    const id = w + '_week'; const m = docsMap();
    if (!m[id]) m[id] = { week: w, day: 'week', daily: '', volley: '', nextSunday: '', note: '', updatedAt: '' };
    return m[id];
  }
  function ensureEx(doc, key) { if (!doc.ex[key]) doc.ex[key] = { sets: [], done: false, note: '', extra: '' }; if (!Array.isArray(doc.ex[key].sets)) doc.ex[key].sets = []; return doc.ex[key]; }

  const FIELD_META = {
    kg: { label: 'kg', mode: 'decimal' }, reps: { label: 'rip', mode: 'numeric' }, rpe: { label: 'RPE', mode: 'decimal' },
    sec: { label: 'sec', mode: 'numeric' }, reps_sx: { label: 'rip sx', mode: 'numeric' }, reps_dx: { label: 'rip dx', mode: 'numeric' },
    sec_sx: { label: 'sec sx', mode: 'numeric' }, sec_dx: { label: 'sec dx', mode: 'numeric' }
  };
  function logFields(ex) {
    const lg = ex.log; if (!lg) return [];
    const out = [];
    for (const f of (lg.fields || ['kg', 'reps'])) {
      if (lg.sides && (f === 'reps' || f === 'sec')) out.push(f + '_sx', f + '_dx'); else out.push(f);
    }
    return out.filter((f) => FIELD_META[f] && f !== 'rpe' && f !== 'rir');
  }
  /* serie da compilare e serie con almeno un valore (il solo peso non basta) */
  const setCount = (ex) => Math.max(1, Math.min(10, (ex.log && ex.log.n) || 3));
  const filledSets = (entry) => ((entry && Array.isArray(entry.sets)) ? entry.sets : []).filter((s) => s && ['reps', 'sec', 'reps_sx', 'reps_dx', 'sec_sx', 'sec_dx'].some((k) => s[k] != null)).length;
  /* 'd' = fatto, 'p' = iniziato, '' = da fare */
  function exState(ex, entry) {
    if (!ex.log) return entry && entry.done ? 'd' : '';
    const n = filledSets(entry);
    return n >= setCount(ex) ? 'd' : n ? 'p' : '';
  }
  const dayStates = (day, doc) => (day.exercises || []).map((ex) => exState(ex, doc && doc.ex && doc.ex[ex.key]));
  const segBar = (st) => '<span class="sgm">' + st.map((x) => '<i class="' + x + '"></i>').join('') + '</span>';
  const doneText = (st) => st.filter((x) => x === 'd').length + ' di ' + st.length + ' esercizi';
  /* una serie in breve: "20 × 10", "14 × 10/9", "30 s" */
  function setText(s) {
    if (!s) return '';
    const two = (a, b) => (a == null ? '–' : fmt(a)) + '/' + (b == null ? '–' : fmt(b));
    const kg = s.kg != null ? fmt(s.kg) : '';
    let v = '';
    if (s.reps_sx != null || s.reps_dx != null) v = two(s.reps_sx, s.reps_dx);
    else if (s.sec_sx != null || s.sec_dx != null) v = two(s.sec_sx, s.sec_dx) + ' s';
    else if (s.sec != null) v = fmt(s.sec) + ' s';
    else if (s.reps != null) v = fmt(s.reps);
    return kg && v ? kg + ' × ' + v : kg ? kg + ' kg' : v;
  }
  function exSubline(ex, entry) {
    const st = exState(ex, entry);
    if (st === 'd' && ex.log) return entry.sets.map(setText).filter(Boolean).join(', ');
    if (st === 'p') return filledSets(entry) + ' di ' + setCount(ex) + ' serie fatte';
    return [ex.sets, ex.rpe, ex.rest && ex.rest !== '—' ? 'rec. ' + ex.rest : ''].filter(Boolean).join(', ');
  }
  /* un superset si apre e si chiude come un blocco solo */
  function exGroup(day, key) {
    const e = (day && day.exercises) || []; let i = e.findIndex((x) => x.key === key); if (i < 0) return [];
    let j = i;
    while (i > 0 && e[i].superset) i--;
    while (e[j + 1] && e[j + 1].superset) j++;
    return e.slice(i, j + 1).map((x) => x.key);
  }
  function previousFor(c, w, dayId, key) {
    const pubs = c.weeks.filter((x) => x._stato === 'pubblicata' || !c.coach);
    const i = pubs.findIndex((x) => x.id === w.id);
    // settimana aperta non tra le pubblicate (bozza del coach): si parte dall'ultima pubblicata
    const start = i === -1 ? pubs.length - 1 : i - 1;
    // si torna indietro una settimana alla volta finché l'esercizio non ha dati registrati
    for (let j = start; j >= 0; j--) {
      const prev = pubs[j];
      if (prev.id === w.id) continue;
      const days = [dayId].concat((prev.days || []).map((d) => d.id).filter((d) => d !== dayId));
      for (const d of days) {
        const doc = c.docs[prev.id + '_' + d];
        const e = doc && doc.ex && doc.ex[key];
        if (filledSets(e)) return { week: prev, sets: e.sets };
      }
    }
    return null;
  }

  /* ---------- salvataggio (cliente e coach) ---------- */
  const W = { dirty: new Set(), inflight: new Set(), timers: {}, backoff: 0 };
  function outbox() { const o = store.get(K.outbox, {}) || {}; return o[S.code] || {}; }
  function outboxSet(id, data) {
    if (!S.code) return;   // uscita già avvenuta
    const o = store.get(K.outbox, {}) || {};
    o[S.code] = o[S.code] || {};
    if (data) o[S.code][id] = data; else delete o[S.code][id];
    if (!Object.keys(o[S.code]).length) delete o[S.code];
    if (Object.keys(o).length) store.set(K.outbox, o); else store.del(K.outbox);
  }
  function touch(id) {
    const d = docsMap()[id]; if (!d) return;
    d.updatedAt = new Date().toISOString();
    const key = wkey(id);
    outboxSet(key, d);
    W.dirty.add(key);
    clearTimeout(W.timers[key]);
    W.timers[key] = setTimeout(() => flush(key), 900);
    renderStatus(); refreshIndicators();
    if (S.role === 'coach') refreshSummarySoon();
  }
  async function flush(key) {
    if (!S.role || (S.role === 'cliente' && S.readOnly)) return;
    if (W.inflight.has(key) || !W.dirty.has(key)) return;
    if (!S.online) { renderStatus(); return; }
    const k = splitKey(key);
    // il coach salva dalla copia locale: così i dati partono anche se nel frattempo ha aperto un altro cliente
    const data = S.role === 'coach' ? outbox()[key] : S.docs[key];
    if (!data) { W.dirty.delete(key); renderStatus(); return; }
    W.dirty.delete(key); W.inflight.add(key); renderStatus();
    let delay = 0;
    try {
      const r = S.role === 'coach'
        ? await api('salva', { cliente: k.cliente, doc: k.doc, data: clone(data) })
        : await api('save', { doc: key, data: clone(data) });
      S.netError = false; W.backoff = 0; S.saveError = '';
      if (r.stale && r.data && !W.dirty.has(key)) {
        // sul server c'è una versione più recente (es. il cliente ha compilato dopo): vince quella
        if (S.role === 'coach') { if (S.coachBundle && S.coachClient === k.cliente) { docsMap()[k.doc] = r.data; requestRender(); } }
        else { S.docs[key] = r.data; requestRender(); }
      }
      if (!W.dirty.has(key)) outboxSet(key, null);
      persistCache();
    } catch (e) {
      if (e.code === 'codice') {
        W.inflight.delete(key);
        if (S.role === 'coach') logout('Codice coach non valido.');
        else logout('Il tuo codice non è più attivo. Chiedi un nuovo link a ' + COACH + '.');
        return;
      }
      if (e.code === 'rete' || e.code === 'errore' || e.code === 'setup') {
        W.dirty.add(key); S.netError = true;
        W.backoff = Math.min(W.backoff ? W.backoff * 2 : 10000, 120000); delay = W.backoff;
      } else {
        S.saveError = e.message || 'Dati non accettati.';
      }
    } finally {
      W.inflight.delete(key);
      renderStatus(); renderBanner();
      if (W.dirty.has(key)) { clearTimeout(W.timers[key]); W.timers[key] = setTimeout(() => flush(key), delay || 400); }
    }
  }
  function flushAll() { for (const id of Array.from(W.dirty)) flush(id); }
  /* coach: riprende gli invii rimasti in sospeso (app chiusa o senza rete) */
  function resumeCoachOutbox() {
    Object.keys(outbox()).forEach((key, i) => { if (key.includes('/')) { W.dirty.add(key); setTimeout(() => flush(key), 600 + i * 300); } });
  }
  /* coach: dopo un ricaricamento, rimette sopra i dati locali non ancora inviati */
  function mergeCoachOutbox() {
    if (!S.coachBundle) return;
    const pend = outbox(); const logs = docsMap(); const pre = S.coachClient + '/';
    for (const key of Object.keys(pend)) {
      if (!key.startsWith(pre)) continue;
      const doc = key.slice(pre.length); const r = logs[doc];
      if (!r || String(pend[key].updatedAt || '') > String(r.updatedAt || '')) {
        logs[doc] = clone(pend[key]);
        if (!W.inflight.has(key) && !W.dirty.has(key)) { W.dirty.add(key); setTimeout(() => flush(key), 600); }
      } else if (!W.dirty.has(key) && !W.inflight.has(key)) outboxSet(key, null);
    }
  }
  const coachPending = () => Array.from(W.dirty).concat(Array.from(W.inflight)).some((k) => k.includes('/'));
  let sumTimer = null;
  function refreshSummarySoon() {
    clearTimeout(sumTimer);
    sumTimer = setTimeout(() => {
      if (S.screen !== 'coach-client') return;
      const a = document.activeElement; if (a && a.id === 'coachText') return;
      const c = ctx(); const w = curWeek(c); if (w) { if (S.coachView === 'sum') renderSummary(c, w); else renderDayTabs(c, w); }
    }, 700);
  }
  function mergeOutbox() {
    const pend = outbox(); const server = (S.bundle && S.bundle.logs) || {};
    for (const id of Object.keys(pend)) {
      const local = pend[id]; const r = server[id];
      if (!r || String(local.updatedAt || '') > String(r.updatedAt || '')) {
        S.docs[id] = local; W.dirty.add(id); setTimeout(() => flush(id), 600);
      } else outboxSet(id, null);
    }
  }
  window.addEventListener('online', () => { S.online = true; W.backoff = 0; renderStatus(); flushAll(); });
  window.addEventListener('offline', () => { S.online = false; renderStatus(); });

  /* copia locale del programma e dei dati, per aprire l'app anche senza rete */
  function persistCache() {
    if (!S.bundle || S.role !== 'cliente') return;
    store.set(K.bundle, { code: S.code, data: Object.assign({}, S.bundle, { logs: S.docs }) });
  }

  /* ---------- caricamento ---------- */
  function applyBundle(data) {
    const prevCur = S.bundle && S.bundle.cliente && S.bundle.cliente.settimanaCorrente;
    S.bundle = data;
    const logs = data.logs || {};
    for (const id of Object.keys(logs)) if (!W.dirty.has(id) && !W.inflight.has(id)) S.docs[id] = clone(logs[id]);
    const cur = data.cliente && data.cliente.settimanaCorrente;
    if (prevCur && cur && cur !== prevCur && !S.weekManual) { S.weekId = cur; S.dayId = null; }
  }
  async function refreshClient() {
    try {
      const r = await api('load');
      S.loadError = false;
      applyBundle(r.data);
      mergeOutbox();
      persistCache();
      requestRender();
    } catch (e) {
      if (e.code === 'codice') { logout('Il codice non è valido o è stato disattivato. Chiedi un nuovo link a ' + COACH + '.'); return; }
      S.loadError = true; renderStatus(); renderBanner();
    }
  }
  async function refreshCoachList() {
    try {
      const r = await api('clienti');
      S.clienti = r.clienti; S.lastSync = new Date().toISOString();
      requestRender();
    } catch (e) { coachError(e); }
  }
  async function loadCoachClient(id, silent) {
    try {
      const r = await api('cliente', { cliente: id });
      if (S.coachClient !== id) return;
      S.coachBundle = r.data; S.coachMeta = { codice: r.codice, attivo: r.attivo }; S.lastSync = new Date().toISOString();
      mergeCoachOutbox(); keepPendingNote();
      if (silent) requestRender(); else renderAll(true);
    } catch (e) { coachError(e); }
  }
  function coachError(e) {
    if (e.code === 'codice') { logout('Codice coach non valido.'); return; }
    S.ui.msg = e.code === 'rete' ? 'Connessione non disponibile: riprova.' : (e.message || 'Errore.');
    S.ui.busy = false;
    renderAll(true);
  }

  /* ---------- rendering: struttura ---------- */
  function isEditing() { const a = document.activeElement; return !!(a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')); }
  function requestRender() { if (isEditing()) { S.needsRender = true; return; } renderAll(); }
  document.addEventListener('focusout', () => setTimeout(() => { if (S.needsRender && !isEditing()) renderAll(); }, 250));

  function go(screen) { S.screen = screen; S.weekId = null; S.dayId = null; S.weekManual = false; S.coachView = 'sum'; S.openFor = null; renderAll(true); window.scrollTo(0, 0); }

  const HEAD = '<header class="hd"><div class="pg"><div class="top" id="hdr"></div><nav class="wk" id="weekTabs" aria-label="Settimane"></nav><nav class="days" id="dayTabs" aria-label="Sedute"></nav></div></header><div class="pg" id="banner"></div>';
  const BAR = '<div class="pg footer" id="footer"></div><div class="bar" id="bar" hidden></div>';
  const SHELLS = {
    login: '<div class="lo" id="login"></div>',
    setup: '<div class="lo" id="login"></div>',
    client: HEAD + '<main class="pg" id="dayView"></main>' + BAR,
    'coach-home': '<header class="hd home"><div class="pg"><div class="top" id="hdr"></div></div></header><div class="home-pg"><div class="pg" id="banner"></div><div class="pg"><div class="tools" id="tools"></div><div class="client-list" id="clientList"></div></div><div class="pg footer" id="footer"></div></div>',
    'coach-client': HEAD + '<div class="pg" id="coachSum"><div id="draftBar"></div><div id="tools"></div><div id="summary"></div><div id="access"></div></div><main class="pg" id="dayView"></main><div class="bar" id="bar" hidden></div>'
  };
  function ensureShell() {
    if (S.shell === S.screen) return;
    $('app').innerHTML = SHELLS[S.screen] || '';
    S.shell = S.screen;
  }
  function setHTML(id, html) { const el = $(id); if (el) el.innerHTML = html; }

  function renderAll(force) {
    if (!force && isEditing()) { S.needsRender = true; return; }
    S.needsRender = false;
    ensureShell();
    if (S.screen === 'setup') return renderSetup();
    if (S.screen === 'login') return renderLogin();
    if (S.screen === 'boot') return;
    renderHeader(); renderBanner();
    if (S.screen === 'coach-home') return renderCoachHome();
    const c = ctx(); const coach = S.screen === 'coach-client';
    if (!c.b) { ['dayTabs', 'dayView', 'weekTabs', 'summary', 'access', 'draftBar'].forEach((id) => setHTML(id, '')); $('bar').hidden = true; renderFooter(); if (coach) renderClientTools(); return; }
    pickWeek(c);
    const w = curWeek(c);
    if (w) pickDay(c, w);
    renderWeekTabs(c);
    const sum = coach && (S.coachView === 'sum' || !w);
    if (coach) $('coachSum').hidden = !sum;
    $('dayView').hidden = sum; $('dayTabs').hidden = sum;
    if (sum) { renderDraftBar(c, w); renderClientTools(); renderSummary(c, w); $('bar').hidden = true; }
    else { renderDayTabs(c, w); renderDay(c, w); renderBar(c, w); }
    renderFooter();
  }

  const LOGO = '<div class="db"><svg viewBox="0 0 120 44" aria-hidden="true"><path d="M30 22h60M22 6v32M98 6v32M8 13v18M112 13v18"/></svg></div>';
  function renderSetup() {
    setHTML('login', LOGO + '<h1>' + esc(APP_NAME) + '</h1><p><strong>App non ancora collegata.</strong> Inserisci l\'indirizzo dello script Google nel file config.js, come indicato nella guida.</p>');
  }

  function renderLogin() {
    setHTML('login', LOGO + '<form id="loginForm" autocomplete="off">' +
      '<h1>' + esc(APP_NAME) + '</h1>' +
      '<p>Incolla il link o il codice che ti ha mandato ' + esc(COACH) + '.</p>' +
      '<label class="lb" for="codeInput">Link o codice</label><input type="text" id="codeInput" autocapitalize="off" spellcheck="false" placeholder="https://… oppure il codice">' +
      (S.loginError ? '<p class="err" role="alert">' + esc(S.loginError) + '</p>' : '') +
      '<button type="submit" class="btn wide" id="loginBtn">Entra</button>' +
      '</form>');
  }

  function renderHeader() {
    const status = '<span class="status" id="status" role="status"></span>';
    const back = (label) => '<button type="button" class="ic" data-act="c-back" aria-label="' + label + '">' + ic('back') + '</button>';
    const who = (a, ...lines) => '<div class="who"><strong>' + esc(a) + '</strong>' + lines.filter(Boolean).map((b) => '<small>' + esc(b) + '</small>').join('') + '</div>';
    if (S.screen === 'client') {
      const b = S.bundle || {}; const cfg = b.config || {};
      setHTML('hdr', who(programTitle(b) || APP_NAME, [b.cliente && b.cliente.nome, cfg.subtitle].filter(Boolean).join(', ')) + status);
    } else if (S.screen === 'coach-home') {
      setHTML('hdr', '<div class="who"><small>Area coach</small><h1>I tuoi clienti</h1>' + (S.lastSync ? '<p>Aggiornato ' + esc(stamp(S.lastSync)) + '</p>' : '') + '</div>' + status);
    } else if (S.screen === 'coach-client') {
      const b = S.coachBundle; const title = programTitle(b);
      if (S.coachView === 'day') setHTML('hdr', back('Torna al riepilogo') + who(b ? b.cliente.nome : 'Caricamento…', title) + status);
      else setHTML('hdr', back('Tutti i clienti') + who(b ? b.cliente.nome : 'Caricamento…', title) + status +
        '<button type="button" class="ic" data-act="c-refresh" aria-label="Aggiorna">' + ic('ref') + '</button>');
    }
    renderStatus();
  }

  function renderStatus() {
    const el = $('status'); if (!el) return;
    let cls = '', txt = '';
    if (S.role === 'coach') {
      const pending = coachPending();
      if (!S.online) { cls = 'busy'; txt = pending ? 'Offline · dati sul telefono' : 'Offline'; }
      else if (pending && S.netError) { cls = 'busy'; txt = 'Non inviato · riprovo'; }
      else if (pending) { cls = 'busy'; txt = 'Salvataggio…'; }
      else if (S.ui.busy || S.ui.refreshing) { cls = 'busy'; txt = 'Aggiorno…'; } else { cls = 'ok'; txt = S.screen === 'coach-client' && S.coachBundle ? 'Salvato' : 'Collegato'; }
    } else {
      const pending = W.dirty.size + W.inflight.size;
      if (S.readOnly) { cls = 'bad'; txt = 'Sola lettura'; }
      else if (!S.online) { cls = 'busy'; txt = pending ? 'Offline · dati sul telefono' : 'Offline'; }
      else if (pending && S.netError) { cls = 'busy'; txt = 'Non inviato · riprovo'; }
      else if (pending) { cls = 'busy'; txt = 'Salvataggio…'; }
      else if (!S.bundle) { txt = 'Caricamento…'; }
      else { cls = 'ok'; txt = 'Salvato'; }
    }
    el.className = 'status ' + cls; el.textContent = txt;
  }

  function renderBanner() {
    const el = $('banner'); if (!el) return;
    let html = '';
    if (S.role === 'cliente') {
      if (S.saveError) html = '<div class="banner bad"><strong>Alcuni dati non sono stati accettati.</strong> Restano su questo telefono. Avvisa ' + esc(COACH) + ' (' + esc(S.saveError) + ').</div>';
      else if (!S.bundle && S.loadError) html = '<div class="banner warn"><strong>Serve la connessione per scaricare il programma.</strong> Riapri l\'app quando hai campo.</div>';
      else if (!S.bundle) html = '<div class="banner">Caricamento del programma…</div>';
      else if (!weeksOf(S.bundle).length) html = '<div class="banner"><strong>Il programma non è ancora pronto.</strong> Appena ' + esc(COACH) + ' pubblica la settimana, la trovi qui.</div>';
      else if (S.loadError) html = '<div class="banner warn">Stai vedendo l\'ultima versione scaricata. I dati che inserisci vengono inviati quando torna la connessione.</div>';
    } else if (S.saveError) {
      html = '<div class="banner bad"><strong>Alcuni dati non sono stati salvati.</strong> Restano su questo dispositivo (' + esc(S.saveError) + ').</div>';
    } else if (S.ui.msg) {
      html = '<div class="banner bad">' + esc(S.ui.msg) + '</div>';
    }
    el.innerHTML = html;
  }

  function renderFooter() {
    const confirm = S.ui.confirm === 'logout';
    const n = confirm ? unsentCount() : 0;
    setHTML('footer', n
      ? '<div class="confirm" role="alert"><span><strong>Attenzione: ' + (n === 1 ? 'una scheda non è ancora stata inviata' : n + ' schede non sono ancora state inviate') + '.</strong> Se esci adesso perdi quei dati. Annulla, collegati a internet e aspetta la scritta "Salvato".</span><div class="row"><button type="button" class="btn" data-act="cancel">Annulla</button><button type="button" class="btn danger" data-act="logout-yes" data-lose="1">Esci e perdi i dati</button></div></div>'
      : confirm
      ? '<div class="confirm"><span>Uscire da questo telefono? Per rientrare servirà di nuovo il link o il codice.</span><div class="row"><button type="button" class="btn danger" data-act="logout-yes">Esci</button><button type="button" class="btn" data-act="cancel">Annulla</button></div></div>'
      : '<button type="button" class="btn link" data-act="logout">Esci</button>');
  }

  /* ---------- rendering: scheda ---------- */
  function renderWeekTabs(c) {
    const el = $('weekTabs'); if (!el) return;
    const i = c.weeks.findIndex((w) => w.id === S.weekId); const w = c.weeks[i];
    if (!w) { el.innerHTML = ''; return; }
    const draft = (x) => (x._stato !== 'pubblicata' ? ' · bozza' : '');
    const many = c.weeks.length > 1;
    const nav = (x, icon, label) => '<button type="button" class="ic" aria-label="' + label + '"' + (x ? ' data-week="' + esc(x.id) + '"' : ' disabled') + '>' + ic(icon) + '</button>';
    el.innerHTML = (many ? nav(c.weeks[i - 1], 'back', 'Settimana precedente') : '') +
      '<label class="lab"><span class="t"><b>' + esc(w.label || w.id) + '</b> ' + esc(shortMonths(w.dates) + draft(w)) + '</span>' +
      (many ? ic('chev') + '<select id="weekSel" aria-label="Scegli la settimana">' + c.weeks.map((x) => '<option value="' + esc(x.id) + '"' + (x.id === w.id ? ' selected' : '') + '>' + esc((x.label || x.id) + (x.dates ? ', ' + shortMonths(x.dates) : '') + draft(x)) + '</option>').join('') + '</select>' : '') +
      '</label>' + (many ? nav(c.weeks[i + 1], 'chev', 'Settimana successiva') : '');
  }
  function renderNotes(c, w) {
    const cfg = (c.b && c.b.config) || {};
    const box = (key, icon, title, body) => '<details data-note="' + key + '"' + (S.openNotes[key] ? ' open' : '') + '><summary>' + icon + esc(title) + chev + '</summary><div class="bd">' + body + '</div></details>';
    const facts = [w.rpe ? 'Intensità ' + w.rpe : '', w.rest ? 'recupero ' + w.rest : ''].filter(Boolean).join(', ');
    const phase = [w.phase, w.focus].filter(Boolean).join(': ');
    const week = (phase || facts ? '<p>' + (phase ? '<strong>' + esc(phase) + '.</strong> ' : '') + (facts ? esc(facts) + '.' : '') + '</p>' : '') + richBlock(w.note);
    let html = '';
    if (week) html += box('week', ic('list'), 'Indicazioni della settimana', week);
    if (cfg.howTo && cfg.howTo.length) html += box('how', ic('info'), 'Come funziona il programma', richBlock(cfg.howTo));
    if (cfg.safety && cfg.safety.length) html += box('safety', '<span class="w">' + ic('warn') + '</span>', 'Regole di sicurezza', richBlock(cfg.safety));
    return html ? '<div class="inf">' + html + '</div>' : '';
  }
  const shortDay = (d) => { const t = String(d.label || d.id || ''); return t.length > 4 ? t.slice(0, 3) : t; };
  const dayNum = (d) => { const x = parseISO(d.date); return x ? String(x.getDate()) : ''; };
  const ciDone = (ci) => !!(ci && (ci.daily || ci.nextSunday || ci.volley || ci.note));
  function renderDayTabs(c, w) {
    const el = $('dayTabs'); if (!el) return;
    if (!w) { el.innerHTML = ''; return; }
    const days = w.days || [];
    const tabs = days.map((d) => {
      const doc = c.docs[w.id + '_' + d.id]; const done = doc && doc.done;
      return '<button type="button" data-day="' + esc(d.id) + '" aria-pressed="' + (d.id === S.dayId) + '" aria-label="' + esc([d.label, shortDate(d.date), d.title].filter(Boolean).join(', ') + (done ? ', completata' : '')) + '">' +
        esc(shortDay(d)) + '<b>' + esc(dayNum(d)) + (done ? ic('check') : '') + '</b></button>';
    });
    const ok = ciDone(c.docs[w.id + '_week']);
    tabs.push('<button type="button" data-day="week" aria-pressed="' + (S.dayId === 'week') + '" aria-label="Check-in di fine settimana' + (ok ? ', compilato' : '') + '">Fine sett.<b class="t">Check-in' + (ok ? ic('check') : '') + '</b></button>');
    el.className = 'days' + (tabs.length > 5 ? ' many' : '');
    el.style.setProperty('--n', tabs.length);
    el.innerHTML = tabs.join('');
    const on = el.querySelector('[aria-pressed="true"]');
    if (tabs.length > 5 && on) el.scrollLeft = on.offsetLeft - el.offsetLeft - 80;
  }
  const dis = (c) => (c.readOnly ? ' disabled' : '');

  const exMark = (st, idx) => '<span class="n ' + st + '">' + (st === 'd' ? ic('check') : idx + 1) + '</span>';
  function renderExercise(c, w, day, ex, idx, doc, open) {
    const entry = doc && doc.ex ? doc.ex[ex.key] : null;
    const st = exState(ex, entry);
    const base = day.id + '-' + ex.key;
    const param = (label, v) => '<div><small>' + label + '</small><b>' + esc(v || '—') + '</b></div>';
    let body = '<div class="pr">' + param('Serie × rip', ex.sets) + param('Intensità', ex.rpe) + param('Recupero', ex.rest) + '</div>' +
      (ex.note ? '<p class="nt">' + rich(ex.note) + '</p>' : '');
    if (ex.log) {
      const fields = logFields(ex); const prev = previousFor(c, w, day.id, ex.key);
      body += '<div class="g" style="--cols:' + fields.length + '"><span></span><span class="h l">' + (prev ? 'Sett. ' + esc(prev.week.n || weekNum(prev.week.id)) : '') + '</span>' + fields.map((f) => '<span class="h">' + FIELD_META[f].label + '</span>').join('');
      for (let i = 0; i < setCount(ex); i++) {
        const s = entry && entry.sets && entry.sets[i] ? entry.sets[i] : {};
        body += '<span class="k">' + (i + 1) + '</span><span>' + esc(prev ? setText(prev.sets[i]) : '') + '</span>' +
          fields.map((f) => '<input type="text" inputmode="' + FIELD_META[f].mode + '" autocomplete="off" placeholder=" " aria-label="Serie ' + (i + 1) + ' ' + FIELD_META[f].label + '" id="in-' + esc(base) + '-' + i + '-' + f + '" data-k="set" data-ex="' + esc(ex.key) + '" data-i="' + i + '" data-f="' + f + '" value="' + esc(fmt(s[f])) + '"' + dis(c) + '>').join('');
      }
      body += '</div>';
      if (ex.log.extra) {
        body += '<div class="field"><label class="lb" for="ex-' + esc(base) + '-extra">' + esc(ex.log.extra) + '</label><input type="text" autocomplete="off" id="ex-' + esc(base) + '-extra" data-k="exf" data-ex="' + esc(ex.key) + '" data-f="extra" value="' + esc((entry && entry.extra) || '') + '"' + dis(c) + '></div>';
      }
    } else {
      body += '<button type="button" class="btn wide" data-act="exdone" data-ex="' + esc(ex.key) + '" aria-pressed="' + (st === 'd') + '"' + dis(c) + '>' + doneLabel(st === 'd') + '</button>';
    }
    const noteVal = entry && entry.note ? entry.note : '';
    const noteOpen = !!noteVal || !!S.openNotes['ex-' + base];
    if (!noteOpen && !c.readOnly) body += '<button type="button" class="btn link" data-act="note" data-target="' + esc(base) + '">Aggiungi una nota</button>';
    body += '<div class="field"' + (noteOpen ? '' : ' hidden') + ' data-notefield="' + esc(base) + '"><label class="lb" for="ex-' + esc(base) + '-note">Note (sensazioni, fastidi, profondità)</label><textarea rows="2" id="ex-' + esc(base) + '-note" data-k="exf" data-ex="' + esc(ex.key) + '" data-f="note"' + dis(c) + '>' + esc(noteVal) + '</textarea></div>';
    return '<details class="ex" data-card="' + esc(ex.key) + '"' + (open ? ' open' : '') + '><summary>' + exMark(st, idx) +
      '<div><b>' + esc(ex.name) + '</b><small>' + esc(exSubline(ex, entry)) + '</small>' + (ex.tag === 'warn' ? '<span class="att">' + ic('warn') + 'Attenzione</span>' : '') + '</div>' + chev + '</summary>' +
      '<div class="in">' + body + '</div></details>';
  }
  const doneLabel = (on) => (on ? ic('check') + 'Fatto' : 'Segna come fatto');
  const sessionLabel = (on) => (on ? ic('check') + 'Seduta completata' : 'Segna la seduta come completata');
  function segButtons(c, act, current, options) {
    return '<div class="seg" role="group">' + options.map((o) => '<button type="button" data-act="' + act + '" data-v="' + o[0] + '" aria-pressed="' + (current === o[0]) + '"' + dis(c) + '>' + esc(o[1]) + '</button>').join('') + '</div>';
  }
  const painLevel = (v) => (v <= 3 ? 'a' : v <= 6 ? 'o' : 'z');
  function dateLabel(day, date) {
    const d = date || day.date;
    return esc(longDate(d) || 'Scegli la data') + (date && day.date && date !== day.date ? '<small>prevista ' + esc(longDate(day.date)) + '</small>' : '');
  }
  function renderSession(c, w, day) {
    const doc = c.docs[w.id + '_' + day.id] || {};
    const exs = day.exercises || [];
    // all'apertura della seduta si parte dal primo esercizio non finito; poi decide chi usa l'app
    const forId = (c.coach ? S.coachClient + '/' : '') + w.id + '_' + day.id;
    if (S.openFor !== forId) {
      const first = exs.find((ex) => exState(ex, doc.ex && doc.ex[ex.key]) !== 'd');
      S.openFor = forId; S.openEx = first ? first.key : '';
    }
    const open = exGroup(day, S.openEx);
    let html = '<div class="ttl"><h2>' + esc(day.title || day.label || '') + '</h2><label class="dt">' + ic('cal') + '<span id="dateLabel">' + dateLabel(day, doc.date) + '</span>' +
      '<input type="date" aria-label="Data in cui la fai" id="date-' + esc(day.id) + '" data-k="s" data-f="date" value="' + esc(doc.date || day.date || '') + '"' + dis(c) + '></label></div>' +
      (w._note ? '<div class="mb"><i aria-hidden="true">' + esc(COACH.slice(0, 2)) + '</i><p>' + esc(w._note) + '</p></div>' : '') + renderNotes(c, w);
    exs.forEach((ex, i) => {
      const next = exs[i + 1]; const starts = next && next.superset && !ex.superset;
      if (starts) html += '<div class="ss"><p>Superset: alterna ' + (exGroup(day, ex.key).length === 2 ? 'i due' : 'gli') + ' esercizi</p>';
      html += renderExercise(c, w, day, ex, i, doc, open.includes(ex.key));
      if (ex.superset && i > 0 && !(next && next.superset)) html += '</div>';
    });
    const pv = doc.painMax == null ? null : doc.painMax;
    let scale = '<div class="scale" role="group" aria-label="Dolore massimo da 0 a 10">';
    for (let v = 0; v <= 10; v++) scale += '<button type="button" class="' + painLevel(v) + '" data-act="pain" data-v="' + v + '" aria-pressed="' + (pv === v) + '"' + dis(c) + '>' + v + '</button>';
    scale += '</div><div class="lg"><span>Va bene, se la mattina dopo è come prima</span><span>Nella seduta successiva riduci profondità e carico di quell\'esercizio</span></div>';
    return html + '<section class="end" id="end" aria-label="Fine seduta"><h3>Fine seduta</h3>' +
      '<div><span class="lb">Dolore massimo durante la seduta</span>' + scale + '</div>' +
      '<div><label class="lb" for="pw-' + esc(day.id) + '">Dove, e in quale esercizio</label><input type="text" autocomplete="off" placeholder="Es. gluteo destro nel goblet squat" id="pw-' + esc(day.id) + '" data-k="s" data-f="painWhere" value="' + esc(doc.painWhere || '') + '"' + dis(c) + '></div>' +
      '<div><span class="lb">La mattina dopo (compila il giorno seguente)</span>' +
      segButtons(c, 'morning', doc.morning || '', [['none', 'Nessun fastidio'], ['same', 'Come prima'], ['worse', 'Peggio']]) + '</div>' +
      '<div><label class="lb" for="sn-' + esc(day.id) + '">Note sulla seduta</label><textarea rows="2" placeholder="Stanchezza, tempi, cosa è andato bene o male" id="sn-' + esc(day.id) + '" data-k="s" data-f="note"' + dis(c) + '>' + esc(doc.note || '') + '</textarea></div>' +
      '<button type="button" class="btn primary wide" id="doneBtn" data-act="done" aria-pressed="' + !!doc.done + '"' + dis(c) + '>' + sessionLabel(doc.done) + '</button></section>';
  }
  function renderCheckin(c, w) {
    const ci = c.docs[w.id + '_week'] || {};
    const cfg = (c.b && c.b.config) || {};
    const showNextSunday = cfg.nextSunday !== false;
    return '<div class="ttl"><h2>Com\'è andata la settimana</h2></div><section class="end" aria-label="Check-in di fine settimana">' +
      '<p>Serve a ' + esc(COACH) + ' per preparare la settimana successiva.</p>' +
      '<div><span class="lb">Dolore nelle attività quotidiane</span><span class="sub">Camminare, scale, a riposo, di notte</span>' + segButtons(c, 'ci-daily', ci.daily || '', [['no', 'No'], ['si', 'Sì']]) + '</div>' +
      '<div><label class="lb" for="ci-volley">Sport e attività della settimana</label><input type="text" autocomplete="off" placeholder="Es. 3 allenamenti e una partita" id="ci-volley" data-k="ci" data-f="volley" value="' + esc(ci.volley || '') + '"' + dis(c) + '></div>' +
      (showNextSunday ? '<div><span class="lb">Partita la domenica della prossima settimana</span>' + segButtons(c, 'ci-nextSunday', ci.nextSunday || '', [['no', 'No'], ['si', 'Sì'], ['forse', 'Non so']]) + '</div>' : '') +
      '<div><label class="lb" for="ci-note">Note per ' + esc(COACH) + '</label><textarea rows="4" placeholder="Come ti sei sentito, cosa vuoi chiedere" id="ci-note" data-k="ci" data-f="note"' + dis(c) + '>' + esc(ci.note || '') + '</textarea></div></section>';
  }
  function renderDay(c, w) {
    if (!w) { setHTML('dayView', ''); return; }
    const who = c.coach && !c.readOnly ? '<div class="banner warn slim">Stai compilando per <strong>' + esc(c.b.cliente.nome) + '</strong>: i dati li vede anche il cliente.' +
      (w._stato !== 'pubblicata' ? ' Questa settimana è ancora in bozza.' : '') + '</div>' : '';
    if (S.dayId === 'week') { setHTML('dayView', who + renderCheckin(c, w)); return; }
    const day = (w.days || []).find((d) => d.id === S.dayId);
    setHTML('dayView', day ? who + renderSession(c, w, day) : '');
  }
  function renderBar(c, w) {
    const el = $('bar'); if (!el) return;
    const day = w && (w.days || []).find((d) => d.id === S.dayId);
    el.hidden = !day; if (!day) return;
    const doc = c.docs[w.id + '_' + day.id]; const st = dayStates(day, doc);
    el.innerHTML = '<div class="pg"><div class="prog">' + doneText(st) + segBar(st) + '</div><button type="button" class="btn" data-act="to-end">' + (doc && doc.done ? 'Completata' : 'Fine seduta') + '</button></div>';
  }
  /* aggiorna segni e barra senza ridisegnare i campi in cui si sta scrivendo */
  function refreshIndicators() {
    if (!canEdit() || (S.role === 'coach' && S.coachView !== 'day')) return;
    const c = ctx(); const w = curWeek(c); if (!w) return;
    const day = (w.days || []).find((d) => d.id === S.dayId); if (!day) return;
    const doc = c.docs[w.id + '_' + day.id];
    (day.exercises || []).forEach((ex, i) => {
      const card = document.querySelector('[data-card="' + CSS.escape(ex.key) + '"]'); if (!card) return;
      const entry = doc && doc.ex && doc.ex[ex.key];
      card.querySelector('.n').outerHTML = exMark(exState(ex, entry), i);
      card.querySelector('summary small').textContent = exSubline(ex, entry);
    });
    renderBar(c, w);
  }
  /* apre un esercizio (o il suo superset) e chiude gli altri, tenendo fermo sullo schermo quello toccato */
  function openExercise(key, anchor) {
    const c = ctx(); const w = curWeek(c); const day = w && (w.days || []).find((d) => d.id === S.dayId); if (!day) return;
    S.openEx = key;
    const keys = exGroup(day, key); const y = anchor.getBoundingClientRect().top;
    document.querySelectorAll('#dayView .ex').forEach((d) => {
      const v = keys.includes(d.dataset.card);
      if (!v && d.open && d.contains(document.activeElement)) document.activeElement.blur();
      d.open = v;
    });
    window.scrollBy(0, anchor.getBoundingClientRect().top - y);
  }

  /* ---------- rendering: coach ---------- */
  function morningLabel(v) { return ({ none: 'nessun fastidio', same: 'come prima', worse: 'peggio' })[v] || ''; }

  function importPanel(withClose) {
    const u = S.ui;
    if (!u.importOpen) return '';
    let html = '<section class="panel" aria-label="Incolla da Claude"><h2>Incolla da Claude</h2>' +
      '<p class="hint">Incolla il blocco che ti ha preparato Claude (nuovo cliente, settimana o regole). Prima di salvare vedi cosa contiene.</p>' +
      '<textarea id="importText" data-k="import" rows="6" placeholder="Incolla qui…">' + esc(u.importText) + '</textarea>';
    if (u.importError) html += '<p class="hint err">' + esc(u.importError) + '</p>';
    if (u.parsed) {
      html += '<div class="confirm"><span>' + esc(describeImport(u.parsed)) + '</span><div class="row"><button type="button" class="btn primary" data-act="c-import-do"' + (u.busy ? ' disabled' : '') + '>Salva</button><button type="button" class="btn" data-act="c-import-reset">Annulla</button></div></div>';
    } else {
      html += '<div class="row"><button type="button" class="btn primary" data-act="c-import-check">Controlla</button>' + (withClose ? '<button type="button" class="btn" data-act="c-import-close">Chiudi</button>' : '') + '</div>';
    }
    return html + '</section>';
  }
  function describeImport(p) {
    const wk = p.settimana;
    const wdesc = wk ? (wk.label || wk.id) + (wk.dates ? ' (' + wk.dates + ')' : '') + ', ' + (wk.days || []).length + ' sedute' : '';
    if (p.tipo === 'cliente') return 'Nuovo cliente: ' + (p.nome || p.id) + (wk ? '. Prima settimana: ' + wdesc + ', salvata come bozza.' : '.') + ' Verrà creato un link personale.';
    if (p.tipo === 'settimana') {
      const known = S.coachBundle && S.coachBundle.cliente.id === p.cliente ? weeksOf(S.coachBundle).find((w) => w.id === (wk && wk.id)) : null;
      const who = (S.clienti || []).find((x) => x.id === p.cliente);
      const name = who ? who.nome : p.cliente;
      if (known && known._stato === 'pubblicata') return 'Attenzione: ' + wdesc + ' per ' + name + ' è già pubblicata. Salvando la sostituisci e il cliente vede subito la nuova versione.';
      return wdesc + ' per ' + name + ', salvata come bozza: il cliente non la vede finché non la pubblichi.';
    }
    if (p.tipo === 'titolo') return 'Nuovo titolo del programma di ' + p.nome + ': "' + p.titolo + '". Istruzioni, regole e dati restano come sono.';
    if (p.tipo === 'config') return 'Nuove istruzioni e regole generali per ' + p.cliente + '.';
    return 'Contenuto sconosciuto.';
  }
  function parseImport(text) {
    const t = String(text || '');
    const a = t.indexOf('{'); const b = t.lastIndexOf('}');
    if (a < 0 || b <= a) throw new Error('Non trovo il blocco da importare: incolla tutto il testo che ti ha dato Claude.');
    let p;
    try { p = JSON.parse(t.slice(a, b + 1)); } catch (e) { throw new Error('Il blocco è incompleto o modificato: copialo di nuovo per intero.'); }
    if (!p || !['cliente', 'settimana', 'config', 'titolo'].includes(p.tipo)) throw new Error('Questo blocco non è da importare (forse è un\'esportazione per Claude).');
    if ((p.tipo === 'settimana' || p.tipo === 'config') && !p.cliente) throw new Error('Nel blocco manca il cliente.');
    if (p.tipo === 'titolo') {
      const cl = (S.clienti || []).find((x) => x.id === p.cliente || x.nome === p.cliente);
      if (!cl) throw new Error('Non trovo il cliente "' + String(p.cliente || '') + '".');
      if (!String(p.titolo || '').trim()) throw new Error('Nel blocco manca il titolo.');
      p = { tipo: 'titolo', cliente: cl.id, nome: cl.nome, titolo: String(p.titolo).trim().slice(0, 80) };
    }
    return p;
  }

  function renderCoachHome() {
    const u = S.ui;
    setHTML('tools', importPanel(true) || '<div class="row"><button type="button" class="btn" data-act="c-import-open">Incolla da Claude</button><button type="button" class="btn" data-act="c-refresh">Aggiorna</button></div>');
    if (!S.clienti) { setHTML('clientList', '<div class="banner">Caricamento clienti…</div>'); renderFooter(); return; }
    if (!S.clienti.length) { setHTML('clientList', '<div class="banner"><strong>Nessun cliente.</strong> Chiedi a Claude di prepararti il blocco "nuovo cliente" e incollalo con "Incolla da Claude".</div>'); renderFooter(); return; }
    setHTML('clientList', S.clienti.map((cl) => '<button type="button" class="client-item" data-act="c-open" data-id="' + esc(cl.id) + '"><div><div class="name">' + esc(cl.nome) + '</div>' +
      '<div class="meta">' + (cl.settimanaCorrente ? 'In corso: ' + esc(cl.settimanaCorrente.replace('w', 'settimana ')) : 'Nessuna settimana pubblicata') + (cl.ultimaAttivita ? ' · ultimo dato ' + esc(stamp(cl.ultimaAttivita)) : '') + '</div></div>' +
      '<div class="row">' + (cl.bozze && cl.bozze.length ? '<span class="chip warn">' + cl.bozze.length + ' bozza da pubblicare</span>' : '') + (cl.attivo ? '' : '<span class="chip bad">accesso disattivato</span>') + '</div></button>').join(''));
    renderFooter();
    void u;
  }

  /* messaggio di conferma accanto al comando usato: in alto oppure in "Link e accesso" */
  const copiedMsg = (place) => (S.ui.copied && (S.ui.copiedAt || 'top') === place ? S.ui.copied : '');
  function renderClientTools() {
    const u = S.ui; const m = S.coachMeta; const off = S.coachBundle ? '' : ' disabled';
    setHTML('tools', (copiedMsg('top') ? '<div class="banner good slim" role="status">' + esc(copiedMsg('top')) + '</div>' : '') +
      '<section class="sec" aria-label="Scambio con Claude">' + importPanel(true) +
      '<div class="pair"><button type="button" class="btn" data-act="c-export"' + off + '>' + ic('copy') + 'Copia dati per Claude</button>' +
      (u.importOpen ? '' : '<button type="button" class="btn" data-act="c-import-open">' + ic('paste') + 'Incolla da Claude</button>') + '</div></section>');
    if (!m) { setHTML('access', ''); return; }
    let ask = '';
    if (u.confirm === 'deactivate') ask = '<div class="confirm"><span>' + (m.attivo ? 'Disattivare l\'accesso? Il cliente non potrà più aprire la scheda finché non lo riattivi.' : 'Riattivare l\'accesso con il link attuale?') + '</span><div class="row"><button type="button" class="btn danger" data-act="c-active-yes">' + (m.attivo ? 'Disattiva' : 'Riattiva') + '</button><button type="button" class="btn" data-act="cancel">Annulla</button></div></div>';
    else if (u.confirm === 'newcode') ask = '<div class="confirm"><span>Generare un nuovo link? Quello vecchio smette subito di funzionare e dovrai mandare quello nuovo al cliente.</span><div class="row"><button type="button" class="btn danger" data-act="c-newcode-yes">Genera nuovo link</button><button type="button" class="btn" data-act="cancel">Annulla</button></div></div>';
    setHTML('access', '<section class="sec"><h3>Link e accesso</h3><p class="hint' + (m.attivo ? '' : ' err') + '">Accesso ' + (m.attivo ? 'attivo' : 'disattivato') + '</p>' +
      (copiedMsg('link') ? '<p class="hint" role="status" style="color:var(--ok)">' + esc(copiedMsg('link')) + '</p>' : '') +
      '<div class="lk"><button type="button" class="btn link" data-act="c-copylink">Copia link del cliente</button>' +
      '<button type="button" class="btn link" data-act="c-newcode">Genera nuovo link</button>' +
      '<button type="button" class="btn link' + (m.attivo ? ' red' : '') + '" data-act="c-active">' + (m.attivo ? 'Disattiva accesso' : 'Riattiva accesso') + '</button></div>' + ask + '</section>');
  }

  function renderDraftBar(c, w) {
    if (!w || w._stato === 'pubblicata') { setHTML('draftBar', ''); return; }
    const u = S.ui;
    setHTML('draftBar', '<div class="banner warn"><strong>Bozza: il cliente non la vede.</strong> Apri una seduta per controllarla: è esattamente quello che vedrà.' +
      (u.confirm === 'publish'
        ? '<div class="row"><span>Pubblicare ' + esc(w.label || w.id) + '? Il cliente la trova subito aprendo l\'app.</span><button type="button" class="btn primary" data-act="c-publish-yes"' + (u.busy ? ' disabled' : '') + '>Pubblica</button><button type="button" class="btn" data-act="cancel">Annulla</button></div>'
        : '<div class="row"><button type="button" class="btn primary wide" data-act="c-publish">Pubblica questa settimana</button></div>') +
      '</div>');
  }

  function renderSummary(c, w) {
    if (!w) { setHTML('summary', ''); return; }
    const rows = (w.days || []).map((d) => {
      const doc = c.docs[w.id + '_' + d.id] || {}; const st = dayStates(d, doc);
      const more = [
        doc.done && doc.date && doc.date !== d.date ? 'Fatta ' + esc(longDate(doc.date)) : '',
        doc.painWhere ? esc(doc.painWhere) : '',
        doc.morning ? '<span class="' + (doc.morning === 'worse' ? 'z' : '') + '">Mattina dopo: ' + esc(morningLabel(doc.morning)) + '</span>' : ''
      ].filter(Boolean).join('. ');
      return '<button type="button" class="rw" data-openday="' + esc(d.id) + '"><span><b>' + esc(shortDay(d) + ' ' + dayNum(d)) + '</b><small>' + (doc.done ? 'fatta' : st.some(Boolean) ? 'in corso' : 'da fare') + '</small></span>' +
        '<span><small>' + doneText(st) + '</small>' + segBar(st) + '</span>' +
        '<span class="pn">' + (doc.painMax != null ? 'dolore<b class="' + painLevel(doc.painMax) + '">' + esc(doc.painMax) + '/10</b>' : '') + '</span>' + ic('chev') + '</button>' + (more ? '<p>' + more + '</p>' : '');
    }).join('');
    const ci = c.docs[w.id + '_week'] || {};
    const bits = [];
    if (ci.daily) bits.push('<span class="' + (ci.daily === 'si' ? 'z' : '') + '">Dolore quotidiano: ' + (ci.daily === 'si' ? 'sì' : 'no') + '</span>');
    if (ci.nextSunday) bits.push('Partita domenica prossima: ' + esc({ si: 'sì', no: 'no', forse: 'non so' }[ci.nextSunday] || ''));
    if (ci.volley) bits.push(esc(ci.volley));
    if (ci.note) bits.push(esc(ci.note));
    const first = esc(c.b.cliente.nome.split(' ')[0]);
    setHTML('summary', '<section class="sec" aria-label="Riepilogo"><h3>Riepilogo</h3>' + rows +
      '<button type="button" class="rw ci" data-openday="week"><b>Check-in</b><small>' + (ciDone(ci) ? 'compilato' : 'non compilato') + '</small>' + ic('chev') + '</button>' + (bits.length ? '<p>' + bits.join('. ') + '</p>' : '') + '</section>' +
      '<section class="sec"><label class="lb" for="coachText">Nota per ' + first + '</label>' +
      '<textarea id="coachText" data-k="coach" rows="3" placeholder="La vede in cima alla settimana">' + esc(w._note || '') + '</textarea>' +
      '<p class="hint" id="noteState" role="status"></p></section>');
  }

  /* ---------- esportazione per Claude ---------- */
  function exportForClaude(b) {
    const weeks = weeksOf(b);
    const pubs = weeks.filter((w) => w._stato === 'pubblicata');
    const ids = new Set(pubs.slice(-2).map((w) => w.id).concat(weeks.filter((w) => w._stato !== 'pubblicata').map((w) => w.id)));
    const logs = {};
    Object.keys(b.logs || {}).forEach((k) => { if (ids.has(k.split('_')[0])) logs[k] = b.logs[k]; });
    const out = {
      tipo: 'export', esportato: new Date().toISOString(),
      cliente: { id: b.cliente.id, nome: b.cliente.nome, settimanaCorrente: b.cliente.settimanaCorrente },
      settimane: weeks.map((w) => ({ id: w.id, stato: w._stato, label: w.label, dates: w.dates })),
      dettaglio: weeks.filter((w) => ids.has(w.id)).map((w) => {
        const prog = Object.assign({}, w); delete prog._stato; delete prog._note;
        return { id: w.id, stato: w._stato, nota_coach: w._note, programma: prog };
      }),
      dati: logs
    };
    return 'Dati della scheda di ' + b.cliente.nome + ' da analizzare:\n\n```json\n' + JSON.stringify(out) + '\n```';
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {
      const ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.top = '0'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); let ok = false;
      try { ok = document.execCommand('copy'); } catch (x) { ok = false; }
      document.body.removeChild(ta); return ok;
    }
  }

  /* ---------- eventi ---------- */
  document.addEventListener('submit', async (ev) => {
    if (ev.target.id !== 'loginForm') return;
    ev.preventDefault();
    const code = codeFromText($('codeInput').value);
    if (!code) { S.loginError = 'Non trovo un codice valido: incolla il link completo.'; renderAll(true); return; }
    $('loginBtn').disabled = true;
    await enter(code);
  });

  async function enter(code) {
    S.code = code;
    try {
      const r = await api('login');
      store.set(K.code, code); store.set(K.role, { code: code, role: r.role });
      S.loginError = '';
      if (r.role === 'coach') { S.role = 'coach'; S.clienti = r.clienti; S.lastSync = new Date().toISOString(); go('coach-home'); resumeCoachOutbox(); }
      else { S.role = 'cliente'; applyBundle(r.data); store.set(K.bundle, { code: code, data: r.data }); mergeOutbox(); go('client'); }
    } catch (e) {
      if (e.code === 'codice') {
        store.set(K.old, code);
        // link non più valido, ma su questo telefono c'è già un accesso: si usa quello
        const saved = store.get(K.code, null);
        if (saved && saved !== code) { start(); return; }
      }
      S.code = null;
      S.loginError = e.code === 'codice' ? 'Codice non valido o disattivato.' : 'Serve la connessione per il primo accesso. Riprova quando hai campo.';
      go('login');
    }
  }

  function openWeek(id) {
    const c = ctx(); S.weekId = id; S.weekManual = !c.coach && id !== c.current; S.dayId = null; S.ui.confirm = null;
    if (!c.coach) store.set(K.view, { weekId: S.weekId, dayId: S.dayId });
    renderAll(true);
  }
  document.addEventListener('change', (ev) => { if (ev.target.id === 'weekSel') openWeek(ev.target.value); });

  document.addEventListener('click', async (ev) => {
    const wk = ev.target.closest('[data-week]');
    if (wk) { openWeek(wk.dataset.week); return; }
    const sm = ev.target.closest('.ex > summary');
    if (sm) {
      ev.preventDefault();
      const card = sm.parentElement;
      if (!card.open) openExercise(card.dataset.card, sm);
      else if (!card.closest('.ss')) openExercise('', sm);   // nel superset restano aperti finché non si passa a un altro esercizio
      return;
    }
    const od = ev.target.closest('[data-openday]');
    if (od) { S.dayId = od.dataset.openday; S.coachView = 'day'; S.ui.confirm = null; S.ui.copied = ''; renderAll(true); window.scrollTo(0, 0); return; }
    const dy = ev.target.closest('[data-day]');
    if (dy) {
      S.dayId = dy.dataset.day;
      if (S.role === 'cliente') store.set(K.view, { weekId: S.weekId, dayId: S.dayId });
      renderAll(true); window.scrollTo(0, 0);
      return;
    }
    const btn = ev.target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    const act = btn.dataset.act;

    // comuni
    if (act === 'to-end') { const e = $('end'); if (e) e.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); return; }
    if (act === 'logout') { S.ui.confirm = 'logout'; flushAll(); renderFooter(); return; }
    if (act === 'logout-yes') {
      if (unsentCount() && btn.dataset.lose !== '1') { renderFooter(); return; }
      S.ui.confirm = null; logout('', true); return;
    }
    if (act === 'cancel') { S.ui.confirm = null; renderAll(true); return; }
    if (act === 'note') {
      const t = btn.dataset.target; S.openNotes['ex-' + t] = true;
      const f = document.querySelector('[data-notefield="' + CSS.escape(t) + '"]');
      if (f) { f.hidden = false; btn.hidden = true; const ta = f.querySelector('textarea'); if (ta) ta.focus(); }
      return;
    }

    // coach
    if (act.startsWith('c-')) return coachAction(act, btn);

    // compilazione della scheda (cliente, o coach per conto del cliente)
    if (!canEdit()) return;
    const c = ctx(); const w = curWeek(c); if (!w) return;
    if (act.startsWith('ci-')) {
      const ci = ensureCheckin(w.id); const f = act.slice(3); const v = btn.dataset.v;
      ci[f] = ci[f] === v ? '' : v;
      btn.parentElement.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === ci[f])));
      touch(w.id + '_week'); renderDayTabs(ctx(), w); return;
    }
    const doc = ensureSession(w.id, S.dayId); const id = w.id + '_' + S.dayId;
    if (act === 'exdone') {
      const e = ensureEx(doc, btn.dataset.ex); e.done = !e.done;
      btn.setAttribute('aria-pressed', String(e.done)); btn.innerHTML = doneLabel(e.done);
    } else if (act === 'pain') {
      const v = Number(btn.dataset.v); doc.painMax = doc.painMax === v ? null : v;
      btn.parentElement.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.v) === doc.painMax)));
    } else if (act === 'morning') {
      const v = btn.dataset.v; doc.morning = doc.morning === v ? '' : v;
      btn.parentElement.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === doc.morning)));
    } else if (act === 'done') {
      doc.done = !doc.done;
      btn.setAttribute('aria-pressed', String(doc.done)); btn.innerHTML = sessionLabel(doc.done);
      touch(id); renderDayTabs(ctx(), w); return;
    } else return;
    touch(id);
  });

  async function coachAction(act, btn) {
    const u = S.ui; u.copiedAt = act === 'c-copylink' || act === 'c-newcode-yes' ? 'link' : act === 'c-export' || act === 'c-publish-yes' || act === 'c-import-do' ? 'top' : u.copiedAt;
    if (act === 'c-open') { S.coachClient = btn.dataset.id; S.coachBundle = null; S.coachMeta = null; u.copied = ''; u.msg = ''; u.confirm = null; go('coach-client'); loadCoachClient(S.coachClient); return; }
    if (act === 'c-back' && S.coachView === 'day') { S.coachView = 'sum'; renderAll(true); window.scrollTo(0, 0); return; }
    if (act === 'c-back') { S.coachClient = null; S.coachBundle = null; u.copied = ''; u.msg = ''; u.confirm = null; u.importOpen = false; go('coach-home'); refreshCoachList(); return; }
    if (act === 'c-refresh') { u.msg = ''; S.ui.refreshing = true; renderStatus();
      const min = new Promise((ok) => setTimeout(ok, 500));
      await Promise.all([S.screen === 'coach-home' ? refreshCoachList() : loadCoachClient(S.coachClient), min]);
      S.ui.refreshing = false; renderStatus(); return;
    }
    if (act === 'c-import-open') { u.importOpen = true; u.importText = ''; u.parsed = null; u.importError = ''; renderAll(true); const t = $('importText'); if (t) t.focus(); return; }
    if (act === 'c-import-close') { u.importOpen = false; u.parsed = null; u.importError = ''; renderAll(true); return; }
    if (act === 'c-import-reset') { u.parsed = null; renderAll(true); return; }
    if (act === 'c-import-check') {
      const t = $('importText'); if (t) u.importText = t.value;
      try { u.parsed = parseImport(u.importText); u.importError = ''; } catch (e) { u.parsed = null; u.importError = e.message; }
      renderAll(true); return;
    }
    if (act === 'c-import-do') {
      if (!u.parsed) return;
      u.busy = true; renderAll(true);
      try {
        let payload = u.parsed;
        if (payload.tipo === 'titolo') {
          const now = await api('cliente', { cliente: payload.cliente });
          payload = { tipo: 'config', cliente: payload.cliente, config: Object.assign({}, now.data.config, { title: payload.titolo }) };
          u.doneMsg = 'Titolo aggiornato.';
        }
        const r = await api('importa', { payload: payload });
        u.busy = false; u.importOpen = false; u.parsed = null; u.importText = ''; u.importError = '';
        if (r.cliente) { S.coachClient = r.cliente; S.coachBundle = null; S.coachMeta = null; u.copied = r.tipo === 'cliente' ? 'Cliente creato. Controlla la bozza, pubblicala e poi copia il link da mandargli.' : u.doneMsg || ''; u.doneMsg = ''; go('coach-client'); await loadCoachClient(r.cliente); if (r.settimana) { S.weekId = r.settimana.id; renderAll(true); } }
      } catch (e) { u.busy = false; u.parsed = null; u.doneMsg = ''; u.importError = e.message || 'Errore durante il salvataggio.'; renderAll(true); }
      return;
    }
    if (act === 'c-copylink') {
      if (!S.coachMeta) return;
      const ok = await copyText(clientLink(S.coachMeta.codice));
      u.copied = ok ? 'Link copiato: mandalo al cliente su WhatsApp o per email.' : 'Copia non riuscita. Link: ' + clientLink(S.coachMeta.codice);
      renderClientTools(); return;
    }
    if (act === 'c-export') {
      if (!S.coachBundle) return;
      const ok = await copyText(exportForClaude(S.coachBundle));
      u.copied = ok ? 'Dati copiati: incollali nella chat con Claude.' : 'Copia non riuscita: riprova da un altro browser.';
      renderClientTools(); return;
    }
    if (act === 'c-publish') { u.confirm = 'publish'; renderAll(true); return; }
    if (act === 'c-publish-yes') {
      u.busy = true; renderAll(true);
      try {
        const r = await api('pubblica', { cliente: S.coachClient, settimana: S.weekId });
        S.coachBundle = r.data; S.coachMeta = { codice: r.codice, attivo: r.attivo }; u.busy = false; u.confirm = null; u.copied = 'Settimana pubblicata: il cliente la vede subito.'; renderAll(true);
      } catch (e) { u.confirm = null; coachError(e); }
      return;
    }
    if (act === 'c-active') { u.confirm = 'deactivate'; renderClientTools(); return; }
    if (act === 'c-active-yes') {
      try { const r = await api('attivo', { cliente: S.coachClient, attivo: !S.coachMeta.attivo }); S.coachMeta.attivo = r.attivo; u.confirm = null; renderClientTools(); } catch (e) { coachError(e); }
      return;
    }
    if (act === 'c-newcode') { u.confirm = 'newcode'; renderClientTools(); return; }
    if (act === 'c-newcode-yes') {
      try { const r = await api('nuovoCodice', { cliente: S.coachClient }); S.coachMeta.codice = r.codice; u.confirm = null; u.copied = 'Nuovo link creato: copialo e mandalo al cliente.'; renderClientTools(); } catch (e) { coachError(e); }
    }
  }

  /* nota del coach: si salva da sola; testo, cliente e settimana si fissano mentre si scrive, così cambiare pagina non la perde */
  const noteTimer = { t: null, busy: false, pending: null };
  function keepPendingNote() {
    const p = noteTimer.pending; if (!p || !S.coachBundle || S.coachClient !== p.cliente) return;
    const wk = (S.coachBundle.weeks || []).find((w) => w.id === p.settimana); if (wk) wk.note = p.testo;
  }
  async function saveCoachNote() {
    if (noteTimer.busy || !noteTimer.pending) return;
    const p = noteTimer.pending; noteTimer.busy = true;
    const say = (t) => { const st = $('noteState'); if (st && S.coachClient === p.cliente && S.weekId === p.settimana) st.textContent = t; };
    say('Salvataggio…');
    try { await api('nota', { cliente: p.cliente, settimana: p.settimana, testo: p.testo }); say('Nota salvata.'); }
    catch (e) { say('Nota non salvata: ' + (e.code === 'rete' ? 'connessione assente.' : e.message)); }
    noteTimer.busy = false;
    if (noteTimer.pending === p) noteTimer.pending = null; else saveCoachNote();
  }

  document.addEventListener('input', (ev) => {
    const el = ev.target; const k = el.dataset && el.dataset.k;
    if (!k) return;
    if (k === 'import') { S.ui.importText = el.value; return; }
    if (k === 'coach') {
      if (!S.coachBundle) return;
      const old = noteTimer.pending;
      if (old && (old.cliente !== S.coachClient || old.settimana !== S.weekId)) saveCoachNote();
      noteTimer.pending = { cliente: S.coachClient, settimana: S.weekId, testo: el.value }; keepPendingNote();
      clearTimeout(noteTimer.t); noteTimer.t = setTimeout(saveCoachNote, 1200); return;
    }
    if (!canEdit()) return;
    const c = ctx(); const w = curWeek(c); if (!w) return;
    if (k === 'ci') { ensureCheckin(w.id)[el.dataset.f] = el.value; touch(w.id + '_week'); return; }
    const doc = ensureSession(w.id, S.dayId); const id = w.id + '_' + S.dayId;
    if (k === 's') {
      doc[el.dataset.f] = el.value;
      if (el.dataset.f === 'date') { const day = (w.days || []).find((d) => d.id === S.dayId); if (day) setHTML('dateLabel', dateLabel(day, el.value)); }
    }
    else if (k === 'exf') ensureEx(doc, el.dataset.ex)[el.dataset.f] = el.value;
    else if (k === 'set') {
      const e = ensureEx(doc, el.dataset.ex); const i = Number(el.dataset.i);
      while (e.sets.length <= i) e.sets.push({});
      e.sets[i] = e.sets[i] || {}; e.sets[i][el.dataset.f] = num(el.value);
    } else return;
    touch(id);
  });

  document.addEventListener('toggle', (ev) => { const d = ev.target; if (d && d.dataset && d.dataset.note) S.openNotes[d.dataset.note] = d.open; }, true);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !S.online) return;
    if (S.role === 'cliente' && S.screen === 'client') refreshClient();
    if (S.role === 'coach' && S.screen === 'coach-home') refreshCoachList();
    if (S.role === 'coach' && S.screen === 'coach-client' && !S.ui.confirm && !S.ui.importOpen) loadCoachClient(S.coachClient, true);
  });
  setInterval(() => {
    if (document.visibilityState !== 'visible' || !S.online || isEditing()) return;
    if (S.role === 'coach' && S.screen === 'coach-client' && !S.ui.confirm && !S.ui.importOpen && !S.ui.busy && !coachPending()) loadCoachClient(S.coachClient, true);
  }, 60000);

  /* ---------- avvio ---------- */
  function start() {
    if (!/^https:\/\//.test(API) && !/^http:\/\/localhost/.test(API)) { go('setup'); return; }
    cleanOutbox();
    const urlCode = codeFromUrl();
    const saved = store.get(K.code, null);
    const savedRole = store.get(K.role, null);
    // un'icona installata può contenere un codice sostituito: se c'è già un accesso, quel codice si ignora
    if (urlCode && urlCode !== saved && !(saved && urlCode === store.get(K.old, null))) { S.screen = 'boot'; enter(urlCode); return; }
    S.code = saved;
    if (!S.code) { go('login'); return; }
    const role = savedRole && savedRole.code === S.code ? savedRole.role : null;
    if (role === 'coach') { S.role = 'coach'; go('coach-home'); refreshCoachList(); resumeCoachOutbox(); return; }
    if (role === 'cliente') {
      S.role = 'cliente';
      const cached = store.get(K.bundle, null);
      if (cached && cached.code === S.code) { applyBundle(cached.data); mergeOutbox(); }
      go('client'); refreshClient(); return;
    }
    enter(S.code);
  }

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => { /* app funziona anche senza */ }); });
  }
  /* app già aperta: un nuovo link cambia solo la parte dopo #, quindi la pagina va ricaricata */
  window.addEventListener('hashchange', () => { const c = codeFromUrl(); if (c && c !== S.code) location.reload(); });
  start();
})();
