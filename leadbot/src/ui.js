/**
 * Экраны бота: текст сообщения и кнопки под ним. Сети и хранилища здесь нет — только вёрстка.
 * Данные кнопок (callback_data) короткие, потому что Telegram даёт на них 64 байта:
 *   m — меню · L:<вкладка>:<страница> — список · c:<вкладка>:<номер> — карточка
 *   s:<id>:<статус>:<вкладка>:<номер> — сменить статус · o:<id> — текст оффера
 *   n:<вкладка> — выбор ниши · N:<вкладка>:<ниша> — применить · sc:<0|1> — поиск
 *   st, sn, tn:<ниша>, sd:<±1>, sa, sh:<±1>, sr, pr, tm, tr:<id>, ex — настройки
 */
import { NICHES, NICHE, GRID, PAGES } from './config.js';
import { money } from './core.js';

export const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
export const PER_PAGE = 6;
export const TABS = { h: { title: 'Горячие', icon: '🔥' }, f: { title: 'Свежие', icon: '🆕' }, a: { title: 'Все', icon: '📋' }, w: { title: 'В работе', icon: '💼' } };
export const STATUS = { n: 'new', c: 'contacted', d: 'deal', r: 'reject' };
const STATUS_TITLE = { new: 'новый', contacted: '✅ связались', deal: '🤝 в работе', reject: '🚫 не подходит' };
const TEMP = { hot: '🔥 горячий', warm: '🌤 тёплый', cold: '❄️ холодный' };
const KIND = { fresh: '🆕', need: '❗', plus: '➕', info: 'ℹ️' };

const btn = (text, data) => ({ text, callback_data: data });
const link = (text, url) => ({ text, url });
const bar = (v, max, n = 10) => { const k = max ? Math.max(0, Math.min(n, Math.round((v / max) * n))) : 0; return '▰'.repeat(k) + '▱'.repeat(n - k); };
const httpUrl = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) && x.hostname.includes('.') ? x.href : ''; } catch { return ''; } };
const localTime = (ms, offset) => { const d = new Date(ms + offset * 3600000).toISOString(); return `${d.slice(8, 10)}.${d.slice(5, 7)} ${d.slice(11, 16)}`; };

export function menu(stats, scan, utcOffset) {
  let text = `<b>911 · Lead Radar</b>\nТашкент · в базе ${stats.total} компаний\n\n🔥 Горячих: <b>${stats.hot}</b>\n🆕 Свежих: <b>${stats.fresh}</b>\n💼 В работе: <b>${stats.work}</b>\n\n`;
  if (!scan) text += 'Поиск ещё не запускали. Нажмите «Запустить поиск».';
  else if (scan.running) text += '📡 Поиск идёт прямо сейчас.';
  else if (scan.stalled) text += 'Прошлый поиск прервался — запустите заново.';
  else text += `Последний поиск: ${localTime(scan.startedAt, utcOffset)} · новых компаний ${scan.added}, горячих ${scan.hot ?? 0}`;
  return {
    text,
    keyboard: [
      [btn(`🔥 Горячие · ${stats.hot}`, 'L:h:0'), btn(`🆕 Свежие · ${stats.fresh}`, 'L:f:0')],
      [btn('📋 Все лиды', 'L:a:0'), btn(`💼 В работе · ${stats.work}`, 'L:w:0')],
      [btn('📡 Запустить поиск', 'sc:0'), btn('🏙 Весь город', 'sc:1')],
      [btn('⚙️ Настройки', 'st'), btn('📥 Выгрузить CSV', 'ex')],
    ],
  };
}

