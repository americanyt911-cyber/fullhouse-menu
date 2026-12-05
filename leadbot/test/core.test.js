import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../src/core.js';
import * as ui from '../src/ui.js';
import { DAY } from '../src/config.js';

const NOW = Date.UTC(2026, 11, 5);
const base = (o = {}) => ({ name: 'Тест', niche: 'cafe', address: '', lat: 41.3, lon: 69.24, phone: '', website: '', instagram: '', telegram: '', facebook: '', rating: null, reviews: null, src: { google: { id: 'g1', url: 'https://maps.google.com/?cid=1' } }, openedAt: null, novel: false, firstSeen: NOW, lastSeen: NOW, site: null, ig: null, status: 'new', ...o });

test('телефон приводится к виду +998', () => {
  assert.equal(core.normPhone('90 123 45 67'), '+998901234567');
  assert.equal(core.normPhone('+998 (90) 123-45-67'), '+998901234567');
  assert.equal(core.normPhone('123'), '');
  assert.equal(core.phoneKey('+998901234567'), '901234567');
});

test('ссылка в поле «сайт» разбирается: Instagram и Telegram — не сайт', () => {
  assert.deepEqual(core.classifyLink('https://www.instagram.com/plov.center/?hl=ru'), { site: '', instagram: 'plov.center', telegram: '', facebook: '' });
  assert.equal(core.classifyLink('https://t.me/plovcenter').telegram, 'plovcenter');
  assert.equal(core.classifyLink('https://taplink.cc/plov').site, '');
  assert.equal(core.classifyLink('plov.uz').site, 'https://plov.uz');
  assert.equal(core.classifyLink('https://instagram.com/p/Cabc123/').instagram, '');
  assert.equal(core.bareIg('@Plov.Center'), 'plov.center');
});

test('разбор сайта: соцсети и пиксель', () => {
  const a = core.analyzeHtml('<title> Plov </title><a href="https://instagram.com/plov_uz">ig</a><script>fbq("init","1")</script><a href="https://t.me/plovuz">');
  assert.equal(a.instagram, 'plov_uz'); assert.equal(a.telegram, 'plovuz'); assert.equal(a.pixel, true); assert.equal(a.title, 'Plov');
  const b = core.analyzeHtml('<script src="https://www.googletagmanager.com/gtm.js?id=GTM-ABCD"></script>');
  assert.equal(b.pixel, false); assert.equal(b.gtm, true);
});

test('дубли из разных карт склеиваются по названию и координатам', () => {
  assert.ok(core.sameBiz({ name: 'Кафе «Чинара»', lat: 41.3, lon: 69.24 }, { name: 'Chinara', lat: 41.3, lon: 69.24 }) === false);
  assert.ok(core.sameBiz({ name: 'Кафе «Чинара»', lat: 41.3, lon: 69.24 }, { name: 'Чинара', lat: 41.3003, lon: 69.2402 }));
  assert.ok(!core.sameBiz({ name: 'Чинара', lat: 41.3, lon: 69.24 }, { name: 'Чинара', lat: 41.31, lon: 69.24 }));
  assert.ok(!core.sameBiz({ name: 'Кафе', lat: 41.3, lon: 69.24 }, { name: 'Ресторан', lat: 41.3, lon: 69.24 }));
});

test('дата открытия берётся из отзывов, только когда видны все отзывы', () => {
  const few = core.toLead({ src: 'google', sid: 'a', name: 'A', reviews: 3, reviewTimes: [NOW - 20 * DAY, NOW - 5 * DAY, NOW - 9 * DAY] }, 'cafe', NOW);
  assert.equal(few.openedAt, NOW - 20 * DAY);
  const many = core.toLead({ src: 'google', sid: 'b', name: 'B', reviews: 240, reviewTimes: [NOW - 20 * DAY, NOW - 5 * DAY] }, 'cafe', NOW);
  assert.equal(many.openedAt, null);
});

test('новое место без Instagram и сайта — горячее', () => {
  const sc = core.score(base({ openedAt: NOW - 12 * DAY, phone: '+998901234567', rating: 4.8, reviews: 4 }), NOW);
  assert.equal(sc.temp, 'hot'); assert.ok(sc.fresh); assert.ok(sc.score >= 75, String(sc.score));
  assert.match(sc.why[0].text, /Открылись около 12 дней назад/);
});

