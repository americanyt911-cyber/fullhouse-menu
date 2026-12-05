/**
 * Lead Radar 911 — бот для поиска клиентов агентству (Cloudflare Worker). Всё происходит в чате, мини-приложения нет.
 *
 * 1. Бот: меню, списки и карточки лидов на кнопках, статусы, текст оффера, настройки, выгрузка CSV.
 * 2. Поиск идёт в фоне маленькими шагами (будильник Durable Object), поэтому укладывается в лимиты бесплатного тарифа.
 * 3. Раз в день — автопоиск и сводка горячих лидов владельцу и команде.
 *
 * Секреты (настройки воркера → Variables and Secrets): BOT_TOKEN, GOOGLE_KEY, GIS_KEY, META_TOKEN, IG_USER_ID.
 * После первого деплоя открыть один раз: https://<адрес-воркера>/setup
 */
import { DurableObject } from 'cloudflare:workers';
import { CITY, GRID, NICHES, NICHE, PAGES, DEFAULT_SETTINGS, DAY } from './config.js';
import * as core from './core.js';
import * as sources from './sources.js';
import * as ui from './ui.js';

const esc = ui.esc;
const userErr = (msg) => Object.assign(new Error(msg), { user: true });
const who = (u) => [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || String(u.id);
const TAB_WHERE = { h: "temp='hot' AND status='new'", f: "fresh=1 AND status='new'", w: "status IN ('contacted','deal')", a: "status != 'reject'" };
const COST = { search: 1, site: 4, ig: 1 };   // сколько внешних запросов тратит задача (сайт — с запасом на редиректы)
const BATCH = { search: 4, site: 6, ig: 6 };  // сколько задач идёт одновременно
const TICK_BUDGET = 28;                        // запросов за один шаг: лимит бесплатного тарифа — 50

export class Hunter extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS leads(id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, niche TEXT, status TEXT, score INTEGER, temp TEXT, fresh INTEGER, first_seen INTEGER, lat REAL, lon REAL, data TEXT);
      CREATE INDEX IF NOT EXISTS leads_rank ON leads(score DESC, first_seen DESC);
      CREATE INDEX IF NOT EXISTS leads_geo ON leads(lat, lon);
      CREATE TABLE IF NOT EXISTS keys(k TEXT PRIMARY KEY, lead INTEGER);
      CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, payload TEXT);
      CREATE TABLE IF NOT EXISTS cells(k TEXT PRIMARY KEY, ts INTEGER);`);
  }

  /* ---------- хранилище ---------- */
  get(k, def = null) { const r = this.sql.exec('SELECT v FROM meta WHERE k=?', k).toArray()[0]; return r ? JSON.parse(r.v) : def; }
  set(k, v) { this.sql.exec('INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, JSON.stringify(v)); }
  settings() { return { ...DEFAULT_SETTINGS, ...this.get('settings', {}) }; }
  access() { return this.get('access', { owner: null, team: {}, pending: {} }); }
  allowed(id) { const a = this.access(); return !!id && (a.owner === id || !!a.team[id]); }
  recipients() { const a = this.access(); return [a.owner, ...Object.keys(a.team).map(Number)].filter(Boolean); }

  loadLead(id) { const r = this.sql.exec('SELECT id, data FROM leads WHERE id=?', id).toArray()[0]; return r ? { ...JSON.parse(r.data), id: r.id } : null; }
  saveLead(l, now = Date.now()) {
    const sc = core.score(l, now), { id, ...data } = l;
    if (id) this.sql.exec('UPDATE leads SET name=?, niche=?, status=?, score=?, temp=?, fresh=?, first_seen=?, lat=?, lon=?, data=? WHERE id=?',
      l.name, l.niche, l.status, sc.score, sc.temp, sc.fresh ? 1 : 0, l.firstSeen, l.lat, l.lon, JSON.stringify(data), id);
    else l.id = this.sql.exec('INSERT INTO leads(name,niche,status,score,temp,fresh,first_seen,lat,lon,data) VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING id',
      l.name, l.niche, l.status, sc.score, sc.temp, sc.fresh ? 1 : 0, l.firstSeen, l.lat, l.lon, JSON.stringify(data)).one().id;
    for (const k of core.leadKeys(l)) this.sql.exec('INSERT OR IGNORE INTO keys(k, lead) VALUES(?,?)', k, l.id);
    return sc;
  }
  /** Карточка лида: данные + оценка + что предложить. */
  card(l, now = Date.now()) {
    const sc = core.score(l, now), p = core.pitch(l, sc);
    return { ...l, nicheTitle: (NICHE[l.niche] || {}).title || '', score: sc.score, temp: sc.temp, fresh: sc.fresh, parts: sc.parts, why: sc.why.filter((w) => w.text), pitch: p, offer: core.offerText(l, sc, p) };
  }

  /** Новое место из источника: находим дубль или создаём лид. Возвращает true, если лид новый. */
  upsert(raw, niche, baseline, now) {
    const inc = core.toLead(raw, niche, now);
    let id = null;
    for (const k of core.leadKeys(inc)) {
      const r = this.sql.exec('SELECT lead FROM keys WHERE k=?', k).toArray()[0];
      if (r) { id = r.lead; break; }
    }
    if (!id && inc.lat != null) {
      const near = this.sql.exec('SELECT id, name, lat, lon FROM leads WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?', inc.lat - 0.0015, inc.lat + 0.0015, inc.lon - 0.002, inc.lon + 0.002).toArray();
      const hit = near.find((r) => core.sameBiz(r, inc));
      if (hit) id = hit.id;
    }
    const old = id && this.loadLead(id);
    if (old) { this.saveLead(core.mergeLead(old, inc, now), now); return false; }
    inc.novel = !baseline;
    this.saveLead(inc, now);
    return true;
  }

  /* ---------- поиск ---------- */
  scanBusy(now = Date.now()) { const s = this.get('scan'); return !!s && !s.finishedAt && now - s.beat < 10 * 60000; }

  /** chat — кому показывать ход поиска (при автопоиске не показываем никому). */
  async startScan(by, full = false, chat = null) {
    const now = Date.now();
    if (this.scanBusy(now)) throw userErr('Поиск уже идёт');
    const on = sources.sourcesOn(this.env), srcs = ['google', 'gis'].filter((s) => on[s]);
    if (!srcs.length) throw userErr('Не подключён ни один источник карт. Добавьте ключ Google или 2ГИС в настройках воркера.');
    const st = this.settings(), rot = this.get('rot', {}), depth = full ? GRID.length : Math.min(Math.max(st.depth, 1), GRID.length);
    this.sql.exec('DELETE FROM tasks');
    let n = 0;
    for (const niche of st.niches.filter((x) => NICHE[x])) {
      const from = rot[niche] || 0;
      for (let i = 0; i < depth; i++) for (const src of srcs) {
        this.sql.exec('INSERT INTO tasks(kind, payload) VALUES(?,?)', 'search', JSON.stringify({ src, niche, cell: GRID[(from + i) % GRID.length].id, page: 1 })); n++;
      }
      rot[niche] = (from + depth) % GRID.length;
    }
    if (!n) throw userErr('Не выбрано ни одной ниши');
    this.set('rot', rot);
    this.set('scan', { id: now, by, full, startedAt: now, beat: now, phase: 'search', total: { search: n, site: 0, ig: 0 }, done: { search: 0, site: 0, ig: 0 }, found: 0, added: 0, errors: [], dead: {} });
    if (chat) {
      const scan = this.get('scan'), r = await this.send(chat, ui.progress(scan));
      if (r.ok) { scan.msg = { chat, id: r.result.message_id }; this.set('scan', scan); }
    }
    await this.ctx.storage.setAlarm(Date.now() + 100);
  }

  scanView() {
    const s = this.get('scan');
    if (!s) return null;
    const { dead, msg, ...v } = s;
    return { ...v, running: !s.finishedAt && Date.now() - s.beat < 10 * 60000, stalled: !s.finishedAt && Date.now() - s.beat >= 10 * 60000 };
  }

  async alarm() {
    const scan = this.get('scan');
    if (!scan || scan.finishedAt) return;
    let budget = TICK_BUDGET;
    try {
      while (budget > 0 && !scan.finishedAt) {
        const kind = scan.phase, take = Math.min(BATCH[kind], Math.floor(budget / COST[kind]));
        if (take < 1) break;
        const rows = this.sql.exec('SELECT id, payload FROM tasks WHERE kind=? ORDER BY id LIMIT ?', kind, take).toArray();
        if (!rows.length) { await this.nextPhase(scan); continue; }
        budget -= rows.length * COST[kind];
        await Promise.all(rows.map(async (row) => {
          const t = JSON.parse(row.payload);
          try {
            if (kind === 'search') await this.runSearch(t, scan);
            else if (kind === 'site') await this.runSite(t);
            else await this.runIg(t, scan);
          } catch (e) {
            if (e.fatal && t.src) scan.dead[t.src] = e.message;
            if (e.fatal && kind === 'ig') scan.dead.meta = e.message;
            if (scan.errors.length < 12 && !scan.errors.includes(e.message)) scan.errors.push(e.message);
          }
          this.sql.exec('DELETE FROM tasks WHERE id=?', row.id);
          scan.done[kind]++;
        }));
      }
      await this.showProgress(scan, !!scan.finishedAt);
    } finally {
      scan.beat = Date.now();
      this.set('scan', scan);
    }
    if (!scan.finishedAt) await this.ctx.storage.setAlarm(Date.now() + 250);
  }

  async runSearch(t, scan) {
    if (scan.dead[t.src]) return; // ключ не работает — не тратим запросы
    const now = Date.now(), niche = NICHE[t.niche], cell = GRID.find((c) => c.id === t.cell), st = this.settings();
    const cellKey = `${t.src}:${t.niche}:${t.cell}`;
    const baseline = !this.sql.exec('SELECT 1 FROM cells WHERE k=?', cellKey).toArray().length; // район видим впервые — «новизну» не засчитываем
    let res;
    if (t.src === 'google') {
      const future = !this.get('noFuture', false), args = { query: niche.query, cell, pageToken: t.token, reviews: st.googleReviews };
      try { res = await sources.googleSearch(this.env, { ...args, future }); }
      catch (e) { if (!e.badField) throw e; this.set('noFuture', true); res = await sources.googleSearch(this.env, { ...args, future: false }); }
    } else res = await sources.gisSearch(this.env, { query: niche.query, cell, page: t.page });
    for (const raw of res.items) {
      if (raw.closed) continue;
      scan.found++;
      if (this.upsert(raw, t.niche, baseline, now)) scan.added++;
    }
    if (res.next && t.page < PAGES[t.src]) {
      this.sql.exec('INSERT INTO tasks(kind, payload) VALUES(?,?)', 'search', JSON.stringify({ ...t, page: t.page + 1, token: t.src === 'google' ? res.next : undefined }));
      scan.total.search++;
    } else this.sql.exec('INSERT OR REPLACE INTO cells(k, ts) VALUES(?,?)', cellKey, now);
  }

  async runSite(t) {
    const l = this.loadLead(t.lead);
    if (!l || !l.website) return;
    l.site = await sources.siteCheck(l.website);
    if (l.site.ok) for (const f of ['instagram', 'telegram', 'facebook']) if (!l[f] && l.site[f]) l[f] = l.site[f];
    this.saveLead(l);
  }

  async runIg(t, scan) {
    if (scan.dead.meta) return;
    const l = this.loadLead(t.lead);
    if (!l || !l.instagram) return;
    l.ig = await sources.igDiscover(this.env, l.instagram);
    this.saveLead(l);
  }

  async nextPhase(scan) {
    const now = Date.now(), add = (kind, ids) => { for (const id of ids) this.sql.exec('INSERT INTO tasks(kind, payload) VALUES(?,?)', kind, JSON.stringify({ lead: id })); scan.total[kind] = ids.length; };
    const pick = (field, maxAge, limit) => this.sql.exec("SELECT id, data FROM leads WHERE status != 'reject' ORDER BY score DESC, first_seen DESC LIMIT 2000").toArray()
      .filter((r) => { const d = JSON.parse(r.data), chk = d[field === 'website' ? 'site' : 'ig']; return d[field] && (!chk || now - chk.checked > maxAge); })
      .slice(0, limit).map((r) => r.id);
    if (scan.phase === 'search') { scan.phase = 'site'; add('site', pick('website', 14 * DAY, 240)); return; }
    if (scan.phase === 'site') {
      scan.phase = 'ig';
      add('ig', sources.sourcesOn(this.env).meta ? pick('instagram', 7 * DAY, this.settings().igLimit) : []);
      return;
    }
    // Свежесть со временем остывает — пересчитываем оценки всей базы.
    for (const r of this.sql.exec('SELECT id, data FROM leads').toArray()) this.saveLead({ ...JSON.parse(r.data), id: r.id }, now);
    scan.finishedAt = now;
    scan.hot = this.sql.exec("SELECT COUNT(*) c FROM leads WHERE temp='hot' AND first_seen >= ?", scan.startedAt).one().c;
    this.set('scan', scan);
    await this.digest(scan);
  }

  async digest(scan) {
    const top = this.sql.exec("SELECT id, data FROM leads WHERE status='new' AND temp='hot' ORDER BY (first_seen >= ?) DESC, score DESC, first_seen DESC, id LIMIT 5", scan.startedAt).toArray().map((r) => this.card({ ...JSON.parse(r.data), id: r.id }));
    const msg = ui.digest(scan, top);
    for (const id of this.recipients()) await this.send(id, msg);
  }

  /** Сообщение о ходе поиска обновляется на месте — получается живой индикатор. */
  async showProgress(scan, force = false) {
    if (!scan.msg || (!force && Date.now() - (scan.shownAt || 0) < 2500)) return;
    scan.shownAt = Date.now(); scan.frame = (scan.frame || 0) + 1;
    const m = ui.progress(scan);
    await this.tg('editMessageText', { chat_id: scan.msg.chat, message_id: scan.msg.id, text: m.text, parse_mode: 'HTML', reply_markup: { inline_keyboard: m.keyboard } });
  }

  /* ---------- бот ---------- */
  async tg(method, body) {
    try {
      const r = await fetch(`${this.env.TG_API || 'https://api.telegram.org'}/bot${this.env.BOT_TOKEN}/${method}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return await r.json();
    } catch { return { ok: false }; }
  }
  send(chat, m) { return this.tg('sendMessage', { chat_id: chat, text: m.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: m.keyboard || [] } }); }
  /** Экран меняется в том же сообщении; если его уже нельзя изменить — присылаем новое. */
  async show(chat, msgId, m) {
    if (msgId) {
      const r = await this.tg('editMessageText', { chat_id: chat, message_id: msgId, text: m.text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: m.keyboard || [] } });
      if (r.ok || /not modified/i.test(r.description || '')) return r;
    }
    return this.send(chat, m);
  }

  stats() {
    const one = (q) => this.sql.exec(q).one().c;
    return {
      total: one('SELECT COUNT(*) c FROM leads'),
      hot: one(`SELECT COUNT(*) c FROM leads WHERE ${TAB_WHERE.h}`),
      fresh: one(`SELECT COUNT(*) c FROM leads WHERE ${TAB_WHERE.f}`),
      work: one(`SELECT COUNT(*) c FROM leads WHERE ${TAB_WHERE.w}`),
    };
  }
  /** Лиды вкладки в одном и том же порядке — по нему работают и список, и листание карточек. */
  page(tab, niche, limit, offset) {
    const where = TAB_WHERE[tab] + (niche ? ' AND niche=?' : ''), args = niche ? [niche] : [];
    const total = this.sql.exec(`SELECT COUNT(*) c FROM leads WHERE ${where}`, ...args).one().c;
    const rows = this.sql.exec(`SELECT id, data FROM leads WHERE ${where} ORDER BY score DESC, first_seen DESC, id LIMIT ? OFFSET ?`, ...args, limit, Math.max(0, offset)).toArray();
    return { total, leads: rows.map((r) => this.card({ ...JSON.parse(r.data), id: r.id })) };
  }
  filter(uid) { const n = this.get(`niche:${uid}`, ''); return NICHE[n] ? n : ''; }

  menuMsg() { return ui.menu(this.stats(), this.scanView(), CITY.utcOffset); }
  listMsg(uid, tab, page) {
    const niche = this.filter(uid), { total, leads } = this.page(tab, niche, ui.PER_PAGE, page * ui.PER_PAGE);
    if (!leads.length && page > 0) return this.listMsg(uid, tab, Math.max(0, Math.ceil(total / ui.PER_PAGE) - 1));
    return ui.list(tab, page, leads, total, niche);
  }
  /** Карточка по месту в списке. keep — показать именно этот лид, даже если после смены статуса он ушёл из вкладки. */
  cardMsg(uid, tab, idx, keep = null) {
    const niche = this.filter(uid), { total, leads } = this.page(tab, niche, 1, idx);
    const at = leads[0];
    if (keep) return ui.card(keep, tab, idx, total, at && at.id === keep.id ? idx + 1 : idx);
    if (!at) return total ? this.cardMsg(uid, tab, total - 1) : this.listMsg(uid, tab, 0);
    return ui.card(at, tab, idx, total, idx + 1);
  }

  async exportCsv(chat) {
    const rows = this.sql.exec("SELECT id, data FROM leads WHERE status != 'reject' ORDER BY score DESC, first_seen DESC, id LIMIT 3000").toArray().map((r) => this.card({ ...JSON.parse(r.data), id: r.id }));
    if (!rows.length) return false;
    const file = core.csv([['Оценка', 'Название', 'Ниша', 'Статус', 'Телефон', 'Instagram', 'Telegram', 'Сайт', 'Адрес', 'Рейтинг', 'Отзывы', 'Почему', 'Что предложить', 'Карта'],
      ...rows.map((l) => [l.score, l.name, l.nicheTitle, l.status, l.phone, l.instagram && `https://instagram.com/${l.instagram}`, l.telegram && `https://t.me/${l.telegram}`, l.website, l.address, l.rating, l.reviews,
        l.why.filter((w) => w.pts > 0).map((w) => w.text).join('; '), l.pitch.map((p) => p.name).join(' / '), Object.values(l.src)[0]?.url])]);
    const form = new FormData();
    form.append('chat_id', String(chat));
    form.append('caption', `Лидов в файле: ${rows.length}. Открывается в Excel и Google Таблицах.`);
    form.append('document', new Blob([file], { type: 'text/csv' }), `leads-911-${new Date().toISOString().slice(0, 10)}.csv`);
    const r = await fetch(`${this.env.TG_API || 'https://api.telegram.org'}/bot${this.env.BOT_TOKEN}/sendDocument`, { method: 'POST', body: form });
    return r.ok;
  }

  async onUpdate(up, origin) {
    if (origin && this.get('origin') !== origin) this.set('origin', origin);
    if (up.callback_query) return this.onCallback(up.callback_query);
    const m = up.message;
    if (!m || !m.from || m.chat.type !== 'private' || !m.text) return;
    const u = m.from, cmd = m.text.split(/[\s@]/)[0].toLowerCase(), say = (text) => this.send(u.id, { text });
    const a = this.access();
    if (!a.owner && (!this.env.OWNER_ID || String(u.id) === String(this.env.OWNER_ID))) { a.owner = u.id; this.set('access', a); }
    if (!this.allowed(u.id)) {
      if (!a.owner) return say('Бот ещё не настроен владельцем.');
      if (!a.pending[u.id]) {
        a.pending[u.id] = who(u); this.set('access', a);
        await this.send(a.owner, { text: `👤 ${esc(who(u))} просит доступ к лидам.`, keyboard: [[{ text: 'Дать доступ', callback_data: `ok:${u.id}` }, { text: 'Отказать', callback_data: `no:${u.id}` }]] });
      }
      return say('Заявка на доступ отправлена владельцу. Как только он подтвердит, бот напишет.');
    }
    try {
      if (cmd === '/scan') return await this.startScan(who(u), false, u.id);
      if (cmd === '/export') return (await this.exportCsv(u.id)) || say('Выгружать пока нечего — сначала запустите поиск.');
    } catch (e) { if (e.user) return say(esc(e.message)); throw e; }
    if (cmd === '/hot') return this.send(u.id, this.listMsg(u.id, 'h', 0));
    if (cmd === '/settings') return this.send(u.id, ui.settings(this.settings(), sources.sourcesOn(this.env), a.owner === u.id));
    if (cmd === '/start') {
      const caption = '<b>911 · Lead Radar</b>\n\nИщу в Ташкенте компании, которым маркетинг нужен прямо сейчас: недавно открылись, Instagram пустой или заброшен, реклама не настроена.\n\nК каждой — контакты, причина и что предложить из услуг агентства.';
      // Приветствие с зацикленным роликом; если Telegram не смог его забрать — картинка, если и её — просто текст.
      const base = this.get('origin');
      let hi = await this.tg('sendAnimation', { chat_id: u.id, animation: `${base}/banner.mp4`, caption, parse_mode: 'HTML' });
      if (!hi.ok) hi = await this.tg('sendPhoto', { chat_id: u.id, photo: `${base}/banner.png`, caption, parse_mode: 'HTML' });
      if (!hi.ok) await say(caption);
    }
    return this.send(u.id, this.menuMsg());
  }

  async onCallback(q) {
    const u = q.from, chat = q.message ? q.message.chat.id : u.id, mid = q.message && q.message.message_id;
    const [act, p1, p2, p3, p4] = String(q.data || '').split(':');
    const ack = (text, alert = false) => this.tg('answerCallbackQuery', { callback_query_id: q.id, ...(text ? { text, show_alert: alert } : {}) });
    const a = this.access(), owner = a.owner === u.id;
    if (!this.allowed(u.id)) return ack('Нет доступа. Напишите боту /start');
    const show = (m) => this.show(chat, mid, m);
    try {
      switch (act) {
        case 'x': return ack();
        case 'm': await show(this.menuMsg()); return ack();
        case 'L': if (!ui.TABS[p1]) break; await show(this.listMsg(u.id, p1, Number(p2) || 0)); return ack();
        case 'c': if (!ui.TABS[p1]) break; await show(this.cardMsg(u.id, p1, Number(p2) || 0)); return ack();
        case 's': {
          const l = this.loadLead(Number(p1)), status = ui.STATUS[p2];
          if (!l || !status || !ui.TABS[p3]) break;
          l.status = status; l.statusBy = who(u); l.statusAt = Date.now();
          this.saveLead(l);
          await show(this.cardMsg(u.id, p3, Number(p4) || 0, this.card(l)));
          return ack({ contacted: 'Отмечено: связались', deal: 'Взяли в работу', reject: 'Убрали из списка', new: 'Вернули в новые' }[status]);
        }
        case 'o': { const l = this.loadLead(Number(p1)); if (!l) break; await this.send(chat, ui.offer(this.card(l))); return ack(); }
        case 'n': {
          if (!ui.TABS[p1]) break;
          const counts = {};
          for (const r of this.sql.exec(`SELECT niche, COUNT(*) c FROM leads WHERE ${TAB_WHERE[p1]} GROUP BY niche`).toArray()) counts[r.niche] = r.c;
          await show(ui.nichePicker(p1, this.filter(u.id), counts)); return ack();
        }
        case 'N': if (!ui.TABS[p1]) break; this.set(`niche:${u.id}`, NICHE[p2] ? p2 : ''); await show(this.listMsg(u.id, p1, 0)); return ack();
        case 'sc': await this.startScan(who(u), p1 === '1', chat); return ack(p1 === '1' ? 'Обхожу весь город' : 'Поиск запущен');
        case 'ex': return ack((await this.exportCsv(chat)) ? 'Файл отправлен' : 'Выгружать пока нечего');
        case 'st': await show(ui.settings(this.settings(), sources.sourcesOn(this.env), owner)); return ack();
        case 'sn': await show(ui.nicheSettings(this.settings())); return ack();
        case 'tn': case 'sd': case 'sa': case 'sh': case 'sr': {
          const s = this.settings();
          if (act === 'tn' && NICHE[p1]) s.niches = s.niches.includes(p1) ? s.niches.filter((x) => x !== p1) : NICHES.map((n) => n.id).filter((id) => id === p1 || s.niches.includes(id));
          if (act === 'sd') s.depth = Math.min(Math.max(s.depth + (Number(p1) || 0), 1), GRID.length);
          if (act === 'sh') s.hour = (s.hour + (Number(p1) || 0) + 24) % 24;
          if (act === 'sa') s.auto = !s.auto;
          if (act === 'sr') s.googleReviews = !s.googleReviews;
          this.set('settings', s);
          await show(act === 'tn' ? ui.nicheSettings(s) : ui.settings(s, sources.sourcesOn(this.env), owner)); return ack();
        }
        case 'pr': await ack('Проверяю…'); return show(ui.probe(await sources.probe(this.env)));
        case 'tm': if (!owner) break; await show(ui.team(a)); return ack();
        case 'tr': if (!owner) break; delete a.team[p1]; this.set('access', a); await show(ui.team(a)); return ack('Доступ закрыт');
        case 'ok': case 'no': {
          if (!owner) break;
          const name = a.pending[p1];
          if (!name) return ack('Заявка уже обработана');
          delete a.pending[p1];
          if (act === 'ok') a.team[p1] = name;
          this.set('access', a);
          await this.send(Number(p1), act === 'ok' ? { text: '✅ Доступ открыт.', keyboard: this.menuMsg().keyboard } : { text: 'Владелец отклонил заявку.' });
          await show({ text: act === 'ok' ? `✅ ${esc(name)}: доступ открыт.` : `${esc(name)}: отказано.` });
          return ack();
        }
      }
    } catch (e) { if (e.user) return ack(e.message, true); throw e; }
    return ack('Кнопка устарела — откройте /menu');
  }

  /** Раз в час: если наступил час автопоиска по Ташкенту и сегодня ещё не искали — запускаем. */
  async cron() {
    const s = this.settings(), local = new Date(Date.now() + CITY.utcOffset * 3600000), day = local.toISOString().slice(0, 10);
    if (!s.auto || local.getUTCHours() !== s.hour || this.get('autoDay') === day || !this.access().owner) return;
    this.set('autoDay', day);
    try { await this.startScan('автопоиск'); } catch (e) { if (!e.user) throw e; }
  }
}

