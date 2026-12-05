/**
 * Ядро: чистая логика без сети и хранилища — её проверяют тесты.
 * Нормализация контактов, разбор сайта, склейка дублей, оценка «горячести» и текст оффера.
 */
import { NICHE, SERVICES, DAY } from './config.js';

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function sha256hex(s) { return hex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }

/* ---------- контакты ---------- */

export function normPhone(s) {
  const d = String(s || '').replace(/\D/g, '');
  if (d.length === 9) return '+998' + d;
  if (d.length === 12 && d.startsWith('998')) return '+' + d;
  return d.length >= 10 ? '+' + d : '';
}
export const phoneKey = (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 9 ? d.slice(-9) : ''; };

const IG_RE = /instagram\.com\/(?!p\/|reels?\/|explore\/|stories\/|tv\/|accounts\/|share\/|about\/|developer\/|legal\/)@?([a-z0-9._]{2,30})/i;
const TG_RE = /(?:t\.me|telegram\.me)\/(?!share\b|joinchat\b|addstickers\b|iv\b)\+?([a-z0-9_]{4,40})/i;
const FB_RE = /(?:facebook|fb)\.com\/(?!sharer|share\b|tr\b|plugins|dialog|login|help|policies|privacy|profile\.php|groups\/|events\/|watch|hashtag|l\.php)([a-z0-9.\-]{3,60})/i;

export const igHandle = (s) => { const m = IG_RE.exec(String(s || '')); return m ? m[1].replace(/\.+$/, '').toLowerCase() : ''; };
/** Принимает и ссылку, и просто «@name». */
export const bareIg = (s) => { const v = String(s || '').trim(); return /instagram\.com/i.test(v) ? igHandle(v) : (/^@?([a-z0-9._]{2,30})$/i.exec(v) || [])[1]?.toLowerCase() || ''; };
export const tgHandle = (s) => { const m = TG_RE.exec(String(s || '')); return m ? m[1].toLowerCase() : ''; };
export const fbPage = (s) => { const m = FB_RE.exec(String(s || '')); return m ? m[1].toLowerCase() : ''; };

const HUBS = /(^|\.)(taplink\.(cc|ws|at)|linktr\.ee|t\.me|telegram\.me|instagram\.com|facebook\.com|fb\.com|wa\.me|whatsapp\.com|2gis\.[a-z]+|yandex\.[a-z.]+|google\.[a-z.]+|goo\.gl|maps\.app\.goo\.gl|youtube\.com|tiktok\.com|vk\.com|ok\.ru)$/i;