test('старое место с активным Instagram и пикселем — холодное', () => {
  const sc = core.score(base({ reviews: 400, rating: 4.2, website: 'https://x.uz', instagram: 'x', phone: '+998901234567',
    site: { ok: true, pixel: true }, ig: { ok: true, followers: 20000, media: 300, lastPost: NOW - 2 * DAY, posts30: 14, reels: 6 } }), NOW);
  assert.equal(sc.temp, 'cold'); assert.ok(!sc.fresh);
});

test('заброшенный Instagram без Reels добавляет потребность, но не больше потолка', () => {
  const sc = core.score(base({ instagram: 'x', ig: { ok: true, followers: 300, media: 12, lastPost: NOW - 70 * DAY, posts30: 0, reels: 0 } }), NOW);
  assert.ok(sc.parts.need <= 35);
  assert.ok(sc.why.some((w) => /Не публикуют 70 дней/.test(w.text)));
  assert.ok(sc.why.some((w) => /Нет Reels/.test(w.text)));
});

test('свежесть остывает со временем', () => {
  const l = base({ openedAt: NOW - 10 * DAY });
  assert.ok(core.score(l, NOW).parts.fresh > core.score(l, NOW + 100 * DAY).parts.fresh);
  assert.equal(core.score(l, NOW + 400 * DAY).parts.fresh, 0);
});

test('ещё не открывшееся место — максимум свежести', () => {
  const sc = core.score(base({ openedAt: NOW + 10 * DAY }), NOW);
  assert.equal(sc.parts.fresh, 40);
});

test('что предложить: нет Instagram → пакет «Старт», нет пикселя → таргет', () => {
  const a = base({ openedAt: NOW - 10 * DAY });
  assert.equal(core.pitch(a, core.score(a, NOW))[0].id, 'start');
  const b = base({ instagram: 'x', website: 'https://x.uz', site: { ok: true, pixel: false }, ig: { ok: true, followers: 5000, media: 90, lastPost: Date.now() - DAY, posts30: 10, reels: 5 } });
  assert.equal(core.pitch(b, core.score(b))[0].id, 'target');
  const text = core.offerText(a, core.score(a, NOW), core.pitch(a, core.score(a, NOW)));
  assert.match(text, /недавно открылись/); assert.match(text, /2 900 000 сум/);
});

test('слияние не затирает данные пустыми и берёт более раннюю дату', () => {
  const m = core.mergeLead(base({ phone: '+998901234567', openedAt: NOW - 5 * DAY }), { ...base({ instagram: 'x', openedAt: NOW - 30 * DAY, reviews: 12, rating: 4.5 }), src: { gis: { id: '7', url: '' } } }, NOW);
  assert.equal(m.phone, '+998901234567'); assert.equal(m.instagram, 'x'); assert.equal(m.openedAt, NOW - 30 * DAY);
  assert.deepEqual(Object.keys(m.src), ['google', 'gis']);
  assert.deepEqual(core.leadKeys(m), ['google:g1', 'gis:7', 'p:901234567', 'i:x']);
});

test('кнопки бота укладываются в 64 байта, а ссылки — только http(s)', () => {
  const l = base({ id: 123456, instagram: 'x', telegram: 'xbot', website: 'javascript:alert(1)', phone: '+998901234567', openedAt: Date.now() - 3 * DAY });
  const sc = core.score(l), p = core.pitch(l, sc);
  const c = ui.card({ ...l, nicheTitle: 'Кафе', score: sc.score, temp: sc.temp, why: sc.why, pitch: p, offer: 'o' }, 'h', 4999, 5000, 5000);
  for (const b of c.keyboard.flat()) {
    if (b.callback_data) assert.ok(new TextEncoder().encode(b.callback_data).length <= 64, b.callback_data);
    if (b.url) assert.match(b.url, /^https:\/\//);
  }
  assert.ok(!c.keyboard.flat().some((b) => b.text === 'Сайт'));
  assert.ok(c.text.length < 4096);
});

test('CSV: разделители и кавычки экранируются', () => {
  assert.equal(core.csv([['a;b', 'c"d', 5]]), '﻿"a;b";"c""d";5');
});
