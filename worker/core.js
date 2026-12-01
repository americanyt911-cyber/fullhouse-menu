/**
 * Правила клуба без привязки к Cloudflare: остатки, кабины, заказы, доступ к кассе.
 * Все функции получают состояние и меняют его на месте. При ошибке бросают Error с текстом для гостя.
 */
export const HOUR = 36e5;
export const MIN = 6e4;

const fail = (msg) => { throw Object.assign(new Error(msg), { user: true }); };
const int = (v) => (Number.isInteger(v) ? v : NaN);

export function indexCatalog(cat) {
  const items = {};
  cat.hookahs.forEach((x) => (items[x.id] = { ...x, type: 'hookah' }));
  cat.drinks.forEach((x) => (items[x.id] = { ...x, type: 'drinks' }));
  cat.snacks.forEach((x) => (items[x.id] = { ...x, type: 'snacks' }));
  const cabins = {};
  cat.cabins.forEach((c) => (cabins[c.n] = c));
  return { items, cabins };
}

export const itemName = (it) =>
  it.type === 'hookah' ? `Кальян «${it.name}»` : it.name + (it.unit ? ' ' + it.unit.join(' ') : '');

/** Новое состояние, либо дополнение старого позициями, которые появились в меню. */
const LAUNCH = 'launch-1';                              // один раз очищает боевые данные перед открытием для гостей
function launchReset(s) {                               // оставляет меню, остатки, владельца и сотрудников; всё остальное с нуля
  Object.assign(s, { busy: {}, orders: [], shifts: [], bookings: [], nextNo: 1, nextBk: 1, stays: {}, sessions: {}, tries: {}, guard: { n: 0, from: 0 } });
  delete s.pinHash; s._reset = true;
}
export function ensureState(state, cat) {
  const s = state || { busy: {}, hookahFree: cat.hookahTotal, flavorsOff: [], stock: {}, orders: [], nextNo: 1, owner: null, admins: [], names: {} };
  if (state && s.launch !== LAUNCH) launchReset(s);
  s.launch = LAUNCH;
  [...cat.drinks, ...cat.snacks].forEach((x) => { if (!(x.id in s.stock)) s.stock[x.id] = x.stock === undefined ? null : x.stock; });
  const known = new Set([...cat.drinks, ...cat.snacks].map((x) => x.id));
  for (const id of Object.keys(s.stock)) if (!known.has(id)) delete s.stock[id];   // позиции убрали из меню
  s.flavorsOff = s.flavorsOff.filter((id) => cat.flavors.some((f) => f.id === id));   // вкусы, которых больше нет в меню
  for (const k of ['sessions', 'tries', 'stays']) if (!s[k]) s[k] = {};
  if (!s.guard) s.guard = { n: 0, from: 0 };
  if (!s.shifts) s.shifts = [];
  if (!s.bookings) s.bookings = [];
  if (!s.nextBk) s.nextBk = 1;
  return s;
}

// Касса открыта владельцу, подтверждённым сотрудникам и тем, кто ввёл код (сессия на смену).
export const isAdmin = (s, userId, now = Date.now()) => !!userId && (s.sessions[userId] || 0) > now;   // касса открыта только тем, кто ввёл код
export const recipients = (s, now) => [...new Set([...s.admins, ...Object.keys(s.sessions).filter((id) => s.sessions[id] > now).map(Number)])];

/** Что видит приложение. Заказы отдаются только кассе. */
export function view(s, userId, now) {
  const busy = {};
  for (const n in s.busy) if (s.busy[n] > now) busy[n] = s.busy[n];
  const admin = isAdmin(s, userId, now);
  const booked = {};                                   // занятые интервалы без имён: их видят все
  s.bookings.filter(isActive).forEach((b) => (booked[b.n] = booked[b.n] || []).push([b.start, b.end]));
  const mine = userId ? s.bookings.filter((b) => !b.byAdmin && b.by.id === userId) : [];
  return { now, busy, hookahFree: s.hookahFree, flavorsOff: s.flavorsOff, stock: s.stock, admin, user: !!userId,
    orders: admin ? s.orders : [], booked, mine, bookings: admin ? s.bookings : [],
    viaPin: admin, staff: s.admins.includes(userId), stays: admin ? s.stays : {} };
}

