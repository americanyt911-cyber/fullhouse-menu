/**
 * Источники данных. Каждый возвращает места в одном виде:
 *   { src, sid, url, name, address, lat, lon, phone, link, instagram, telegram, rating, reviews, reviewTimes[], createdAt, closed }
 *
 * Ключи лежат в секретах воркера:
 *   GOOGLE_KEY — Google Places API (New)
 *   GIS_KEY    — 2ГИС Places API
 *   META_TOKEN + IG_USER_ID — Instagram Graph API (проверка профилей)
 * Переменные GOOGLE_API, GIS_API, META_API подменяют адреса сервисов — они нужны только тестам.
 */
import { CITY } from './config.js';
import { analyzeHtml, igSummary } from './core.js';

export const sourcesOn = (env) => ({ google: !!env.GOOGLE_KEY, gis: !!env.GIS_KEY, meta: !!(env.META_TOKEN && env.IG_USER_ID) });

const fail = (msg, extra) => Object.assign(new Error(msg), extra);
async function getJson(url, init, label) {
  let r;
  try { r = await fetch(url, { ...init, signal: AbortSignal.timeout(15000) }); } catch (e) { throw fail(`${label}: нет ответа (${e.name})`); }
  let j = null;
  try { j = await r.json(); } catch { /* не JSON */ }
  return { r, j };
}

/* ---------- Google Places API (New): Text Search ---------- */

const G_MASK = ['places.id', 'places.displayName', 'places.formattedAddress', 'places.location', 'places.rating', 'places.userRatingCount',
  'places.websiteUri', 'places.nationalPhoneNumber', 'places.googleMapsUri', 'places.businessStatus', 'nextPageToken'];

/**
 * opts.reviews — запрашивать отзывы (по датам отзывов видно новые места; тариф дороже);
 * opts.future  — искать и те, что ещё не открылись (поле появилось в API в 2026 году; если ключ его не принимает, вызывающий повторит без него).
 */
export async function googleSearch(env, { query, cell, pageToken, reviews, future }) {
  const mask = [...G_MASK, ...(reviews ? ['places.reviews'] : []), ...(future ? ['places.openingDate'] : [])];
  const body = {
    textQuery: `${query} ${CITY.name}`, languageCode: 'ru', regionCode: CITY.region, pageSize: 20, rankPreference: 'DISTANCE',
    locationBias: { circle: { center: { latitude: cell.lat, longitude: cell.lon }, radius: cell.radius } },
    ...(future ? { includeFutureOpeningBusinesses: true } : {}), ...(pageToken ? { pageToken } : {}),
  };
  const { r, j } = await getJson(`${env.GOOGLE_API || 'https://places.googleapis.com'}/v1/places:searchText`, {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': env.GOOGLE_KEY, 'X-Goog-FieldMask': mask.join(',') },
  }, 'Google');
  if (!r.ok) {
    const msg = (j && j.error && j.error.message) || `HTTP ${r.status}`;
    throw fail(`Google: ${msg}`.slice(0, 300), { status: r.status, fatal: r.status === 401 || r.status === 403 || r.status === 429, badField: r.status === 400 && !!future });
  }
  const items = ((j && j.places) || []).map((p) => {
    const od = p.openingDate;
    return {
      src: 'google', sid: p.id, url: p.googleMapsUri || '', name: (p.displayName && p.displayName.text) || '', address: p.formattedAddress || '',
      lat: p.location ? p.location.latitude : null, lon: p.location ? p.location.longitude : null,
      phone: p.nationalPhoneNumber || '', link: p.websiteUri || '',
      rating: p.rating ?? null, reviews: p.userRatingCount ?? 0, // поле не приходит, когда отзывов нет
      reviewTimes: (p.reviews || []).map((x) => Date.parse(x.publishTime)).filter(Boolean),
      createdAt: p.businessStatus === 'FUTURE_OPENING' ? (od && od.year ? Date.UTC(od.year, (od.month || 1) - 1, od.day || 1) : Date.now() + 14 * 86400000) : null,
      closed: p.businessStatus === 'CLOSED_PERMANENTLY' || p.businessStatus === 'CLOSED_TEMPORARILY',
    };
  }).filter((x) => x.sid && x.name);
  return { items, next: (j && j.nextPageToken) || '' };
}

/* ---------- 2ГИС Places API ---------- */