export function list(tab, page, leads, total, niche) {
  const t = TABS[tab], pages = Math.max(1, Math.ceil(total / PER_PAGE));
  let text = `${t.icon} <b>${t.title}</b> · ${total}${niche ? ` · ${esc(NICHE[niche].title)}` : ''}\n\n`;
  if (!leads.length) text += tab === 'w' ? 'Пока никого не взяли в работу.' : 'Здесь пусто. Запустите поиск или выберите другую нишу.';
  text += leads.map((l, i) => {
    const why = l.why.filter((w) => w.pts > 0).slice(0, 2).map((w) => w.text).join(' · ');
    return `<b>${i + 1}. ${esc(l.name)}</b>\n${l.score}/100 · ${esc(l.nicheTitle)}${why ? `\n<i>${esc(why)}</i>` : ''}`;
  }).join('\n\n');
  const keyboard = [];
  const nums = leads.map((_, i) => btn(String(i + 1), `c:${tab}:${page * PER_PAGE + i}`));
  if (nums.length) keyboard.push(nums);
  if (pages > 1) keyboard.push([btn(page > 0 ? '◀️' : '·', page > 0 ? `L:${tab}:${page - 1}` : 'x'), btn(`${page + 1} / ${pages}`, 'x'), btn(page < pages - 1 ? '▶️' : '·', page < pages - 1 ? `L:${tab}:${page + 1}` : 'x')]);
  keyboard.push([btn(niche ? `🎯 ${NICHE[niche].title}` : '🎯 Все ниши', `n:${tab}`), btn('🏠 Меню', 'm')]);
  return { text, keyboard };
}

/** Карточка лида. idx — место в списке вкладки, next — куда ведёт «вперёд». */
export function card(l, tab, idx, total, next) {
  const lines = [`${TEMP[l.temp]} · <b>${l.score}</b>/100 · ${esc(l.nicheTitle)}`, bar(l.score, 100, 12), '', `<b>${esc(l.name)}</b>`];
  if (l.address) lines.push(`📍 ${esc(l.address)}`);
  if (l.rating != null || l.reviews != null) lines.push(`⭐ ${l.rating ?? '—'} · отзывов: ${l.reviews ?? '—'}`);
  if (l.phone) lines.push(`📞 ${esc(l.phone)}`);
  lines.push('', '<b>Почему стоит написать</b>', ...l.why.map((w) => `${KIND[w.kind] || '•'} ${esc(w.text)}`));
  if (l.ig && l.ig.ok) {
    lines.push('', `<b>Instagram @${esc(l.instagram)}</b>`,
      `Подписчиков: ${l.ig.followers ?? '—'} · постов за 30 дней: ${l.ig.posts30 ?? '—'}${l.ig.reels != null ? ` · Reels среди последних: ${l.ig.reels}` : ''}`);
  }
  lines.push('', '<b>Что предложить</b>', ...l.pitch.map((p, i) => `${i + 1}. ${esc(p.name)} — ${money(p.price)} ${p.unit}${p.note ? ` (${p.note})` : ''}`));
  lines.push('', `Статус: ${STATUS_TITLE[l.status]}${l.statusBy && l.status !== 'new' ? ` · ${esc(l.statusBy)}` : ''}`);

  const links = [];
  if (l.instagram) links.push(link('Instagram', `https://instagram.com/${l.instagram}`));
  if (l.telegram) links.push(link('Telegram', `https://t.me/${l.telegram}`));
  if (httpUrl(l.website)) links.push(link('Сайт', httpUrl(l.website)));
  const map = httpUrl(Object.values(l.src || {}).map((s) => s.url).find(Boolean));
  if (map) links.push(link('Карта', map));
  const st = (code) => `s:${l.id}:${code}:${tab}:${idx}`;
  const keyboard = [];
  if (links.length) keyboard.push(links);
  keyboard.push([btn('✍️ Текст оффера', `o:${l.id}`), link('📣 Их реклама', `https://www.facebook.com/ads/library/?active_status=all&ad_type=all&country=UZ&q=${encodeURIComponent(l.name)}&search_type=keyword_unordered&media_type=all`)]);
  keyboard.push(l.status === 'new'
    ? [btn('✅ Связались', st('c')), btn('🤝 В работу', st('d')), btn('🚫 Мимо', st('r'))]
    : [btn('↩️ Вернуть в новые', st('n')), ...(l.status === 'contacted' ? [btn('🤝 В работу', st('d'))] : [])]);
  keyboard.push([btn(idx > 0 ? '◀️' : '·', idx > 0 ? `c:${tab}:${idx - 1}` : 'x'), btn(`${Math.min(idx + 1, total)} / ${total}`, 'x'), btn(next < total ? '▶️' : '·', next < total ? `c:${tab}:${next}` : 'x')]);
  keyboard.push([btn('📋 К списку', `L:${tab}:${Math.floor(idx / PER_PAGE)}`), btn('🏠 Меню', 'm')]);
  return { text: lines.join('\n'), keyboard };
}