const hunter = (env) => env.HUNTER.get(env.HUNTER.idFromName('main'));

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const secret = async () => (await core.sha256hex('hook:' + env.BOT_TOKEN)).slice(0, 48);
    if (url.pathname === '/tg' && request.method === 'POST') {
      if (!env.BOT_TOKEN || request.headers.get('X-Telegram-Bot-Api-Secret-Token') !== await secret()) return new Response('forbidden', { status: 403 });
      await hunter(env).onUpdate(await request.json(), url.origin);
      return new Response('ok');
    }
    if (url.pathname === '/setup') {
      if (!env.BOT_TOKEN) return new Response('Не задан секрет BOT_TOKEN', { status: 500 });
      const call = (m, b) => fetch(`${env.TG_API || 'https://api.telegram.org'}/bot${env.BOT_TOKEN}/${m}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
      const hook = await call('setWebhook', { url: url.origin + '/tg', secret_token: await secret(), allowed_updates: ['message', 'callback_query'] });
      await call('setMyCommands', { commands: [
        { command: 'menu', description: 'Главное меню' }, { command: 'hot', description: 'Горячие лиды' }, { command: 'scan', description: 'Запустить поиск' },
        { command: 'export', description: 'Выгрузить базу в CSV' }, { command: 'settings', description: 'Ниши, автопоиск, ключи' }] });
      return new Response(hook.ok ? 'Готово. Напишите боту /start — первый написавший станет владельцем.' : 'Ошибка: ' + JSON.stringify(hook), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    }
    return env.ASSETS.fetch(request); // заставка для приветствия
  },
  async scheduled(_event, env, ctx) { ctx.waitUntil(hunter(env).cron()); },
};