export async function gisSearch(env, { query, cell, page = 1 }) {
  const u = new URL(`${env.GIS_API || 'https://catalog.api.2gis.com'}/3.0/items`);
  u.search = new URLSearchParams({
    q: query, point: `${cell.lon},${cell.lat}`, radius: String(cell.radius), sort: 'distance', type: 'branch',
    page: String(page), page_size: String(env.GIS_PAGE_SIZE || 10), locale: 'ru_UZ',
    fields: 'items.point,items.reviews,items.contact_groups,items.dates,items.rubrics', key: env.GIS_KEY,
  });
  const { r, j } = await getJson(u, {}, '2ГИС');
  const code = j && j.meta ? j.meta.code : r.status;
  if (code === 404) return { items: [], next: '' }; // у 2ГИС «ничего не найдено» — это 404
  if (code !== 200) {
    const msg = (j && j.meta && j.meta.error && j.meta.error.message) || `HTTP ${r.status}`;
    throw fail(`2ГИС: ${msg}`.slice(0, 300), { status: code, fatal: code === 401 || code === 403 || code === 429 });
  }
  const res = j.result || {};
  const items = (res.items || []).map((it) => {
    const c = {};
    for (const g of it.contact_groups || []) for (const x of g.contacts || []) if (!c[x.type]) c[x.type] = x.url || x.value || x.text || '';
    const dates = it.dates || {};
    const created = Object.entries(dates).filter(([k, v]) => !/updated|deleted/.test(k) && typeof v === 'string').map(([, v]) => Date.parse(v)).filter(Boolean).sort((a, b) => a - b)[0];
    const rv = it.reviews || {};
    const id = String(it.id || '');
    return {
      src: 'gis', sid: id.split('_')[0], url: id ? `https://2gis.uz/tashkent/firm/${id.split('_')[0]}` : '',
      name: it.name || '', address: it.address_name || it.full_address_name || '',
      lat: it.point ? it.point.lat : null, lon: it.point ? it.point.lon : null,
      phone: c.phone || '', link: c.website || '', instagram: c.instagram || '', telegram: (c.telegram || '').replace(/^.*t\.me\//i, '').replace(/^@/, ''),
      rating: rv.general_rating ?? rv.org_rating ?? null, reviews: rv.general_review_count ?? rv.org_review_count ?? null,
      reviewTimes: [], createdAt: created || null, closed: false,
    };
  }).filter((x) => x.sid && x.name);
  const size = Number(env.GIS_PAGE_SIZE || 10);
  return { items, next: (res.total || 0) > page * size ? String(page + 1) : '' };
}

/* ---------- сайт компании ---------- */

export async function siteCheck(url) {
  try {
    const r = await fetch(url, {
      redirect: 'follow', signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LeadRadar/1.0)', Accept: 'text/html' },
    });
    if (!r.ok) return { ok: false, checked: Date.now(), err: `HTTP ${r.status}` };
    // Читаем не больше 250 КБ: счётчики и ссылки на соцсети лежат в начале и в подвале, а тяжёлые страницы целиком не нужны.
    const reader = r.body.getReader(), dec = new TextDecoder();
    let html = '';
    while (html.length < 250000) { const { done, value } = await reader.read(); if (done) break; html += dec.decode(value, { stream: true }); }
    reader.cancel().catch(() => {});
    return { ok: true, checked: Date.now(), ...analyzeHtml(html) };
  } catch (e) {
    return { ok: false, checked: Date.now(), err: e.name === 'TimeoutError' ? 'сайт не отвечает' : 'сайт недоступен' };
  }
}

/* ---------- Instagram: Business Discovery ---------- */

const graph = (env) => `${env.META_API || 'https://graph.facebook.com'}/${env.META_API_VERSION || 'v24.0'}`;
const IG_FULL = 'username,name,biography,followers_count,media_count,media.limit(12){timestamp,media_type,media_product_type,like_count,comments_count,permalink}';
const IG_MIN = 'followers_count,media_count,media.limit(12){timestamp,like_count,comments_count,permalink}';

export async function igDiscover(env, handle, fields = IG_FULL) {
  const u = `${graph(env)}/${env.IG_USER_ID}?fields=${encodeURIComponent(`business_discovery.username(${handle}){${fields}}`)}&access_token=${encodeURIComponent(env.META_TOKEN)}`;
  const { r, j } = await getJson(u, {}, 'Instagram');
  if (j && j.business_discovery) return igSummary(j.business_discovery);
  const e = (j && j.error) || {};
  // 110/2207013 — профиля нет или он не «профессиональный»: для нас это тоже сигнал.
  if (e.code === 110 || e.error_subcode === 2207013) return { ok: false, notBusiness: true, checked: Date.now() };
  if (e.code === 100 && fields === IG_FULL) return igDiscover(env, handle, IG_MIN); // поле не поддерживается — берём минимум
  throw fail(`Instagram: ${e.message || 'HTTP ' + r.status}`.slice(0, 300), { status: r.status, fatal: e.code === 190 || e.code === 4 || e.code === 17 || e.code === 10 || e.code === 200 });
}

/* ---------- проверка ключей ---------- */

export async function probe(env) {
  const on = sourcesOn(env), out = {};
  const run = async (name, fn) => {
    if (!on[name]) { out[name] = { on: false, ok: false, msg: 'ключ не задан' }; return; }
    try { out[name] = { on: true, ok: true, msg: await fn() }; } catch (e) { out[name] = { on: true, ok: false, msg: e.message }; }
  };
  await Promise.all([
    run('google', async () => {
      const { r, j } = await getJson(`${env.GOOGLE_API || 'https://places.googleapis.com'}/v1/places:searchText`, {
        method: 'POST', body: JSON.stringify({ textQuery: `кафе ${CITY.name}`, pageSize: 1 }),
        headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': env.GOOGLE_KEY, 'X-Goog-FieldMask': 'places.id' },
      }, 'Google');
      if (!r.ok) throw fail((j && j.error && j.error.message) || `HTTP ${r.status}`);
      return 'работает';
    }),
    run('gis', async () => { const x = await gisSearch({ ...env, GIS_PAGE_SIZE: 1 }, { query: 'кафе', cell: { lat: CITY.lat, lon: CITY.lon, radius: 2000 } }); return x.items.length ? 'работает' : 'ключ принят, но выдача пустая'; }),
    run('meta', async () => {
      const { r, j } = await getJson(`${graph(env)}/${env.IG_USER_ID}?fields=username&access_token=${encodeURIComponent(env.META_TOKEN)}`, {}, 'Instagram');
      if (!r.ok || !j || !j.username) throw fail((j && j.error && j.error.message) || `HTTP ${r.status}`);
      return `работает, аккаунт @${j.username}`;
    }),
  ]);
  return out;
}