export function offer(l) {
  const links = [];
  if (l.telegram) links.push(link('Открыть Telegram', `https://t.me/${l.telegram}`));
  if (l.instagram) links.push(link('Открыть Instagram', `https://instagram.com/${l.instagram}`));
  return { text: `✍️ Первое сообщение для «${esc(l.name)}». Нажмите на текст — он скопируется.\n\n<pre>${esc(l.offer)}</pre>`, keyboard: links.length ? [links] : [] };
}

export function nichePicker(tab, current, counts) {
  const rows = [[btn(`${current ? '' : '● '}Все ниши`, `N:${tab}:-`)]];
  const have = NICHES.filter((n) => counts[n.id]);
  for (let i = 0; i < have.length; i += 2) rows.push(have.slice(i, i + 2).map((n) => btn(`${current === n.id ? '● ' : ''}${n.title} · ${counts[n.id]}`, `N:${tab}:${n.id}`)));
  rows.push([btn('◀️ Назад', `L:${tab}:0`)]);
  return { text: '🎯 <b>Какую нишу показать?</b>', keyboard: rows };
}

const FRAMES = ['◜', '◝', '◞', '◟'];
export function progress(scan) {
  const row = (title, k) => `${title}\n${bar(scan.done[k], scan.total[k])} ${scan.done[k]}${scan.total[k] ? ' / ' + scan.total[k] : ''}`;
  const order = ['search', 'site', 'ig'], at = order.indexOf(scan.phase);
  const mark = (i) => (scan.finishedAt || i < at ? '✅' : i === at ? '⏳' : '▫️');
  const head = scan.finishedAt ? '✅ <b>Поиск завершён</b>' : `📡 <b>Идёт поиск</b> ${FRAMES[(scan.frame || 0) % 4]}`;
  return {
    text: `${head}${scan.full ? ' · весь город' : ''}\n\n${mark(0)} ${row('Карты', 'search')}\n\n${mark(1)} ${row('Сайты компаний', 'site')}\n\n${mark(2)} ${row('Instagram', 'ig')}\n\nПроверено мест: <b>${scan.found}</b> · новых в базе: <b>${scan.added}</b>`,
    keyboard: scan.finishedAt ? [[btn('🔥 Смотреть горячих', 'L:h:0'), btn('🏠 Меню', 'm')]] : [],
  };
}

export function settings(s, on, owner) {
  const srcN = (on.google ? 1 : 0) + (on.gis ? 1 : 0);
  const perScan = s.niches.length * s.depth * ((on.google ? PAGES.google : 0) + (on.gis ? PAGES.gis : 0));
  const mark = (b) => (b ? '✅ подключён' : '▫️ нет ключа');
  const text = `⚙️ <b>Настройки</b>\n\n<b>Источники</b>\nGoogle Карты: ${mark(on.google)}\n2ГИС: ${mark(on.gis)}\nInstagram (проверка профилей): ${mark(on.meta)}\n\n` +
    `<b>Ниши:</b> ${s.niches.map((id) => NICHE[id].title).join(', ') || 'не выбраны'}\n\n` +
    `<b>Глубина:</b> ${s.depth} из ${GRID.length} районов за один поиск. Весь город обходится за ${Math.ceil(GRID.length / s.depth)} дн.\n` +
    (srcN ? `Это до ${perScan} запросов к картам за поиск, около ${perScan * 30} в месяц${on.google ? ' (у Google бесплатно первые 1000)' : ''}.\n\n` : '\n') +
    `<b>Автопоиск:</b> ${s.auto ? `каждый день в ${String(s.hour).padStart(2, '0')}:00 по Ташкенту` : 'выключен'}\n` +
    `<b>Отзывы Google:</b> ${s.googleReviews ? 'запрашиваем — точнее видно новые места' : 'не запрашиваем — дешевле, но новые места видно хуже'}`;
  const keyboard = [
    [btn('🎯 Выбрать ниши', 'sn')],
    [btn('➖', 'sd:-1'), btn(`Глубина: ${s.depth}`, 'x'), btn('➕', 'sd:1')],
    [btn(s.auto ? '🟢 Автопоиск включён' : '⚪️ Автопоиск выключен', 'sa')],
    ...(s.auto ? [[btn('➖', 'sh:-1'), btn(`Время: ${String(s.hour).padStart(2, '0')}:00`, 'x'), btn('➕', 'sh:1')]] : []),
    [btn(s.googleReviews ? '🟢 Отзывы Google' : '⚪️ Отзывы Google', 'sr')],
    [btn('🔌 Проверить ключи', 'pr'), ...(owner ? [btn('👥 Команда', 'tm')] : [])],
    [btn('🏠 Меню', 'm')],
  ];
  return { text, keyboard };
}