export function placeOrder(s, cat, idx, req, user, now) {
  if (!user) fail('Заказ оформляется в Telegram. Откройте меню через бота.');
  const items = req.items && typeof req.items === 'object' ? req.items : {};
  const cabins = req.cabins && typeof req.cabins === 'object' ? req.cabins : {};
  const place = String(req.place || 'hall');
  if (place !== 'hall' && !idx.cabins[place]) fail('Не понял, куда принести заказ.');
  if (s.orders.filter((o) => o.status === 'new' && o.by && o.by.id === user.id).length >= 3)
    fail('У вас уже три заказа ждут выдачи. Дождитесь их или подойдите к администратору.');

  const lines = [];
  let total = 0, hookahs = 0;
  for (const n of Object.keys(cabins)) {
    const c = idx.cabins[n], h = int(cabins[n]);
    if (!c || !(h >= 1 && h <= 8)) fail('В заказе неверная кабина. Обновите меню.');
    if (s.busy[n] > now) fail(`Кабина №${n} уже занята. Выберите другую.`);
    const next = s.bookings.filter((b) => isActive(b) && b.n === Number(n) && b.start < now + h * HOUR && b.end > now).sort((a, b) => a.start - b.start)[0];
    if (next) fail(next.start <= now ? `Кабина №${n} сейчас забронирована. Выберите другую.`
      : `Кабина №${n} забронирована с ${fmtTime(next.start, cat.booking.tzMin)}. Возьмите её на меньшее время или выберите другую.`);
    lines.push([`Кабина №${n} · ${c.gen}, ${h} ч`, 1, c.price * h]);
    total += c.price * h;
  }
  for (const id of Object.keys(items)) {
    const it = idx.items[id], q = int(items[id]);
    if (!it || !(q >= 1 && q <= 20)) fail('В заказе неверная позиция. Обновите меню.');
    if (it.type === 'hookah') hookahs += q;
    else if (s.stock[id] !== null && q > s.stock[id])
      fail(s.stock[id] > 0 ? `«${itemName(it)}»: осталось ${s.stock[id]} шт.` : `«${itemName(it)}» закончилось.`);
    lines.push([itemName(it), q, it.price * q]);
    total += it.price * q;
  }
  if (!lines.length) fail('Заказ пуст.');
  if (hookahs > s.hookahFree) fail(s.hookahFree > 0 ? `Свободных кальянов осталось ${s.hookahFree}.` : 'Свободных кальянов сейчас нет.');

  const raw = { items: {}, cabins: {} };
  for (const id of Object.keys(items)) {
    const it = idx.items[id], q = items[id];
    if (it.type === 'hookah') s.hookahFree -= q; else if (s.stock[id] !== null) s.stock[id] -= q;
    raw.items[id] = q;
  }
  for (const n of Object.keys(cabins)) {
    s.busy[n] = now + cabins[n] * HOUR; raw.cabins[n] = s.busy[n];
    s.stays[n] = { start: now, end: s.busy[n], h: cabins[n], by: user.name || 'Гость', src: 'order', order: s.nextNo };
  }

  const order = { no: s.nextNo++, t: now, place, pay: 'cash', status: 'new', total, lines, raw, by: { id: user.id, name: user.name || 'Гость' } };
  s.orders.unshift(order);
  if (s.orders.length > 250) s.orders.length = 250;
  return order;
}

