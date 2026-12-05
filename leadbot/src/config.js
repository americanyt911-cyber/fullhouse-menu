/**
 * Настройки поиска: город, сетка районов, ниши и услуги агентства.
 * Услуги и цены взяты с сайта agency911.netlify.app — при изменении прайса поправить здесь.
 */

export const CITY = { name: 'Ташкент', lat: 41.2995, lon: 69.2401, utcOffset: 5, region: 'UZ' };

/**
 * Город разбит на 16 районов (сетка 4×4, шаг около 5 км). Карты отдают максимум 60 мест на запрос,
 * поэтому ищем «ближайшие к центру района» и за несколько сканов обходим весь город по кругу.
 */
export const GRID = (() => {
  const cells = [];
  for (const dy of [-1.5, -0.5, 0.5, 1.5]) for (const dx of [-1.5, -0.5, 0.5, 1.5]) {
    cells.push({ id: `${dy + 1.5}${dx + 1.5}`, lat: +(CITY.lat + dy * 0.045).toFixed(4), lon: +(CITY.lon + dx * 0.06).toFixed(4), radius: 3600, d: dy * dy + dx * dx });
  }
  return cells.sort((a, b) => a.d - b.d).map(({ d, ...c }) => c); // сначала центральные районы
})();
export const PAGES = { google: 3, gis: 2 }; // страниц выдачи на район

/** Ниши. weight — насколько нише нужен визуальный контент и реклама (0–10). */
export const NICHES = [
  { id: 'restaurant', title: 'Рестораны', query: 'ресторан', gen: 'ресторанов', weight: 10, on: true },
  { id: 'cafe', title: 'Кафе', query: 'кафе', gen: 'кафе', weight: 9, on: true },
  { id: 'coffee', title: 'Кофейни', query: 'кофейня', gen: 'кофеен', weight: 9, on: true },
  { id: 'beauty', title: 'Салоны красоты', query: 'салон красоты', gen: 'салонов красоты', weight: 10, on: true },
  { id: 'barber', title: 'Барбершопы', query: 'барбершоп', gen: 'барбершопов', weight: 8, on: true },
  { id: 'dental', title: 'Стоматологии', query: 'стоматология', gen: 'стоматологий', weight: 9, on: true },
  { id: 'cosmo', title: 'Косметология', query: 'косметология', gen: 'косметологических клиник', weight: 9, on: true },
  { id: 'fitness', title: 'Фитнес', query: 'фитнес клуб', gen: 'фитнес-клубов', weight: 8, on: true },
  { id: 'clothes', title: 'Одежда', query: 'магазин одежды', gen: 'магазинов одежды', weight: 7, on: false },
  { id: 'flowers', title: 'Цветы', query: 'цветочный магазин', gen: 'цветочных магазинов', weight: 7, on: false },
  { id: 'edu', title: 'Учебные центры', query: 'учебный центр', gen: 'учебных центров', weight: 7, on: false },
  { id: 'kids', title: 'Детские центры', query: 'детский центр', gen: 'детских центров', weight: 7, on: false },
  { id: 'hotel', title: 'Отели', query: 'отель', gen: 'отелей', weight: 6, on: false },
  { id: 'auto', title: 'Авто', query: 'детейлинг', gen: 'автосервисов', weight: 6, on: false },
  { id: 'furniture', title: 'Мебель', query: 'мебельный салон', gen: 'мебельных салонов', weight: 6, on: false },
];
export const NICHE = Object.fromEntries(NICHES.map((n) => [n.id, n]));

/** Услуги агентства 911 (сум). */
export const SERVICES = {
  shoot: { name: 'Reels с выездом', price: 550000, unit: 'за ролик' },
  edit: { name: 'Монтаж Reels', price: 200000, unit: 'за ролик' },
  post: { name: 'Пост-карусель', price: 180000, unit: 'за пост' },
  stories: { name: 'Сторис', price: 60000, unit: 'за сторис' },
  target: { name: 'Таргет-реклама', price: 1800000, unit: 'в месяц' },
  ai15: { name: 'ИИ-ролик 15 сек', price: 120000, unit: 'за ролик' },
  start: { name: 'Пакет «Старт»', price: 2900000, unit: 'в месяц', note: '4 Reels, 4 поста, 4 сторис' },
  standard: { name: 'Пакет «Стандарт»', price: 4000000, unit: 'в месяц', note: '8 Reels, 8 постов, 5 сторис' },
};

export const DEFAULT_SETTINGS = {
  niches: NICHES.filter((n) => n.on).map((n) => n.id),
  depth: 1,            // сколько районов на нишу за один скан (1–16)
  auto: true,          // ежедневный автопоиск
  hour: 9,             // час автопоиска по Ташкенту
  googleReviews: true, // запрашивать отзывы Google (точнее определяет новые места, но дороже по тарифу)
  igLimit: 120,        // сколько профилей Instagram проверять за скан
};

export const DAY = 86400000;