export function nicheSettings(s) {
  const rows = [];
  for (let i = 0; i < NICHES.length; i += 2) rows.push(NICHES.slice(i, i + 2).map((n) => btn(`${s.niches.includes(n.id) ? '✅' : '▫️'} ${n.title}`, `tn:${n.id}`)));
  rows.push([btn('◀️ Готово', 'st')]);
  return { text: `🎯 <b>Ниши для поиска</b>\n\nОтмечено: ${s.niches.length}. Чем больше ниш, тем больше запросов к картам.`, keyboard: rows };
}

export function probe(res) {
  const line = (title, r) => `${r.ok ? '✅' : r.on ? '❌' : '▫️'} <b>${title}:</b> ${esc(r.msg)}`;
  return { text: `🔌 <b>Проверка ключей</b>\n\n${line('Google Карты', res.google)}\n${line('2ГИС', res.gis)}\n${line('Instagram', res.meta)}`, keyboard: [[btn('◀️ Назад', 'st')]] };
}

export function team(access) {
  const members = Object.entries(access.team), pending = Object.entries(access.pending);
  let text = '👥 <b>Команда</b>\n\n' + (members.length ? members.map(([, name]) => `• ${esc(name)}`).join('\n') : 'Пока только вы.');
  text += '\n\nЧтобы добавить человека, пусть он напишет боту /start — вам придёт запрос.';
  const keyboard = [
    ...pending.map(([id, name]) => [btn(`Дать доступ: ${name}`.slice(0, 40), `ok:${id}`), btn('Отказать', `no:${id}`)]),
    ...members.map(([id, name]) => [btn(`Убрать: ${name}`.slice(0, 40), `tr:${id}`)]),
    [btn('◀️ Назад', 'st')],
  ];
  return { text, keyboard };
}

export function digest(scan, top) {
  let text = `🔔 <b>Поиск завершён</b>\nПроверено мест: ${scan.found} · новых в базе: ${scan.added} · горячих среди новых: ${scan.hot}`;
  if (top.length) text += '\n\n' + top.map((l, i) => {
    const why = l.why.filter((w) => w.pts > 0).slice(0, 2).map((w) => w.text).join(' · ');
    return `<b>${i + 1}. ${esc(l.name)}</b> — ${esc(l.nicheTitle)} · ${l.score}/100\n<i>${esc(why)}</i>${l.phone ? `\n📞 ${esc(l.phone)}` : ''}`;
  }).join('\n\n');
  else text += '\n\nГорячих пока нет. Добавьте ниши или запустите обход всего города.';
  if (scan.errors.length) text += `\n\n⚠️ <b>Ошибки источников</b>\n${scan.errors.slice(0, 3).map(esc).join('\n')}`;
  return { text, keyboard: [[btn('🔥 Смотреть горячих', 'L:h:0'), btn('🏠 Меню', 'm')]] };
}