export function adminAction(s, cat, idx, userId, action, p, now) {
  if (!isAdmin(s, userId, now)) fail('Нет доступа к кассе.');
  p = p || {};
  const order = () => s.orders.find((o) => o.no === p.no) || fail('Заказ не найден.');
  switch (action) {
    case 'stock': {
      const it = idx.items[p.id];
      if (!it || it.type === 'hookah' || s.stock[p.id] === null || !Number.isInteger(p.d)) fail('Эту позицию нельзя изменить.');
      s.stock[p.id] = Math.max(0, Math.min(999, s.stock[p.id] + p.d));
      break;
    }
    case 'hookah':
      if (!Number.isInteger(p.d)) fail('Неверное значение.');
      s.hookahFree = Math.max(0, Math.min(cat.hookahTotal, s.hookahFree + p.d));
      break;
    case 'flavor': {
      if (!cat.flavors.some((f) => f.id === p.f)) fail('Такого вкуса нет в меню.');
      const i = s.flavorsOff.indexOf(p.f);
      if (i >= 0) s.flavorsOff.splice(i, 1); else s.flavorsOff.push(p.f);
      break;
    }
    case 'occupy': {                                   // сотрудник записывает вход: когда, на сколько и что взяли с собой
      const h = Number(p.h), ago = p.ago === undefined ? 0 : Number(p.ago), c = idx.cabins[p.n];
      if (!c || !(h >= 0.5 && h <= 12 && (h * 2) % 1 === 0) || !(Number.isInteger(ago) && ago >= 0 && ago <= 240)) fail('Неверные данные. Обновите меню.');
      const start = now - ago * MIN, end = start + h * HOUR;
      if (end <= now) fail('Это время уже прошло. Укажите больше часов или более позднее начало.');
      const bk = s.bookings.find((b) => isActive(b) && b.n === Number(p.n) && b.start < end && b.end > now);
      if (bk) fail(`Кабина №${p.n} забронирована: ${fmtSpan(bk, cat.booking.tzMin)}. Сократите время или отмените бронь.`);
      const tk = takeItems(s, idx, p.items), price = c.price * h, name = s.names[userId] || 'Сотрудник';
      spend(s, idx, p.items);
      s.busy[p.n] = end;
      s.stays[p.n] = { start, end, h, by: name, order: s.nextNo };
      pushOrder(s, { no: s.nextNo++, t: now, place: String(p.n), pay: 'cash', status: 'new', total: price + tk.total,
        lines: [[`Кабина №${p.n} · ${c.gen}, ${hrsRu(h)}`, 1, price, 'cabin'], ...tk.lines],
        raw: { items: { ...(p.items || {}) }, cabins: { [p.n]: end } }, by: { id: userId, name }, src: 'staff' });
      break;
    }
    case 'tab': {                                      // что взяли с собой позже: добавить в счёт кабины
      if (!idx.cabins[p.n]) fail('Неверная кабина.');
      const tk = takeItems(s, idx, p.items);
      if (!tk.lines.length) fail('Выберите, что добавить.');
      spend(s, idx, p.items);
      const st = s.stays[p.n], o = st && s.orders.find((x) => x.no === st.order && x.status === 'new');
      if (o) { o.lines.push(...tk.lines); o.total += tk.total; for (const id in p.items) o.raw.items[id] = (o.raw.items[id] || 0) + p.items[id]; }
      else {
        const no = s.nextNo++; if (st) st.order = no;
        pushOrder(s, { no, t: now, place: String(p.n), pay: 'cash', status: 'new', total: tk.total, lines: tk.lines, raw: { items: { ...p.items }, cabins: {} }, by: { id: userId, name: s.names[userId] || 'Сотрудник' }, src: 'staff' });
      }
      break;
    }
    case 'release':
      if (!idx.cabins[p.n]) fail('Неверная кабина.');
      delete s.busy[p.n]; delete s.stays[p.n];
      break;
    case 'extend': {
      if (!idx.cabins[p.n]) fail('Неверная кабина.');
      s.busy[p.n] = Math.max(s.busy[p.n] || 0, now) + 30 * MIN;
      const st = s.stays[p.n];
      if (st) {
        st.end = s.busy[p.n]; st.h += 0.5;
        const o = s.orders.find((x) => x.no === st.order && x.status !== 'cancelled'), c = idx.cabins[p.n];
        const li = o ? o.lines.findIndex((l) => l[0].startsWith(`Кабина №${p.n} `)) : -1;
        if (li >= 0) { o.lines[li][0] = `Кабина №${p.n} · ${c.gen}, ${hrsRu(st.h)}`; o.lines[li][2] += c.price / 2; o.total += c.price / 2; }
      }
      break;
    }
    case 'serve': {                                    // закрыть заказ: как оплатили, когда и кто принял
      const o = order();
      if (o.status === 'cancelled') fail('Заказ отменён.');
      if (o.status === 'new') { o.status = 'done'; o.closedAt = now; o.closedBy = s.names[userId] || ''; if (p.pay === 'cash' || p.pay === 'card') o.pay = p.pay; freeCabins(s, o); }
      break;
    }
    case 'cancel': {
      const o = order();
      if (o.status !== 'new') fail('Этот заказ уже закрыт.');
      for (const id in o.raw.items) {
        const it = idx.items[id];
        if (!it) continue;
        if (it.type === 'hookah') s.hookahFree = Math.min(cat.hookahTotal, s.hookahFree + o.raw.items[id]);
        else if (s.stock[id] !== null) s.stock[id] += o.raw.items[id];
      }
      for (const n in o.raw.cabins) if (s.busy[n] === o.raw.cabins[n] || (s.stays[n] && s.stays[n].order === o.no)) { delete s.busy[n]; delete s.stays[n]; }
      o.status = 'cancelled';
      break;
    }
    case 'reset': {                                    // закрыть смену: итог уходит в архив, чеки очищаются
      if (s.orders.some((o) => o.status === 'new')) fail('Есть заказы, которые ещё ждут оплаты. Закройте или отмените их.');
      const sm = p.summary;
      if (sm && typeof sm === 'object' && JSON.stringify(sm).length < 20000) s.shifts.unshift({ ...sm, closedAt: now, by: s.names[userId] || '' });
      s.shifts.length = Math.min(s.shifts.length, 31);
      s.orders = [];
      break;
    }
    default:
      fail('Неизвестное действие.');
  }
}

