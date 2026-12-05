/**
 * Сквозная проверка: настоящий воркер (wrangler dev) + поддельные Google, Instagram, Telegram и сайты компаний.
 * Запуск: npm run e2e
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync } from 'node:fs';

const MOCK = 9911, PORT = 8799, TOKEN = '123:TEST', DAY = 86400000, now = Date.now();
const iso = (d) => new Date(now - d * DAY).toISOString();
const state = { extra: false, tg: [], google: 0, ig: 0 };

const place = (id, name, o = {}) => ({ id, displayName: { text: name }, formattedAddress: 'Ташкент, ул. Тестовая, 1', location: { latitude: 41.3 + Number(id.slice(1)) * 0.004, longitude: 69.24 }, googleMapsUri: `https://maps.google.com/?cid=${id}`, businessStatus: 'OPERATIONAL', ...o });
const PLACES = [
  place('g1', 'Новая кофейня', { nationalPhoneNumber: '90 111 11 11', rating: 4.9, userRatingCount: 3, reviews: [{ publishTime: iso(18) }, { publishTime: iso(9) }, { publishTime: iso(2) }] }),
  place('g2', 'Старый ресторан', { nationalPhoneNumber: '90 222 22 22', rating: 4.3, userRatingCount: 800, websiteUri: `http://127.0.0.1:${MOCK}/site/old`, reviews: [{ publishTime: iso(400) }] }),
  place('g3', 'Салон с сайтом', { nationalPhoneNumber: '90 333 33 33', rating: 5, userRatingCount: 4, websiteUri: `http://127.0.0.1:${MOCK}/site/salon`, reviews: [{ publishTime: iso(40) }, { publishTime: iso(3) }, { publishTime: iso(30) }, { publishTime: iso(12) }] }),
  place('g4', 'Закрытое кафе', { businessStatus: 'CLOSED_PERMANENTLY' }),
  place('g5', 'Барбершоп в инсте', { userRatingCount: 60, rating: 4.6, websiteUri: 'https://www.instagram.com/barber_personal/', reviews: [{ publishTime: iso(200) }] }),
  place('g6', 'Скоро откроемся', { businessStatus: 'FUTURE_OPENING', openingDate: { year: new Date(now + 20 * DAY).getUTCFullYear(), month: new Date(now + 20 * DAY).getUTCMonth() + 1, day: new Date(now + 20 * DAY).getUTCDate() } }),
];
const SITES = {
  old: '<title>Старый ресторан</title><script>fbq("init","1")</script><a href="https://instagram.com/old_rest">ig</a>',
  salon: '<title>Салон</title><a href="https://www.instagram.com/salon_ig/">ig</a><a href="https://t.me/salon_tg">tg</a>',
};
const IG = {
  old_rest: { followers_count: 25000, media_count: 400, media: { data: Array.from({ length: 12 }, (_, i) => ({ timestamp: iso(i * 2), media_product_type: i % 2 ? 'REELS' : 'FEED', like_count: 300 })) } },
  salon_ig: { followers_count: 240, media_count: 9, media: { data: [{ timestamp: iso(61), media_product_type: 'FEED', like_count: 12 }, { timestamp: iso(90), media_product_type: 'FEED', like_count: 8 }] } },
};

const mock = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const url = new URL(req.url, 'http://x'), send = (o, code = 200, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type }); res.end(typeof o === 'string' ? o : JSON.stringify(o)); };
    if (url.pathname === '/v1/places:searchText') {
      state.google++;
      const b = JSON.parse(body), mask = req.headers['x-goog-fieldmask'];
      if (mask === 'places.id') return send({ places: [{ id: 'g1' }] });
      assert.ok(mask.includes('places.reviews') && b.rankPreference === 'DISTANCE' && b.locationBias.circle.radius > 0);
      if (b.pageToken === 'p2') return send({ places: [place('g7', 'Вторая страница', { userRatingCount: 150, rating: 4.1 })] });
      const list = [...PLACES, ...(state.extra ? [place('g9', 'Только что появился', { userRatingCount: 0, nationalPhoneNumber: '90 999 99 99' })] : [])];
      return send({ places: list, ...(b.textQuery.startsWith('кафе') ? { nextPageToken: 'p2' } : {}) });
    }
    if (url.pathname.startsWith('/site/')) return send(SITES[url.pathname.slice(6)] || 'nope', SITES[url.pathname.slice(6)] ? 200 : 404, 'text/html');
    if (url.pathname.startsWith('/v24.0/')) {
      state.ig++;
      const f = url.searchParams.get('fields') || '', h = (/username\(([^)]+)\)/.exec(f) || [])[1];
      if (!h) return send({ username: 'agency911' });
      return IG[h] ? send({ business_discovery: IG[h] }) : send({ error: { code: 110, error_subcode: 2207013, message: 'Invalid user id' } }, 400);
    }
    if (url.pathname.startsWith(`/bot${TOKEN}/`)) {
      const method = url.pathname.split('/').pop();
      let b; try { b = JSON.parse(body); } catch { b = { raw: body.slice(0, 400) }; }
      state.tg.push({ method, ...b });
      if (method === 'sendPhoto' || method === 'sendAnimation') return send({ ok: false, description: 'no photo in test' });
      return send({ ok: true, result: { message_id: state.tg.length } });
    }
    send({ error: 'unknown ' + url.pathname }, 404);
  });
}).listen(MOCK);

writeFileSync('.dev.vars', `BOT_TOKEN=${TOKEN}\nGOOGLE_KEY=k\nMETA_TOKEN=t\nIG_USER_ID=1\nGOOGLE_API=http://127.0.0.1:${MOCK}\nMETA_API=http://127.0.0.1:${MOCK}\nTG_API=http://127.0.0.1:${MOCK}\n`);
rmSync('.wrangler/state', { recursive: true, force: true });
const dev = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1'], { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1', WRANGLER_SEND_METRICS: 'false' } });
let log = '';
dev.stdout.on('data', (d) => (log += d)); dev.stderr.on('data', (d) => (log += d));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secret = createHash('sha256').update('hook:' + TOKEN).digest('hex').slice(0, 48);
let upd = 0;
const hook = (update, sec = secret) => fetch(`http://127.0.0.1:${PORT}/tg`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Telegram-Bot-Api-Secret-Token': sec }, body: JSON.stringify({ update_id: ++upd, ...update }) });
const user = (id, name) => ({ id, first_name: name, is_bot: false });
const OWNER = user(1001, 'Владелец'), GUEST = user(2002, 'Менеджер');
const text = (u, t) => hook({ message: { message_id: ++upd, from: u, chat: { id: u.id, type: 'private' }, text: t } });
const tap = (u, data, mid = 1) => hook({ callback_query: { id: String(++upd), from: u, data, message: { message_id: mid, chat: { id: u.id, type: 'private' } } } });
const last = (method, pred = () => true) => [...state.tg].reverse().find((m) => m.method === method && pred(m));
const buttons = (m) => (m.reply_markup?.inline_keyboard || []).flat();
const waitFor = async (fn, what, ms = 60000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = fn(); if (v) return v; await sleep(200); } throw new Error('не дождались: ' + what); };
const step = (name) => console.log('✓', name);

try {
  await waitFor(() => /Ready on/.test(log), 'запуск wrangler dev', 90000);

  assert.equal((await hook({ message: {} }, 'wrong')).status, 403); step('вебхук без секрета отклоняется');

  await text(OWNER, '/start');
  assert.deepEqual(state.tg.slice(0, 2).map((m) => m.method), ['sendAnimation', 'sendPhoto']); assert.match(state.tg[0].animation, /\/banner\.mp4$/);
  assert.equal((await fetch(`http://127.0.0.1:${PORT}/banner.mp4`)).headers.get('content-type'), 'video/mp4');
  const menu = last('sendMessage', (m) => m.chat_id === 1001);
  assert.match(menu.text, /Lead Radar/); assert.ok(buttons(menu).some((b) => b.callback_data === 'sc:0')); step('первый написавший стал владельцем и получил меню');

  await text(GUEST, '/start');
  assert.match(last('sendMessage', (m) => m.chat_id === 2002).text, /Заявка на доступ/);
  const ask = last('sendMessage', (m) => m.chat_id === 1001);
  assert.match(ask.text, /Менеджер просит доступ/);
  await tap(GUEST, 'L:h:0');
  assert.match(last('answerCallbackQuery').text, /Нет доступа/); step('чужой человек не видит лиды и не может одобрить себя');
  await tap(OWNER, 'ok:2002');
  assert.match(last('sendMessage', (m) => m.chat_id === 2002).text, /Доступ открыт/); step('владелец выдал доступ менеджеру');

  await tap(OWNER, 'pr');
  const pr = last('editMessageText');
  assert.match(pr.text, /Google Карты:<\/b> работает/); assert.match(pr.text, /Instagram:<\/b> работает, аккаунт @agency911/); assert.match(pr.text, /2ГИС:<\/b> ключ не задан/); step('проверка ключей');

  await tap(OWNER, 'sc:1');
  const prog = last('sendMessage', (m) => /Идёт поиск/.test(m.text));
  assert.ok(prog, 'сообщение о ходе поиска');
  await tap(OWNER, 'sc:0');
  assert.match(last('answerCallbackQuery').text, /Поиск уже идёт/); step('второй поиск поверх первого не запускается');
  const dig = await waitFor(() => last('sendMessage', (m) => /Поиск завершён/.test(m.text) && m.chat_id === 2002), 'сводка после поиска');
  const edits = state.tg.filter((m) => m.method === 'editMessageText' && /Идёт поиск|Поиск завершён/.test(m.text));
  assert.ok(edits.length >= 2 && /✅ <b>Поиск завершён/.test(edits.at(-1).text), 'прогресс обновлялся и закрылся');
  console.log('  запросов к Google:', state.google, '· к Instagram:', state.ig, '· обновлений прогресса:', edits.length);
  assert.match(dig.text, /новых в базе: 6/); // g1,g2,g3,g5,g6,g7 — закрытое пропущено, дубли склеены
  assert.match(dig.text, /Новая кофейня/); assert.match(dig.text, /Скоро откроемся/); step('полный обход: 6 компаний, дубли склеены, сводка пришла всей команде');

  await tap(OWNER, 'L:h:0');
  const hot = last('editMessageText');
  console.log(hot.text.replace(/^/gm, '    '));
  assert.match(hot.text, /Новая кофейня/); assert.match(hot.text, /Ещё не открылись — скоро открытие/); assert.match(hot.text, /Салон с сайтом/); assert.ok(!/Старый ресторан/.test(hot.text)); step('в горячих — новые, старого ресторана нет');

  await tap(OWNER, 'L:a:0');
  const all = last('editMessageText');
  const idx = all.text.split('\n').filter((l) => /^<b>\d+\./.test(l)).findIndex((l) => /Салон с сайтом/.test(l));
  await tap(OWNER, `c:a:${idx}`);
  const card = last('editMessageText');
  console.log(card.text.replace(/^/gm, '    '));
  assert.match(card.text, /Не публикуют 61 день/); assert.match(card.text, /Нет Reels/); assert.match(card.text, /нет Meta Pixel/); assert.match(card.text, /Instagram @salon_ig/);
  assert.match(card.text, /Пакет «Старт»/);
  assert.deepEqual(buttons(card).filter((b) => b.url).map((b) => b.text), ['Instagram', 'Telegram', 'Сайт', 'Карта', '📣 Их реклама']); step('карточка: сайт разобран, Instagram проверен, есть причины и предложение');

  const offerBtn = buttons(card).find((b) => /оффера/.test(b.text));
  await tap(OWNER, offerBtn.callback_data);
  assert.match(last('sendMessage').text, /<pre>Здравствуйте! Это агентство 911/); step('текст оффера');

  const stBtn = buttons(card).find((b) => /Связались/.test(b.text));
  await tap(OWNER, stBtn.callback_data);
  assert.match(last('editMessageText').text, /Статус: ✅ связались · Владелец/);
  await tap(OWNER, 'L:w:0');
  assert.match(last('editMessageText').text, /Салон с сайтом/);
  await tap(OWNER, 'L:h:0');
  assert.ok(!/Салон с сайтом/.test(last('editMessageText').text)); step('статус «связались»: лид ушёл из горячих в «В работе»');

  await tap(OWNER, 'c:a:0');
  const others = last('editMessageText');
  await tap(OWNER, 'L:a:0');
  const barberIdx = last('editMessageText').text.split('\n').filter((l) => /^<b>\d+\./.test(l)).findIndex((l) => /Барбершоп/.test(l));
  await tap(OWNER, `c:a:${barberIdx}`);
  assert.match(last('editMessageText').text, /не бизнес-профиль/); assert.ok(others); step('ссылка на Instagram в поле «сайт» распознана, профиль не бизнес');

  // Второй обход: на карте появилось новое место
  state.extra = true;
  await tap(OWNER, 'sc:1');
  const n0 = state.tg.length;
  await waitFor(() => state.tg.slice(n0).find((m) => m.method === 'sendMessage' && /Поиск завершён/.test(m.text) && m.chat_id === 1001), 'сводка второго поиска');
  const dig2 = [...state.tg].reverse().find((m) => m.method === 'sendMessage' && /Поиск завершён/.test(m.text));
  assert.match(dig2.text, /новых в базе: 1/); assert.match(dig2.text, /Только что появился/); assert.match(dig2.text, /Впервые появились на карте сегодня/); step('повторный обход: новое место на карте помечено как свежее');

  await tap(OWNER, 'tn:hotel'); await tap(OWNER, 'sd:1'); await tap(OWNER, 'sh:-1'); await tap(OWNER, 'st');
  const set = last('editMessageText');
  assert.match(set.text, /Отели/); assert.match(set.text, /Глубина:<\/b> 2 из 16/); assert.match(set.text, /08:00/); step('настройки: ниши, глубина, время автопоиска');

  await text(OWNER, '/export');
  assert.ok(last('sendDocument'), 'CSV отправлен'); step('выгрузка CSV');

  await tap(OWNER, 'n:a'); assert.match(last('editMessageText').text, /Какую нишу/);
  await tap(OWNER, 'N:a:cafe'); assert.match(last('editMessageText').text, /Все<\/b> · \d+ · Кафе/); await tap(OWNER, 'N:a:-'); step('фильтр по нише');

  console.log('\nВсё работает.');
} catch (e) {
  console.error('\n✗', e.message, '\n', e.stack.split('\n').slice(1, 4).join('\n'));
  console.error('--- последние вызовы Telegram ---\n', JSON.stringify(state.tg.slice(-4), null, 1).slice(0, 2500));
  console.error('--- лог wrangler ---\n', log.slice(-2500));
  process.exitCode = 1;
} finally {
  try { process.kill(-dev.pid, 'SIGKILL'); } catch { /* уже завершился */ }
  mock.close(); rmSync('.dev.vars', { force: true });
  setTimeout(() => process.exit(), 1500);
}