/** На картах в поле «сайт» часто стоит ссылка на Instagram или Telegram. Разбираем, что это на самом деле. */
export function classifyLink(url) {
  const out = { site: '', instagram: '', telegram: '', facebook: '' };
  if (!url) return out;
  let u;
  try { u = new URL(/^https?:\/\//i.test(url) ? url : 'https://' + url); } catch { return out; }
  out.instagram = igHandle(u.href);
  out.telegram = tgHandle(u.href);
  out.facebook = fbPage(u.href);
  if (!HUBS.test(u.hostname)) out.site = u.origin + (u.pathname === '/' ? '' : u.pathname);
  return out;
}

/** Разбор главной страницы сайта: соцсети и рекламные счётчики. */
export function analyzeHtml(html) {
  const h = String(html || '');
  const title = (/<title[^>]*>([^<]{1,160})/i.exec(h) || [])[1];
  return {
    instagram: igHandle(h),
    telegram: tgHandle(h),
    facebook: fbPage(h),
    pixel: /connect\.facebook\.net\/[a-z_]+\/fbevents\.js|fbq\(\s*['"]init['"]/i.test(h),
    gtm: /googletagmanager\.com\/gtm\.js|['"]GTM-[A-Z0-9]{4,}['"]/.test(h),
    metrika: /mc\.yandex\.(ru|com)\/metrika/i.test(h),
    title: title ? title.trim().replace(/\s+/g, ' ') : '',
  };
}

/* ---------- склейка дублей ---------- */

const GENERIC = /(^|\s)(кафе|ресторан|restaurant|cafe|coffee|кофейня|салон красоты|салон|beauty|salon|studio|студия|барбершоп|barbershop|клиника|clinic|стоматология|центр|center|магазин|shop|store|отель|hotel|фитнес|fitness|клуб|club|ооо|чп|llc|mchj)(?=\s|$)/g;
export function normName(s) {
  const base = String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-яўқғҳ0-9]+/g, ' ').trim();
  let n = base, prev;
  do { prev = n; n = n.replace(GENERIC, ' ').replace(/\s+/g, ' ').trim(); } while (n !== prev);
  return n || base;
}
export function distM(a, b) {
  const R = 6371000, r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
/** Одно и то же заведение из разных карт: похожее название и рядом по координатам. */
export function sameBiz(a, b) {
  if (a.lat == null || b.lat == null || distM(a, b) > 120) return false;
  const x = normName(a.name), y = normName(b.name);
  if (!x || !y) return false;
  return x === y || (Math.min(x.length, y.length) >= 4 && (x.includes(y) || y.includes(x)));
}

/** Ключи, по которым одна и та же компания узнаётся в разных источниках. */
export function leadKeys(l) {
  const k = [];
  for (const [src, v] of Object.entries(l.src || {})) if (v && v.id) k.push(`${src}:${v.id}`);
  if (phoneKey(l.phone)) k.push('p:' + phoneKey(l.phone));
  if (l.instagram) k.push('i:' + l.instagram);
  return k;
}

/** Переводит сырой результат источника в лид. */
export function toLead(raw, niche, now) {
  const link = classifyLink(raw.link);
  const times = (raw.reviewTimes || []).filter(Boolean).sort((a, b) => a - b);
  // Все отзывы видны только если их не больше, чем источник отдаёт (у Google — 5). Тогда самый старый ≈ дата открытия.
  let openedAt = raw.createdAt || null;
  if (!openedAt && times.length && raw.reviews != null && raw.reviews <= times.length) openedAt = times[0];
  return {
    name: raw.name, niche, address: raw.address || '', lat: raw.lat ?? null, lon: raw.lon ?? null,
    phone: normPhone(raw.phone), website: link.site,
    instagram: bareIg(raw.instagram) || link.instagram,
    telegram: raw.telegram || link.telegram, facebook: raw.facebook || link.facebook,
    rating: raw.rating ?? null, reviews: raw.reviews ?? null,
    src: { [raw.src]: { id: raw.sid, url: raw.url || '' } },
    openedAt, novel: false, firstSeen: now, lastSeen: now,
    site: null, ig: null, status: 'new',
  };
}

/** Дополняет уже известный лид данными из нового источника. Ничего не затирает пустым. */
export function mergeLead(old, inc, now) {
  const l = { ...old, src: { ...old.src, ...inc.src }, lastSeen: now };
  for (const f of ['address', 'phone', 'website', 'instagram', 'telegram', 'facebook']) if (!l[f] && inc[f]) l[f] = inc[f];
  if (l.lat == null && inc.lat != null) { l.lat = inc.lat; l.lon = inc.lon; }
  if (inc.reviews != null && (l.reviews == null || inc.reviews > l.reviews)) { l.reviews = inc.reviews; if (inc.rating != null) l.rating = inc.rating; }
  if (l.rating == null && inc.rating != null) l.rating = inc.rating;
  if (inc.openedAt && (!l.openedAt || inc.openedAt < l.openedAt)) l.openedAt = inc.openedAt;
  return l;
}

/* ---------- оценка ---------- */

const days = (ms) => Math.max(0, Math.round(ms / DAY));
const plural = (n, a, b, c) => { const m = n % 100, k = n % 10; return m > 10 && m < 20 ? c : k === 1 ? a : k > 1 && k < 5 ? b : c; };
export const fmtDays = (n) => `${n} ${plural(n, 'день', 'дня', 'дней')}`;
export const money = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' сум';

/**
 * Оценка лида 0–100:
 *   свежесть (до 40) — недавно открылись или только появились на карте;
 *   потребность (до 35) — слабый Instagram, нет сайта или рекламного пикселя;
 *   потенциал (до 15) — ниша, рейтинг, живой поток;
 *   контакт (до 10) — есть, куда писать и звонить.
 */
export function score(l, now = Date.now()) {
  const why = [];
  const add = (kind, pts, text) => { why.push({ kind, pts, text }); return pts; };

  // 1. Свежесть
  let fresh = 0;
  const seen = days(now - l.firstSeen);
  if (l.openedAt && l.openedAt > now) fresh = add('fresh', 40, 'Ещё не открылись — скоро открытие');
  else if (l.openedAt) {
    const d = days(now - l.openedAt);
    if (d <= 30) fresh = add('fresh', 40, `Открылись около ${fmtDays(Math.max(d, 1))} назад`);
    else if (d <= 60) fresh = add('fresh', 34, `Открылись около ${fmtDays(d)} назад`);
    else if (d <= 120) fresh = add('fresh', 26, `Работают меньше 4 месяцев`);
    else if (d <= 240) fresh = add('fresh', 12, `Работают меньше 8 месяцев`);
  }
  if (!fresh && l.novel) {
    const few = l.reviews == null || l.reviews <= 10;
    if (seen <= 14) fresh = add('fresh', few ? 30 : 14, `Впервые появились на карте ${seen ? fmtDays(seen) + ' назад' : 'сегодня'}`);
    else if (seen <= 45) fresh = add('fresh', few ? 20 : 8, `Появились на карте ${fmtDays(seen)} назад`);
  }
  if (!fresh && l.reviews != null) {
    if (l.reviews <= 5) fresh = add('fresh', 12, l.reviews ? `Всего ${l.reviews} ${plural(l.reviews, 'отзыв', 'отзыва', 'отзывов')} — похоже, новое место` : 'Отзывов ещё нет — похоже, новое место');
    else if (l.reviews <= 15) fresh = add('fresh', 6, `Мало отзывов (${l.reviews})`);
  }

  // 2. Потребность в маркетинге
  let need = 0, igNeed = 0;
  const ig = l.ig && l.ig.ok ? l.ig : null;
  if (!l.instagram) igNeed += add('need', 16, 'Instagram не найден');
  else if (l.ig && l.ig.notBusiness) igNeed += add('need', 8, 'Instagram не бизнес-профиль: без статистики и рекламы');
  else if (ig) {
    const last = ig.lastPost ? days(now - ig.lastPost) : null;
    if (!ig.media) igNeed += add('need', 16, 'Instagram пустой — ни одного поста');
    else if (last != null && last > 30) igNeed += add('need', 14, `Не публикуют ${fmtDays(last)}`);
    else if (ig.posts30 != null && ig.posts30 < 4) igNeed += add('need', 9, `Редко публикуют: ${ig.posts30} ${plural(ig.posts30, 'пост', 'поста', 'постов')} за 30 дней`);
    if (ig.media && ig.reels === 0) igNeed += add('need', 8, 'Нет Reels среди последних публикаций');
    if (ig.followers != null && ig.followers < 1000) igNeed += add('need', 5, `Мало подписчиков: ${ig.followers}`);
    if (!igNeed) add('info', 0, `Instagram активный: ${ig.followers ?? '?'} подписчиков`);
  } else add('info', 0, 'Instagram есть — активность не проверена');
  need += Math.min(igNeed, 20);

  if (!l.website) need += add('need', 8, 'Нет сайта');
  else if (l.site && l.site.ok) {
    if (l.site.pixel) need += add('info', -6, 'На сайте стоит Meta Pixel — рекламой уже занимаются');
    else if (l.site.gtm) need += add('need', 4, 'Meta Pixel в коде сайта не виден (возможно, подключён через GTM)');
    else need += add('need', 8, 'На сайте нет Meta Pixel — таргет не настроен');
  }
  need = Math.max(0, Math.min(need, 35));

  // 3. Потенциал
  let pot = Math.round(((NICHE[l.niche] || {}).weight ?? 5) * 0.8);
  if (l.rating >= 4.5 && l.reviews >= 3) pot += add('plus', 4, `Рейтинг ${l.rating}`);
  if (l.reviews >= 30 && l.reviews < 1500) pot += add('plus', 3, `Живой поток клиентов: ${l.reviews} отзывов`);
  if (l.reviews >= 1500) pot += add('info', -15, 'Крупная сеть — решение принимает не владелец точки');
  pot = Math.min(pot, 15);

  // 4. Контакт
  let contact = 0;
  if (l.phone) contact += 6;
  if (l.telegram || l.instagram) contact += 4;
  if (!contact) add('info', 0, 'Контактов нет — идти ногами или искать вручную');

  const total = Math.max(0, Math.min(100, fresh + need + pot + contact));
  return { score: total, temp: total >= 65 ? 'hot' : total >= 40 ? 'warm' : 'cold', fresh: fresh >= 20, why, parts: { fresh, need, pot, contact } };
}

/** Что предложить: основная услуга и запасная — по слабым местам лида. */
export function pitch(l, sc) {
  const ig = l.ig && l.ig.ok ? l.ig : null;
  const last = ig && ig.lastPost ? (Date.now() - ig.lastPost) / DAY : null;
  const deadIg = !l.instagram || (ig && (!ig.media || (last != null && last > 30)));
  const ids = [];
  if (deadIg) ids.push('start', sc.fresh ? 'ai15' : 'shoot');
  else if (ig && ig.reels === 0) ids.push('shoot', 'standard');
  else if (l.website && l.site && l.site.ok && !l.site.pixel) ids.push('target', 'shoot');
  else if (sc.fresh) ids.push('shoot', 'ai15');
  else ids.push('shoot', 'target');
  return ids.map((id) => ({ id, ...SERVICES[id] }));
}

/** Первое сообщение владельцу — коротко, по делу, с конкретной причиной. */
export function offerText(l, sc, p) {
  const niche = NICHE[l.niche];
  const ig = l.ig && l.ig.ok ? l.ig : null;
  const last = ig && ig.lastPost ? days(Date.now() - ig.lastPost) : null;
  const hello = l.openedAt > Date.now()
    ? `Здравствуйте! Это агентство 911, Ташкент. Увидели, что «${l.name}» скоро открывается — поздравляем!`
    : sc.fresh
    ? `Здравствуйте! Это агентство 911, Ташкент. Увидели, что «${l.name}» недавно открылись — поздравляем!`
    : `Здравствуйте! Это агентство 911, Ташкент. Присмотрелись к «${l.name}»${l.rating >= 4.5 ? ` — у вас отличный рейтинг (${l.rating})` : ''}.`;
  let pain;
  if (!l.instagram) pain = 'Не нашли ваш Instagram — а гости сейчас в первую очередь смотрят именно его.';
  else if (ig && !ig.media) pain = 'В Instagram пока нет публикаций — люди заходят в профиль и не видят, что у вас происходит.';
  else if (last != null && last > 30) pain = `В Instagram последняя публикация была ${fmtDays(last)} назад — профиль выглядит неактивным.`;
  else if (ig && ig.reels === 0) pain = 'В профиле нет Reels — а сейчас именно они дают бесплатные охваты.';
  else if (l.website && l.site && l.site.ok && !l.site.pixel) pain = 'На сайте не настроена реклама в Instagram и Facebook — заявки оттуда вы пока не получаете.';
  else pain = 'Есть идеи, как привести к вам больше клиентов через Instagram.';
  const first = p[0];
  const offer = first.id === 'start'
    ? `Можем взять Instagram на себя: ${first.note} в месяц — ${money(first.price)}.`
    : first.id === 'target'
      ? `Настроим и ведём рекламу в Instagram и Facebook — ${money(first.price)} в месяц.`
      : `Приедем, снимем и смонтируем ролик под ключ — ${money(first.price)}. Можно начать с одного, чтобы оценить результат.`;
  return `${hello}\n\n${pain} Мы делаем контент и рекламу для ${niche ? niche.gen : 'бизнеса'} в Ташкенте.\n\n${offer}\n\nУдобно созвониться сегодня или завтра?`;
}

/** Сводка профиля Instagram из ответа Business Discovery. */
export function igSummary(bd, now = Date.now()) {
  const media = (bd.media && bd.media.data) || [];
  const ts = media.map((m) => Date.parse(m.timestamp)).filter(Boolean);
  const likes = media.map((m) => m.like_count).filter((n) => typeof n === 'number');
  return {
    ok: true, checked: now,
    followers: bd.followers_count ?? null, media: bd.media_count ?? media.length,
    lastPost: ts.length ? Math.max(...ts) : null,
    posts30: ts.filter((t) => now - t <= 30 * DAY).length,
    reels: media.filter((m) => m.media_product_type === 'REELS').length,
    avgLikes: likes.length ? Math.round(likes.reduce((a, b) => a + b, 0) / likes.length) : null,
    bio: (bd.biography || '').slice(0, 200),
  };
}

export function csv(rows) {
  const esc = (v) => { const s = v == null ? '' : String(v); return /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return '﻿' + rows.map((r) => r.map(esc).join(';')).join('\r\n');
}