/** Доступ к кассе. Первый, кто отправит боту /kassa, становится владельцем; остальных он подтверждает. */
export function requestAccess(s, user) {
  s.names[user.id] = user.name || 'Без имени';
  if (!s.owner) { s.owner = user.id; s.admins = [user.id]; return 'owner'; }
  if (s.admins.includes(user.id)) return 'already';
  return 'ask';
}
export function decideAccess(s, ownerId, targetId, allow) {
  if (ownerId !== s.owner) return false;
  s.admins = s.admins.filter((id) => id !== targetId || id === s.owner);
  if (allow && !s.admins.includes(targetId)) s.admins.push(targetId);
  return true;
}

/* ───────────── Бронь кабин на время ───────────── */
const pad = (n) => String(n).padStart(2, '0');
const DOW = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
/** Время клуба не зависит от часового пояса телефона или сервера. */
export function fmtTime(ms, tz) { const d = new Date(ms + tz * MIN); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); }
export function fmtDay(ms, tz) { const d = new Date(ms + tz * MIN); return DOW[d.getUTCDay()] + ' ' + pad(d.getUTCDate()) + '.' + pad(d.getUTCMonth() + 1); }
export const fmtSpan = (b, tz) => `${fmtDay(b.start, tz)}, ${fmtTime(b.start, tz)}–${fmtTime(b.end, tz)}`;

export const isActive = (b) => b.status === 'pending' || b.status === 'confirmed' || b.status === 'arrived';

/** Закрывает брони, срок которых вышел. Возвращает true, если что-то изменилось. */
export function sweep(s, cat, now) {
  let changed = false;
  for (const b of s.bookings) {
    const was = b.status;
    if (b.status === 'pending' && now >= b.start) b.status = 'expired';                               // не успели подтвердить
    else if (b.status === 'confirmed' && now > b.start + cat.booking.graceMin * MIN) b.status = 'noshow'; // гость не пришёл
    else if (b.status === 'arrived' && now >= b.end) b.status = 'done';
    if (b.status !== was) changed = true;
  }
  for (const id of Object.keys(s.sessions)) if (s.sessions[id] <= now) { delete s.sessions[id]; changed = true; }
  for (const n of Object.keys(s.stays)) if (s.stays[n].end <= now) { delete s.stays[n]; changed = true; }
  const keep = s.bookings.filter((b) => isActive(b) || b.end > now - 24 * HOUR);
  if (keep.length !== s.bookings.length) { s.bookings = keep; changed = true; }
  return changed;
}

// Время занято, если кабина сейчас занята дольше начала брони или на него уже есть другая бронь.
const overlaps = (s, n, start, end, now) =>
  (s.busy[n] > now && s.busy[n] > start) || s.bookings.some((b) => isActive(b) && b.n === n && b.start < end && b.end > start);

export function book(s, cat, idx, req, user, now) {
  if (!user) fail('Бронь оформляется в Telegram. Откройте меню через бота.');
  const B = cat.booking, n = int(req.n), start = int(req.start), h = int(req.h);
  const byAdmin = !!req.asAdmin && isAdmin(s, user.id, now);
  const c = idx.cabins[n];
  if (!c) fail('Такой кабины нет. Обновите меню.');
  if (!B.hours.includes(h)) fail('Выберите длительность из списка.');
  if (!(start > 0) || start % (B.stepMin * MIN) !== 0) fail('Выберите время из списка.');
  if (start < now + (byAdmin ? 0 : B.leadMin * MIN)) fail('Это время уже прошло. Выберите другое.');
  if (start > now + B.days * 24 * HOUR) fail(`Бронь открыта на ${B.days} дня вперёд.`);
  const end = start + h * HOUR;
  if (overlaps(s, n, start, end, now)) fail('Это время уже занято. Выберите другое.');
  if (!byAdmin && s.bookings.filter((b) => !b.byAdmin && b.by.id === user.id && (b.status === 'pending' || b.status === 'confirmed')).length >= B.perGuest)
    fail(`У вас уже ${B.perGuest} брони. Отмените одну из них или дождитесь её окончания.`);
  const name = byAdmin ? String(req.name || '').trim().slice(0, 40) || 'Гость по телефону' : user.name || 'Гость';
  const b = { id: s.nextBk++, n, start, end, h, price: c.price * h, status: byAdmin ? 'confirmed' : 'pending', by: { id: user.id, name }, byAdmin, t: now };
  s.bookings.push(b);
  return b;
}

/** confirm / decline / arrive — касса; cancel — касса или сам гость. */
export function bookingAction(s, cat, idx, user, action, id, now, asAdmin, trusted) {
  if (!user) fail('Откройте меню через бота.');
  const admin = isAdmin(s, user.id, now) || (!!trusted && s.admins.includes(user.id)), acting = admin && !!asAdmin;   // trusted: кнопки в чате с ботом
  const b = s.bookings.find((x) => x.id === id) || fail('Бронь не найдена.');
  const own = !b.byAdmin && b.by.id === user.id;
  if (action === 'cancel') {
    if (!acting && !own) fail('Это не ваша бронь.');
    if (!isActive(b) || (!acting && b.status === 'arrived')) fail('Эта бронь уже закрыта.');
    if (b.status === 'arrived' && s.busy[b.n] === b.end) { delete s.busy[b.n]; delete s.stays[b.n]; }
    b.status = 'cancelled';
    return { b, byGuest: !acting };
  }
  if (!admin) fail('Нет доступа к кассе.');
  if (action === 'confirm' || action === 'decline') {
    if (b.status !== 'pending') fail('Эта заявка уже обработана.');
    if (action === 'confirm' && now >= b.start) fail('Время этой брони уже прошло.');
    b.status = action === 'confirm' ? 'confirmed' : 'declined';
    return { b };
  }
  if (action === 'arrive') {
    if (b.status !== 'confirmed') fail('Отметить приход можно только у подтверждённой брони.');
    if (now < b.start - 30 * MIN) fail('Отметить приход можно не раньше чем за 30 минут до начала.');
    b.status = 'arrived';
    s.busy[b.n] = b.end;
    s.stays[b.n] = { start: now, end: b.end, h: b.h, by: b.by.name, src: 'booking', order: s.nextNo };
    const c = idx.cabins[b.n];
    s.orders.unshift({ no: s.nextNo++, t: now, place: String(b.n), pay: 'cash', status: 'new', total: b.price,
      lines: [[`Кабина №${b.n} · ${c.gen}, бронь ${b.h} ч`, 1, b.price]], raw: { items: {}, cabins: { [b.n]: b.end } }, by: { id: b.by.id, name: b.by.name } });
    return { b };
  }
  fail('Неизвестное действие.');
}

/* ───────────── Вход сотрудников по коду ───────────── */
/** hash — SHA-256 введённого кода, defHash — SHA-256 кода по умолчанию (пока владелец не задал свой). Неверный код не бросает ошибку: попытки должны сохраниться. */
export function tryPin(s, user, hash, defHash, now) {
  const t = (s.tries[user.id] = s.tries[user.id] || { n: 0, until: 0 }), g = s.guard;
  if (now - g.from > 15 * MIN) { g.n = 0; g.from = now; }
  if (t.until > now) return { result: 'locked', mins: Math.ceil((t.until - now) / MIN) };
  if (g.n >= 30) return { result: 'locked', mins: Math.max(1, Math.ceil((g.from + 15 * MIN - now) / MIN)) };   // перебор с нескольких аккаунтов
  if (hash && hash === (s.pinHash || defHash)) {
    t.n = 0; s.sessions[user.id] = now + 12 * HOUR; s.names[user.id] = s.names[user.id] || user.name || 'Сотрудник';
    return { result: 'ok' };
  }
  g.n++; t.n++;
  if (t.n >= 5) { t.n = 0; t.until = now + 15 * MIN; return { result: 'locked', mins: 15 }; }
  return { result: 'bad', left: 5 - t.n };
}
export function staffOut(s, userId) { delete s.sessions[userId]; }
export function setPin(s, userId, hash) {
  if (userId !== s.owner) fail('Менять код может только владелец кассы.');
  s.pinHash = hash; s.sessions = {}; s.tries = {};              // новый код: все входят заново
}

/* ───────────── Счёт кабины: что взяли с собой ───────────── */
const hrsRu = (h) => (h % 1 ? String(h).replace('.', ',') : String(h)) + ' ч';
function takeItems(s, idx, items) {                    // проверяет всё до изменений, чтобы ошибка ничего не списала
  if (items && (typeof items !== 'object' || Array.isArray(items))) fail('В счёте неверная позиция. Обновите меню.');
  const lines = []; let total = 0, hk = 0;
  for (const id of Object.keys(items || {})) {
    const it = idx.items[id], q = int(items[id]);
    if (!it || !(q >= 1 && q <= 20)) fail('В счёте неверная позиция. Обновите меню.');
    if (it.type === 'hookah') hk += q;
    else if (s.stock[id] !== null && q > s.stock[id]) fail(s.stock[id] > 0 ? `«${itemName(it)}»: осталось ${s.stock[id]} шт.` : `«${itemName(it)}» закончилось.`);
    lines.push([itemName(it), q, it.price * q, it.type === 'hookah' ? 'hookah' : 'bar']); total += it.price * q;
  }
  if (hk > s.hookahFree) fail(s.hookahFree > 0 ? `Свободных кальянов осталось ${s.hookahFree}.` : 'Свободных кальянов сейчас нет.');
  return { lines, total };
}
function spend(s, idx, items) {
  for (const id of Object.keys(items || {})) {
    if (idx.items[id].type === 'hookah') s.hookahFree -= items[id]; else if (s.stock[id] !== null) s.stock[id] -= items[id];
  }
}
function freeCabins(s, o) {                            // гость расплатился и ушёл: кабина свободна
  for (const n of Object.keys(s.stays)) if (s.stays[n].order === o.no) { delete s.busy[n]; delete s.stays[n]; }
  for (const n of Object.keys((o.raw && o.raw.cabins) || {})) if (s.busy[n] === o.raw.cabins[n]) delete s.busy[n];
}
function pushOrder(s, o) { s.orders.unshift(o); if (s.orders.length > 250) s.orders.length = 250; }
