import { findWin } from '/shared/rules.js';
import { POSES, face, hand as drawHand } from '/art.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const MODE = { king: 'thắng ở lại', round: 'vòng tròn', cup: 'loại trực tiếp' };
const EMOTES = [['nice', 'Hay'], ['laugh', 'Cười'], ['wow', 'Bất ngờ'], ['cry', 'Khóc'], ['fire', 'Căng'], ['think', 'Suy nghĩ']];
const HANDS = [['Kéo', 'cắt'], ['Búa', 'đập'], ['Bao', 'bọc']]; // Mỗi thứ thắng thứ đứng ngay trước nó
const LEVEL = { easy: 'dễ', medium: 'vừa', hard: 'khó' };
const TITLE = document.title;

// Trình duyệt có thể chặn storage (chế độ riêng tư), khi đó vẫn chơi được.
const store = (area) => ({
  get(k) { try { return window[area].getItem(k); } catch { return null; } },
  set(k, v) { try { window[area].setItem(k, v); } catch { /* bỏ qua */ } },
});
const local = store('localStorage'), session = store('sessionStorage');

let ws, me, room = null, retry = 0, lastSeen = 0, replaced = false, ready = false;
let leaving = false; // Đã xin rời phòng: bỏ qua trạng thái phòng còn đang trên đường về
let token = session.get('caro-token');
if (!token) {
  token = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  session.set('caro-token', token);
}
let name = local.get('caro-name') || `Khách ${100 + Math.floor(Math.random() * 900)}`;
$('name').value = name;

// ---------- kết nối ----------

function connect() {
  const sock = (ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`));
  lastSeen = Date.now();
  sock.onopen = () => sock.send(JSON.stringify({ t: 'hello', token, name }));
  sock.onmessage = (e) => {
    if (sock !== ws) return;
    lastSeen = Date.now();
    receive(JSON.parse(e.data));
  };
  sock.onclose = (e) => {
    if (sock !== ws) return;
    ready = false;
    if (e.code === 4001) {
      replaced = true;
      return net('Ván này đang mở ở một tab khác. Tải lại trang để chơi tiếp tại đây.');
    }
    if (retry > 0 || room) net('Mất kết nối, đang nối lại…');
    setTimeout(connect, Math.min(8000, 500 * 2 ** retry++) * (0.75 + Math.random() / 2));
  };
}
const send = (msg) => { if (ready && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
function net(text) { $('net').hidden = !text; $('net').textContent = text || ''; }

setInterval(() => {
  if (replaced || !ready) return;
  if (Date.now() - lastSeen > 45_000) ws.close();
  else send({ t: 'ping' });
}, 20_000);

// Server vừa deploy bản khác với trang đang mở: tải lại một lần để nhận giao diện mới
const BUILD = document.querySelector('meta[name=build]').content;
function outdated(build) {
  if (!build || build === BUILD || session.get('caro-build') === build) return false;
  session.set('caro-build', build);
  return session.get('caro-build') === build; // Không ghi được thì thôi, tránh tải lại mãi
}

function receive(m) {
  switch (m.t) {
    case 'welcome': {
      if (!m.room && outdated(m.build)) return location.reload();
      me = m.id;
      ready = true;
      retry = 0;
      net('');
      botAsked = -1;
      if (m.room && leaving) send({ t: 'leave' });
      if (!m.room) {
        leaving = false;
        const wasIn = room;
        room = null;
        const want = fromHash();
        if (want.code) send({ t: 'join', ...want });
        else if (!wasIn) show();
      }
      return;
    }
    case 'lobby': leaving = false; if (!room) { drawLobby(m); show(); } return;
    case 'room': if (!leaving) enterRoom(m); return;
    case 'noroom': room = null; setHash(''); return show();
    case 'chatlog': $('chat').replaceChildren(); m.log.forEach((msg) => addChat(msg)); return;
    case 'chat': return addChat(m.msg, true);
    case 'emote': return float(m);
    case 'error': return toast(m.msg);
  }
}

// ---------- điều hướng bằng hash: #MÃ để vào chơi, #MÃ-xem để xem ----------

function fromHash() {
  const [code, mode] = location.hash.slice(1).split('-');
  return { code: code.toUpperCase(), watch: mode === 'xem' };
}
function setHash(h) {
  if (location.hash.slice(1) !== h) history.pushState(null, '', h ? `#${h}` : location.pathname);
}
async function navigate() {
  const want = fromHash();
  if (room && want.code === room.code) return;
  if (room && (inGame() || inTour())) {
    const target = location.hash;
    history.pushState(null, '', `#${room.code}`);
    if (!(await confirmLeave())) return;
    history.replaceState(null, '', target || location.pathname);
  }
  if (want.code) send({ t: 'join', ...want });
  else if (room) exitRoom();
}
window.addEventListener('popstate', navigate);
$('brand').onclick = (e) => { e.preventDefault(); if (room) leave(); };

const mySeat = () => (room ? room.seats.findIndex((s) => s?.id === me) : -1);
// Đang oẳn tù tì ở phòng hai người thì chưa tính là vào ván
const inGame = () => room?.status === 'playing' && mySeat() >= 0 && !(room.toss && room.mode === 'duel');
const isJoined = () => room?.mode === 'duel' ? mySeat() >= 0 : !!room?.table.some((p) => p.id === me && !p.gone);
const inTour = () => !!room?.tour && room.phase === 'running' && isJoined();
const confirmLeave = () => (inTour()
  ? confirmBox('Bỏ giải đang đấu?', 'Các ván còn lại của bạn sẽ bị xử thua.', 'Rời phòng')
  : confirmBox('Rời ván đang chơi?', 'Rời phòng lúc này sẽ bị tính thua.', 'Rời phòng'));
async function leave() {
  if ((inGame() || inTour()) && !(await confirmLeave())) return;
  setHash('');
  exitRoom();
}
function exitRoom() {
  room = null;
  leaving = true;
  send({ t: 'leave' });
  show();
}

function show() {
  $('lobby').hidden = !!room;
  $('room').hidden = $('leave').hidden = !room;
  if (!room) { stopToss(); openChat(false); $('cup').close(); $('rank').close(); $('pause').hidden = true; }
  if (!room) document.title = TITLE;
}

// ---------- sảnh ----------

function drawLobby({ rooms, online }) {
  $('online').textContent = `${online} người online`;
  $('no-rooms').hidden = rooms.length > 0;
  $('rooms').replaceChildren(...rooms.map((r) => {
    const who = (i) => el('span', { className: `who ${'xo'[i]}${r.seats[i] ? '' : ' free'}` }, el('span', { className: 'tile' }, mark(i)), el('span', { textContent: r.seats[i] ?? 'Ghế trống' }));
    const info = [
      r.tour && r.phase === 'open' ? `đang gom người, ${r.players}/${r.cap}` : r.tour && r.phase === 'done' ? 'giải đã xong'
        : { waiting: 'đang chờ', playing: 'đang chơi', over: 'vừa xong ván' }[r.status],
      r.bot && `máy ${LEVEL[r.bot]}`, r.mode !== 'duel' && `${MODE[r.mode]}, ${r.players} người chơi, ${r.games} bàn đang chạy`, sizeText(r), r.block2 ? 'chặn hai đầu' : 'luật tự do',
      r.timer && paceText(r), r.watchers && `${r.watchers} người xem`,
    ].filter(Boolean).join(', ');
    const li = el('li', {}, el('div', { className: 'vs' }, who(0), who(1), el('small', { textContent: info })));
    if (r.open) li.append(el('button', { className: 'btn small solid', textContent: 'Vào chơi', onclick: () => send({ t: 'join', code: r.code }) }));
    li.append(el('button', { className: 'btn small', textContent: 'Xem', onclick: () => send({ t: 'join', code: r.code, watch: true }) }));
    return li;
  }));
}

$('quick').onclick = () => send({ t: 'quick' });
$('join').onsubmit = (e) => {
  e.preventDefault();
  send({ t: 'join', code: $('code').value, watch: e.submitter?.value === 'watch' });
};
$('name').onchange = () => {
  const v = $('name').value.trim();
  if (!v) { $('name').value = name; return; }
  name = v;
  local.set('caro-name', name);
  send({ t: 'name', name });
};
$('name').onkeydown = (e) => { if (e.key === 'Enter') $('name').blur(); };

for (const b of document.querySelectorAll('[data-open]')) b.onclick = () => { const d = $(b.dataset.open); d.returnValue = ''; d.showModal(); };
$('dlg-create').onclose = () => { if ($('dlg-create').returnValue === 'ok') send({ t: 'create', ...settings() }); };
$('dlg-bot').onclose = () => {
  if ($('dlg-bot').returnValue !== 'ok') return;
  const f = new FormData($('dlg-bot').querySelector('form'));
  send({
    t: 'create', endless: f.get('area') === 'endless', size: Number(f.get('size')), block2: f.get('rule') === 'block2', private: f.has('private'), bot: f.get('bot'), side: f.get('side'),
  });
};

for (const s of document.querySelectorAll('input[name=size]')) {
  s.oninput = () => { s.previousElementSibling.value = `${s.value} × ${s.value}`; };
  s.oninput(); // Trình duyệt có thể nhớ giá trị cũ khi tải lại
}
for (const set of document.querySelectorAll('.area')) {
  const draw = () => {
    const endless = set.querySelector('[value=endless]').checked;
    set.querySelector('.size').hidden = endless;
    set.querySelector('.note').hidden = !endless;
  };
  set.addEventListener('input', draw);
  draw();
}
const sizeText = (r) => (r.endless ? 'bàn vô hạn' : `${r.size} × ${r.size}`);
const MODE_NOTE = {
  duel: 'Hai người đánh với nhau, ai vào sau thì xem.',
  king: 'Nhiều người một phòng. Thắng thì đánh tiếp, thua xuống cuối hàng, luôn có ít nhất một người chờ. Có bảng xếp hạng.',
  round: 'Ai cũng gặp ai. Đủ lượt thì dừng và trao hạng nhất, nhì, ba, hoặc để xoay mãi.',
  cup: 'Bốc thăm chia nhánh, thua là bị loại, có bán kết, tranh hạng ba và chung kết.',
};
// Các mốc hay dùng khi bấm − và +, còn gõ thẳng thì số nào trong khoảng cũng được
const STOPS = { move: [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 600], total: [1, 2, 3, 5, 7, 10, 15, 20, 30, 45, 60, 90, 120] };
const PACE_NOTE = {
  move: 'Mỗi nước tính lại từ đầu, hết giờ là thua.',
  total: 'Mỗi người có chừng đó phút cho cả ván. Tới lượt ai thì giờ người đó chạy, dùng hết là thua.',
  none: 'Muốn nghĩ bao lâu cũng được.',
};
const num = (name) => {
  const i = createForm.elements[name];
  return Math.min(Number(i.max), Math.max(Number(i.min), Math.round(Number(i.value)) || Number(i.min)));
};
const amount = (s, total) => (total || (s >= 120 && s % 60 === 0) ? `${s / 60} phút` : `${s} giây`);
const createForm = $('dlg-create').querySelector('form');

// Đọc cả hộp thoại thành cấu hình phòng gửi lên server
function settings() {
  const f = new FormData(createForm), mode = f.get('mode'), laps = Number(f.get('laps')), pace = f.get('pace'), split = f.get('split');
  return {
    mode, laps, cap: Number(f.get('cap')), endless: f.get('area') === 'endless', size: Number(f.get('size')), block2: f.get('rule') === 'block2', private: f.has('private'),
    boards: split === 'boards' ? num('boards') : 10, bench: split === 'bench' && mode !== 'duel' ? num('bench') : 0,
    total: pace === 'total', timer: pace === 'move' ? num('move') : pace === 'total' ? num('total') * 60 : 0,
  };
}

function drawSettings() {
  const f = new FormData(createForm), pace = f.get('pace'), split = f.get('split'), mode = f.get('mode'), laps = Number(f.get('laps'));
  const tour = mode === 'cup' || (mode === 'round' && laps > 0), n = Number(f.get('cap'));
  $('mode-note').textContent = MODE_NOTE[mode];
  $('boards-set').hidden = mode === 'duel';
  $('laps-set').hidden = mode !== 'round';
  $('cap-set').hidden = !tour;
  // Giải biết trước số người: phải còn đủ hai người đánh
  const { bench } = createForm.elements;
  bench.max = tour ? n - 2 : 18;
  if (Number(bench.value) > Number(bench.max)) bench.value = bench.max;
  const s = settings();
  $('cap-set').querySelector('output').value = `${n} người, ${mode === 'cup' ? n - 1 + (n > 3 ? 1 : 0) : (n * (n - 1) / 2) * laps} ván`;
  $('step-boards').hidden = split !== 'boards';
  $('step-bench').hidden = split !== 'bench';
  $('step-move').hidden = pace !== 'move';
  $('step-total').hidden = pace !== 'total';
  $('pace-note').textContent = PACE_NOTE[pace];
  // Ví dụ bằng số thật, cùng cách tính với schedule() trên server
  const people = tour ? n : 8, spare = Math.max(s.bench, mode === 'king' ? 1 : 0);
  const tables = Math.min(s.boards, Math.max(1, (people - spare) >> 1)), rest = people - 2 * tables;
  $('split-note').textContent = `${tour ? '' : 'Ví dụ '}${people} người: ${tables} bàn đánh cùng lúc, ${rest ? `${rest} người ngồi chờ` : 'không ai phải chờ'}${s.bench && rest > s.bench ? ' vì lẻ người' : ''}.`;
  // Tóm tắt phần Tùy chỉnh khi đang gập lại
  $('more-note').textContent = [sizeText(s), s.block2 ? 'chặn hai đầu' : 'tự do', paceText(s), mode !== 'duel' && splitText(s), s.private && 'phòng riêng'].filter(Boolean).join(', ');
}
const paceText = (r) => (!r.timer ? 'không giới hạn giờ' : `${amount(r.timer, r.total)} mỗi ${r.total ? 'người' : 'nước'}`);
const splitText = (r) => (r.bench ? `chừa ${r.bench} người chờ` : r.boards >= 10 ? 'nhiều bàn nhất có thể' : `tối đa ${r.boards} bàn cùng lúc`);

for (const box of createForm.querySelectorAll('.step')) {
  const input = box.querySelector('input'), fix = () => { input.value = num(input.name); drawSettings(); };
  input.onchange = fix;
  // Enter trong ô số chỉ chốt số, không đóng hộp thoại
  input.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); fix(); } };
  for (const b of box.querySelectorAll('button')) b.onclick = () => {
    const v = num(input.name), by = Number(b.dataset.by), stops = STOPS[input.name];
    input.value = !stops ? v + by : (by > 0 ? stops.find((x) => x > v) : stops.findLast((x) => x < v)) ?? v;
    fix();
  };
}
createForm.addEventListener('input', drawSettings);
drawSettings();

function confirmBox(title, text, ok) {
  const d = $('dlg-confirm');
  if (d.open) return Promise.resolve(false);
  $('confirm-title').textContent = title;
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = ok;
  d.returnValue = '';
  d.showModal();
  return new Promise((r) => { d.onclose = () => r(d.returnValue === 'ok'); });
}

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4000);
}

// ---------- phòng ----------

const SHAPES = ['<path d="M25 25 75 75M75 25 25 75"/>', '<circle cx="50" cy="50" r="28"/>'];
function mark(side) {
  const t = document.createElement('template');
  const s = SHAPES[side];
  t.innerHTML = `<svg class="mark" viewBox="8 11 84 84" aria-hidden="true"><g class="shade" transform="translate(2 13)">${s}</g><g class="edge" transform="translate(0 8)">${s}</g><g stroke="url(#glaze-${'xo'[side]})">${s}</g><path class="shine" d="${SHINE[side]}"/></svg>`;
  return t.content.firstChild;
}
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// Quân rơi xuống: nảy nhẹ và tung chút bụi quanh ô
function drop(cell) {
  cell.querySelector('.mark')?.classList.add('drop');
  if (calm() || cell.offsetWidth < 16) return;
  const dust = el('span', { className: 'dust' });
  for (let i = 0; i < 9; i++) {
    const bit = el('i');
    bit.style.cssText = `--a:${i * 40 + Math.random() * 30}deg;--d:${50 + Math.random() * 28}cqw;--w:${5 + Math.random() * 8}cqw`;
    dust.append(bit);
  }
  cell.append(dust);
  setTimeout(() => dust.remove(), 700);
}

// Vạch chạy qua các quân thắng
function strike(board, size, line) {
  board.querySelector('.strike')?.remove();
  if (!line) return;
  const at = (i) => [(i % size) + .5, Math.floor(i / size) + .5];
  const [x1, y1] = at(Math.min(...line)), [x2, y2] = at(Math.max(...line));
  const dx = Math.sign(x2 - x1) * .36, dy = Math.sign(y2 - y1) * .36;
  const d = `M${x1 - dx} ${y1 - dy}L${x2 + dx} ${y2 + dy}`;
  const t = document.createElement('template');
  t.innerHTML = `<svg class="strike" viewBox="0 0 ${size} ${size}" aria-hidden="true"><path pathLength="1" d="${d}"/><path pathLength="1" d="${d}"/></svg>`;
  board.append(t.content.firstChild);
}

const SHINE = ['M24 22 42 40M76 22 64 34', 'M20 45A31 31 0 0 1 45 19.5'];
let cells = [], drawn = [], focusAt = 0, picked = -1, deadline = null, nextAt = null, pauseEnd = null;

function enterRoom(m) {
  const fresh = !room || room.code !== m.code;
  const before = fresh ? null : room;
  room = m;
  deadline = m.left === null ? null : Date.now() + m.left;
  pauseEnd = m.paused?.left == null ? null : Date.now() + m.paused.left;
  nextAt = m.nextIn == null ? null : Date.now() + m.nextIn;
  if (fresh) {
    // Số ver đếm lại từ đầu ở mỗi phòng, nên bỏ hết những gì đang nhờ máy tính cho phòng cũ
    botAsked = -1;
    worker?.terminate();
    worker = null;
    buildBoard(m.size);
    show();
    autoZoom();
    if (fromHash().code !== m.code) setHash(m.code);
    window.scrollTo(0, 0);
  }
  const resized = before && (before.size !== m.size || String(before.origin) !== String(m.origin));
  if (resized) resizeBoard(before);
  // Sang bàn khác trong phòng xoay vòng: xem lại từ đầu, không phát tiếng đánh của bàn đó
  const moved = before && before.no !== m.no;
  if (moved) unpick();
  if (fresh || moved || m.status !== 'over') hideResult();
  drawRoom();
  if (before?.phase === 'running' && m.phase === 'done') {
    [523, 659, 784, 1047, 1319].forEach((f, i) => note(f, i * .12, .35));
    if (m.podium.some((p) => p.rank === 1 && p.id === me)) confetti(0);
  }
  if (moved) {
    autoZoom();
    if (inGame() && !m.moves.length) { if (!m.toss) startSound(); $('cup').close(); $('rank').close(); }
  } else if (before) react(before);
  askBot();
}

function buildBoard(size) {
  const b = $('board');
  // Hàng cũng chia sẵn: để ô tự tính cao theo rộng thì các ô cùng hàng lệch nhau 1/64px, vạch bị so le
  b.style.gridTemplate = `repeat(${size}, minmax(0, 1fr)) / repeat(${size}, minmax(0, 1fr))`;
  $('scroll').style.setProperty('--want', `${size * (CELL + 8)}px`);
  cells = [];
  drawn = [];
  picked = -1;
  focusAt = (size >> 1) * (size + 1);
  b.replaceChildren(...Array.from({ length: size }, (_, y) => {
    const row = el('div', { className: 'row' });
    row.setAttribute('role', 'row');
    for (let x = 0; x < size; x++) {
      const c = el('button', { className: 'cell', type: 'button', tabIndex: y * size + x === focusAt ? 0 : -1 });
      c.setAttribute('role', 'gridcell');
      c.dataset.i = y * size + x;
      cells.push(c);
      row.append(c);
    }
    return row;
  }));
  cells.forEach((_, i) => label(i, null));
}

// Bàn vô hạn vừa nới (hoặc về lại cỡ đầu ở ván mới): dàn lưới mới mà chỗ đang xem không xê dịch
function resizeBoard(before) {
  const { size, moves, origin } = room, old = before.size, width = box.clientWidth;
  const grown = before.no === room.no && moves.length > before.moves.length;
  const cell = width * zoom / old, left = box.scrollLeft, top = box.scrollTop, whole = zoom === 1;
  const [dx, dy] = origin.map((v, k) => v - before.origin[k]);
  const typing = $('board').contains(document.activeElement), x = focusAt % old + dx, y = Math.floor(focusAt / old) + dy;
  buildBoard(size);
  if (!grown) { autoZoom(); return; }
  // Đặt sẵn các quân cũ, để chỉ quân mới có hiệu ứng rơi
  drawn = moves.slice(0, before.moves.length);
  drawn.forEach((i, k) => { cells[i].replaceChildren(mark(k & 1)); cells[i].className = `cell ${'xo'[k & 1]}`; label(i, k & 1); });
  if (x >= 0 && y >= 0 && x < size && y < size) {
    cells[focusAt].tabIndex = -1;
    focusAt = y * size + x;
    cells[focusAt].tabIndex = 0;
    if (typing) cells[focusAt].focus({ preventScroll: true });
  }
  if (!whole) {
    setZoom(cell * size / width);
    box.scrollTo(left + dx * cell, top + dy * cell);
  } else {
    setZoom(1);
    // Đang nhìn trọn bàn mà ô đã quá nhỏ thì chuyển sang xem một phần
    if (!coarse() && width / size < 24) { setZoom(32 / (width / size)); reveal(moves.at(-1), true); }
  }
}

function label(i, side) {
  const s = room.size;
  cells[i].setAttribute('aria-label', `Hàng ${Math.floor(i / s) + 1}, cột ${(i % s) + 1}, ${side === null ? 'trống' : 'XO'[side]}`);
}

function drawBoard() {
  const { moves, result } = room;
  const now = new Map(moves.map((i, k) => [i, k & 1]));
  for (const i of drawn) if (!now.has(i)) { cells[i].replaceChildren(); cells[i].className = 'cell'; label(i, null); }
  const line = new Set(result?.line);
  const order = [...line].sort((a, b) => a - b);
  const last = moves.at(-1);
  const landed = moves.length === drawn.length + 1 && !cells[last].firstChild;
  for (const [i, side] of now) {
    const c = cells[i];
    if (!c.firstChild || !c.classList.contains('xo'[side])) { c.replaceChildren(mark(side)); label(i, side); }
    c.className = `cell ${'xo'[side]}${line.has(i) ? ' win' : i === last ? ' last' : ''}`;
    if (line.has(i)) c.style.setProperty('--n', order.indexOf(i));
  }
  if (landed) drop(cells[last]);
  if (!line.size || !$('board').querySelector('.strike')) strike($('board'), room.size, result?.line);
  drawn = moves;
  if (picked >= 0 && (now.has(picked) || !myTurn())) unpick();
  $('board').classList.toggle('done', line.size > 0);
  $('board').classList.toggle('can', myTurn());
  $('board').dataset.me = 'xo'[mySeat()] ?? '';
  drawMap();
}

const myTurn = () => room?.status === 'playing' && !room.toss && !room.paused && room.turn === mySeat();

function drawRoom() {
  const seat = mySeat();
  const { seats, status, result, bot } = room;
  const group = room.mode !== 'duel';
  const joined = isJoined();
  drawBoard();

  // Giải chưa có ván nào thì không có ghế để hiện
  $('players').hidden = room.tour && status === 'waiting';
  $('players').replaceChildren(...[0, 1].map((i) => {
    const s = seats[i];
    const { toss } = room, turn = status === 'playing' && !toss && room.turn === i;
    const note = !s ? 'Đang chờ người chơi' : !s.online ? 'Mất kết nối' : s.id === 'bot' ? `Mức ${LEVEL[bot]}` : s.id === me && !(room.bank && status === 'playing' && !toss) ? 'Bạn' : toss ? 'X hay O?' : room.bank && status === 'playing' ? `Còn ${timeText(room.bank[i])}` : i ? 'Cầm O' : 'Cầm X';
    const won = status === 'over' && result.winner === i;
    const p = el('div', { className: `player ${toss ? '' : 'xo'[i]}${turn ? ' turn' : ''}${won ? ' won' : ''}` }, el('span', { className: `tile${toss ? ' unknown' : ''}` }, toss ? '?' : mark(i)), el('b', { textContent: s?.name ?? 'Ghế trống' }), el('small', { textContent: note, className: room.bank && status === 'playing' && !toss ? 'time' : '' }));
    const num = el('span', { className: 'num', textContent: s?.score ?? '' });
    num.title = group ? 'Điểm' : 'Số ván thắng';
    p.append(num);
    if (turn && room.timer) p.append(el('span', { className: 'bar', id: 'bar' }));
    return p;
  }));

  const nm = (i) => seats[i]?.name ?? (i ? 'O' : 'X');
  let text;
  if (status === 'waiting') {
    text = !room.tour ? 'Đang chờ đối thủ' : { open: `Đang gom người: ${room.joined}/${room.cap}`, running: 'Đang chờ người chơi nối lại', done: 'Giải đã kết thúc' }[room.phase];
  }
  else if (status === 'playing') {
    text = seat < 0 ? `${joined && !knockedOut() ? 'Bạn đang chờ lượt' : 'Bạn đang xem'}. ${nm(room.turn)} đang nghĩ` : room.turn === seat ? 'Tới lượt bạn' : bot ? 'Máy đang nghĩ…' : `Chờ ${nm(room.turn)} đánh`;
    if (room.toss) text = mustThrow() ? 'Bạn ra gì nào?' : 'Đang oẳn tù tì';
    else if (room.paused) text = 'Đang tạm dừng';
    else if (room.undo === seat && seat >= 0) text = 'Đã xin đi lại, chờ đối thủ trả lời';
  } else if (result.winner < 0) text = 'Hòa, kín bàn rồi!';
  else {
    const why = { five: 'đủ năm quân', resign: 'đối thủ đầu hàng', timeout: 'đối thủ hết giờ', left: 'đối thủ rời phòng' }[result.reason];
    const lost = { five: 'Bạn thua ván này', resign: 'Bạn đã đầu hàng', timeout: 'Bạn thua vì hết giờ', left: 'Bạn thua ván này' }[result.reason];
    text = seat < 0 ? `${'XO'[result.winner]} thắng: ${why}` : seat === result.winner ? `Bạn thắng: ${why}` : lost;
    if (seat >= 0 && !bot && room.votes[1 - seat] && !room.votes[seat]) text += '. Đối thủ muốn chơi ván mới';
  }
  const count = el('span', { id: 'count' });
  count.setAttribute('aria-hidden', 'true');
  $('status').replaceChildren(el('span', { textContent: text }), count);
  $('status').className = `status${myTurn() || mustThrow() ? ' mine' : ''}${status === 'over' ? ' over' : ''}`;
  tick();
  document.title = myTurn() ? `Tới lượt bạn | ${TITLE}` : mustThrow() ? `Oẳn tù tì! | ${TITLE}` : TITLE;

  const full = seats.every(Boolean);
  const rematch = !group && status === 'over' && seat >= 0 && full;
  $('rematch').hidden = !rematch || resultOn; // Bảng kết quả đã có nút này
  $('rematch').disabled = room.votes[seat] === true;
  $('rematch').textContent = room.votes[seat] ? 'Chờ đối thủ…' : 'Ván mới';
  $('sit').hidden = room.tour ? joined || room.phase !== 'open' : group ? joined : seat >= 0 || full;
  $('sit').textContent = room.tour ? 'Tham gia giải' : group ? 'Vào hàng chờ đánh' : 'Vào chơi';
  $('stand').hidden = !(group && joined && !(seat >= 0 && status === 'playing') && !(room.tour && room.phase === 'running'));
  $('undo').hidden = $('resign').hidden = !(status === 'playing' && seat >= 0 && !room.toss);
  $('undo').disabled = room.moves.length <= seat || room.undo !== null || !!room.paused;
  $('pause').hidden = $('undo').hidden;
  $('pause').disabled = !!room.paused || room.pausesLeft[seat] === 0;
  $('pause').title = room.pausesLeft[seat] === 0 ? 'Bạn đã dùng hết lượt tạm dừng của ván này' : 'Tạm dừng';
  drawPause(seat);
  drawToss();
  $('ask').hidden = !(seat >= 0 && room.undo === 1 - seat);

  $('wait').hidden = !(status === 'waiting' && (room.tour ? room.phase === 'open' : joined));
  const host = room.host === me;
  $('wait-note').textContent = !room.tour ? 'Có người vào là ván bắt đầu ngay.'
    : host ? `Đủ ${room.cap} người thì tự bắt đầu.` : `Đủ ${room.cap} người hoặc chủ phòng bấm thì bắt đầu.`;
  $('joiners').hidden = !room.tour;
  if (room.tour) $('joiners').replaceChildren(...room.table.filter((p) => !p.gone).map((p) => el('li', { className: p.id === me ? 'mine' : '' },
    el('b', { textContent: p.name }), p.id === room.host ? ' chủ phòng' : p.id === me ? ' bạn' : p.online ? '' : ' mất kết nối')));
  $('begin').hidden = !(room.tour && host && room.phase === 'open' && room.joined >= 2);
  $('room-code').textContent = $('wait-code').textContent = room.code;
  $('room-rule').textContent = [group && `${room.tour ? 'Giải' : 'Xoay vòng kiểu'} ${MODE[room.mode]}${room.laps ? ` ${room.laps} lượt` : ''}, ${splitText(room)}`, sizeText(room), room.block2 ? 'luật chặn hai đầu' : 'luật tự do', paceText(room), room.private && 'phòng riêng'].filter(Boolean).join(', ');
  $('copy-play').hidden = (full && !group) || !$('wait').hidden || (room.tour && room.phase !== 'open');
  $('watchers').title = $('watchers').textContent = room.watchers.length ? `Khán giả (${room.watchers.length}): ${room.watchers.map((w) => w.name + (w.id === me ? ' (bạn)' : '')).join(', ')}` : 'Chưa có khán giả';
  drawGames(group);
  drawRanking(group);
  drawGuess(seat);
  drawCup();
  drawPodium(host);
  $('feel').hidden = status === 'waiting';
  drawResult(group, rematch);
  if (status === 'playing' && !room.toss && coarse()) tip('pinch', 'Chụm hai ngón để phóng to, vuốt để dời bàn.');
}

// Che bàn khi tạm dừng để không ai ngồi tính thêm nước
function drawPause(seat) {
  const { paused, seats, pausesLeft } = room, was = !$('paused').hidden;
  $('paused').hidden = !paused;
  $('board').classList.toggle('covered', !!paused || !!room.toss);
  if (!paused) return;
  const mine = paused.by === seat, name = seats[paused.by]?.name;
  $('paused-note').replaceChildren(el('span', { textContent: mine ? 'Đồng hồ đang đứng yên.' : `${name} bấm dừng, chờ ${name} đánh tiếp.` }),
    el('span', { id: 'paused-left' }),
    el('span', { textContent: mine && !room.bot ? (pausesLeft[seat] ? `Ván này bạn còn ${pausesLeft[seat]} lần dừng.` : 'Đây là lần dừng cuối của bạn trong ván này.') : '' }));
  $('resume').hidden = !mine;
  tick();
  if (mine && !was) $('resume').focus({ preventScroll: true });
}

// ---------- oẳn tù tì ----------

const mustThrow = () => room?.toss?.stage === 'pick' && mySeat() >= 0 && room.hand === null;
const BEAT = 650, OPEN = BEAT * 3; // Ba nhịp hô rồi mới lật tay
const CHANT = ['Oẳn tù tì', 'ra cái gì', 'ra cái này!'];
const LOT = 2700, LOT_END = 4500; // Bốc thăm: lúc bắt đầu và lúc dừng, tính từ khi hô
let tossKey = '', tossAt = 0, tossPhase = '', tossTimers = [], tossSecond = 0;
const throws = HANDS.map(([label], h) => {
  const b = el('button', { type: 'button', className: 'throw', onclick: () => {
    if (!mustThrow()) return;
    room.hand = h; // Hiện ngay, khỏi chờ mạng
    note(520, 0, .08);
    drawRoom();
    send({ t: 'hand', h });
  } }, drawHand(POSES[h]), el('b', { textContent: label }), el('small', { textContent: `thắng ${HANDS[(h + 2) % 3][0]}` }));
  return b;
});
$('throws').append(...throws);

function phaseAt(ms) {
  const { stage, winner, lot } = room.toss;
  if (stage === 'pick') return 'pick';
  if (ms < OPEN) return `beat${Math.floor(Math.max(0, ms) / BEAT)}`;
  return lot ? (ms < LOT ? 'draw' : ms < LOT_END ? 'spin' : 'final') : winner < 0 ? 'draw' : 'final';
}

function drawToss() {
  const { toss } = room;
  $('toss').hidden = !toss;
  if (!toss) { stopToss(); return; }
  const key = [room.code, room.no, room.ver, toss.round, toss.stage].join();
  if (key !== tossKey) {
    stopToss();
    tossKey = key;
    tossAt = Date.now() - toss.age;
    // Vào giữa chừng thì bỏ qua các mốc đã qua
    const at = (ms, fn) => { if (ms >= toss.age) tossTimers.push(setTimeout(fn, ms - toss.age)); };
    if (toss.stage === 'show') {
      for (const ms of [0, BEAT, 2 * BEAT, OPEN, ...(toss.lot ? [LOT, LOT_END] : [])]) at(ms, () => { paintToss(ms); tossSound(); });
      // Bốc thăm: đèn nhảy qua lại, chậm dần rồi dừng ở người được chọn
      const N = 11;
      if (toss.lot) for (let k = 0; k < N; k++) at(LOT + (LOT_END - LOT - 150) * (k / (N - 1)) ** 1.8, () => {
        fighters.forEach((f, i) => f.classList.toggle('spot', i === (toss.winner + N - 1 - k) % 2));
        note(600 + k * 25, 0, .05);
      });
    }
  }
  paintToss(Date.now() - tossAt);
}
function stopToss() {
  tossTimers.forEach(clearTimeout);
  tossTimers = [];
  tossKey = tossPhase = '';
  tossSecond = 0;
}

const fighters = [...document.querySelectorAll('.fighter')];
fighters.forEach((f) => f.querySelector('i').append(drawHand('rock')));
function paintToss(ms) {
  const { toss, seats, hand } = room, seat = mySeat(), phase = phaseAt(ms);
  const open = ['draw', 'spin', 'final'].includes(phase), done = phase === 'final';
  const who = (i) => (i === seat ? 'Bạn' : seats[i].name);
  $('toss').dataset.phase = phase;
  $('toss').classList.toggle('watch', seat < 0);
  $('toss-sub').textContent = toss.round > 1 ? `Ra lại lần ${toss.round}` : 'Ai thắng được đi trước';
  fighters.forEach((f, i) => {
    f.querySelector('.hand').dataset.pose = open ? POSES[toss.hands[i]] : 'rock';
    f.querySelector('b').textContent = who(i);
    f.querySelector('small').textContent = open ? HANDS[toss.hands[i]][0] + (toss.auto[i] ? ', máy ra giúp' : '')
      : phase === 'pick' ? (toss.ready[i] || (i === seat && hand !== null) ? 'Đã chọn' : 'Đang chọn…') : '';
    f.classList.toggle('ready', phase === 'pick' && (toss.ready[i] || (i === seat && hand !== null)));
    f.classList.toggle('win', done && toss.winner === i);
    f.classList.toggle('lose', done && toss.winner === 1 - i);
    if (phase !== 'spin') f.classList.remove('spot');
  });
  throws.forEach((b, h) => {
    b.classList.toggle('mine', hand === h);
    b.setAttribute('aria-pressed', hand === h);
    b.disabled = !mustThrow();
  });
  let say, extra = '';
  if (phase === 'pick') say = seat < 0 ? 'Hai bên đang chọn' : hand === null ? 'Chọn đi nào!' : `Bạn ra ${HANDS[hand][0]}. Chờ ${seats[1 - seat].name}…`;
  else if (!open) say = CHANT[phase.at(-1)];
  else if (phase === 'spin') say = 'Bốc thăm…';
  else if (phase === 'draw') { say = 'Hòa!'; extra = toss.lot ? 'Hòa ba lần rồi, bốc thăm thôi' : 'Ra lại nào'; }
  else {
    const [w, verb] = HANDS[toss.hands[toss.winner]], l = HANDS[toss.hands[1 - toss.winner]][0];
    say = `${who(toss.winner)} đi trước!`;
    extra = toss.lot ? 'Bốc thăm trúng' : `${w} ${verb} ${l}`;
  }
  // Chữ mới thì thay cả thẻ để hiệu ứng bật lên chạy lại
  if ($('toss-say').textContent !== extra + say) {
    const p = el('p', { id: 'toss-say' }, el('small', { textContent: extra }), el('span', { textContent: say }));
    $('toss-say').replaceWith(p);
  }
  if (phase !== tossPhase && ms < OPEN + 200 && (phase === 'draw' || phase === 'final') && !calm()) {
    fighters[0].parentElement.animate([0, -9, 8, -6, 4, -2, 0].map((x) => ({ transform: `translate(${x}px, ${Math.abs(x) / 2}px)` })), { duration: 360 });
    if (seat >= 0) navigator.vibrate?.(60);
  }
  tossPhase = phase;
  tickToss();
}

function tossSound() {
  const { toss } = room, seat = mySeat();
  if (tossPhase.startsWith('beat')) {
    const n = Number(tossPhase.at(-1));
    note(110 + n * 25, 0, .22, 'sine');
    note(220 + n * 50, 0, .06, 'square');
  } else if (tossPhase === 'draw') [196, 185].forEach((f, i) => note(f, i * .12, .2));
  else if (tossPhase === 'final') (seat >= 0 && toss.winner !== seat ? [330, 262] : [523, 659, 784]).forEach((f, i) => note(f, i * .09, .22));
}

function tickToss() {
  const { toss } = room;
  if (toss?.stage !== 'pick') return;
  const left = Math.max(0, toss.total - (Date.now() - tossAt)), s = Math.ceil(left / 1000);
  $('toss-left').textContent = s;
  $('fuse').style.strokeDashoffset = 1 - left / toss.total;
  $('toss').classList.toggle('hot', s <= 3);
  if (s !== tossSecond && s <= 3 && s > 0 && mustThrow()) note(700 + (3 - s) * 120, 0, .07, 'square');
  tossSecond = s;
}

// Danh sách bàn để khán giả và người đang chờ chuyển qua lại
function drawGames(group) {
  const box = $('games');
  box.hidden = !group || inGame() || room.games.length < 2;
  if (box.hidden) return box.replaceChildren();
  const had = box.contains(document.activeElement) ? document.activeElement.dataset.no : null;
  box.replaceChildren(...room.games.map((g) => {
    const b = el('button', { type: 'button', onclick: () => send({ t: 'view', no: g.no }) },
      el('b', { textContent: `Bàn ${g.no}` }),
      el('span', { textContent: g.status === 'over' ? (g.winner < 0 ? 'Hòa' : `${g.names[g.winner]} thắng`) : `${g.names[0]} gặp ${g.names[1]}` }));
    b.dataset.no = g.no;
    b.setAttribute('aria-pressed', g.no === room.no);
    return b;
  }));
  if (had) box.querySelector(`[data-no="${had}"]`)?.focus();
}

function drawRanking(group) {
  $('ranking').hidden = !group || room.mode === 'cup' || (room.tour && room.phase === 'open');
  if ($('ranking').hidden) { $('rank').close(); return; }
  const playing = new Map(room.games.filter((g) => g.status === 'playing').flatMap((g) => g.ids.map((id) => [id, g.no])));
  const rows = (full) => room.table.map((p) => {
    const note = playing.has(p.id) ? (room.games.length > 1 ? `bàn ${playing.get(p.id)}` : 'đang đánh') : p.gone ? 'đã nghỉ' : p.online ? '' : 'mất kết nối';
    const line = el('div', {}, el('b', { textContent: p.id === me ? `${p.name} (bạn)` : p.name, title: p.name })), who = el('td', {}, line);
    if (note) line.append(el('small', { textContent: note }));
    return el('tr', { className: `${p.id === me ? 'me-row' : ''}${p.gone ? ' gone' : ''}` },
      el('td', { textContent: p.rank, className: p.rank === 1 && p.pts ? `first${room.phase === 'done' ? ' crown' : ''}` : '' }), who,
      ...(full ? [p.win, p.draw, p.loss] : [`${p.win}-${p.draw}-${p.loss}`]).map((v) => el('td', { textContent: v })), el('td', { textContent: p.pts }));
  });
  $('rows').replaceChildren(...rows(false));
  $('rank-rows').replaceChildren(...rows(true));
  const { progress } = room;
  $('rank-note').textContent = $('up-next').textContent = room.tour && room.phase === 'done' ? `Đã đánh xong ${progress.total} ván.`
    : room.tour ? `Đã xong ${progress.done}/${progress.total} ván.${room.waiting.length ? ` Đang chờ: ${room.waiting.join(', ')}` : ''}`
    : room.status === 'waiting' ? 'Cần ít nhất hai người để bắt đầu.'
    : room.waiting.length ? `Đang chờ: ${room.waiting.join(', ')}` : 'Không ai phải chờ.';
}

// Tới 60 giây thì đếm giây, dài hơn thì phút:giây
function timeText(ms) {
  const s = Math.ceil(ms / 1000);
  return s <= 60 ? `${s} giây` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function tick() {
  if (!room) return;
  tickToss();
  if (nextAt && $('count')) $('count').textContent = `Ghép ván mới trong ${Math.max(0, Math.ceil((nextAt - Date.now()) / 1000))} giây`;
  if (nextAt && !$('result').hidden) $('result-note').textContent = $('count').textContent;
  if (pauseEnd && $('paused-left')) {
    const s = Math.max(0, Math.ceil((pauseEnd - Date.now()) / 1000));
    $('paused-left').textContent = `Tự đánh tiếp sau ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }
  const bar = $('bar');
  if (!bar || deadline === null) return;
  const left = room.paused ? room.left : Math.max(0, deadline - Date.now());
  bar.style.width = `${(left / room.timer / 10)}%`;
  bar.classList.toggle('low', left < Math.min(room.total ? 30 : 10, room.timer / 3) * 1000);
  bar.parentElement.querySelector('small').textContent = `Còn ${timeText(left)}`;
}
setInterval(tick, 250);

// ---------- đánh cờ ----------

// ---------- phóng to, kéo bàn ----------

let zoom = 1, laid = [0, 0];
const CELL = 40; // Cỡ ô vừa ngón tay
// Phóng tối đa tới khi ô rộng khoảng 72px
const maxZoom = () => Math.max(2, Math.ceil(72 / (box.clientWidth / room.size)));
const box = $('scroll');
const coarse = () => matchMedia('(pointer: coarse)').matches;
const clampZoom = (z) => Math.min(maxZoom(), Math.max(1, z));
const center = () => [box.clientWidth / 2, box.clientHeight / 2];
// Giữ nguyên điểm trên bàn đang nằm ở from (tọa độ trong khung), đưa nó tới to
function setZoom(z, from = center(), to = from) {
  z = clampZoom(z);
  const side = box.clientWidth * zoom;
  const cx = (box.scrollLeft + from[0]) / side, cy = (box.scrollTop + from[1] - $('board').offsetTop) / side;
  zoom = z;
  laid = center();
  box.classList.toggle('zoomed', z > 1);
  $('board').style.width = `${z * 100}%`;
  $('board').classList.toggle('fine', cells[0]?.offsetWidth < 16);
  box.scrollTo(cx * box.clientWidth * z - to[0], cy * box.clientWidth * z - to[1] + $('board').offsetTop);
  $('zoom-out').disabled = z === 1;
  // Màn hình cảm ứng không có nút + và −, nên nút này đổi qua lại giữa hai mức
  $('zoom-fit').disabled = z === 1 && !coarse();
  const grow = z === 1 && coarse();
  $('zoom-fit').querySelector('use').setAttribute('href', grow ? '#i-zoom' : '#i-fit');
  $('zoom-fit').title = grow ? 'Phóng to' : 'Vừa khung';
  $('zoom-fit').setAttribute('aria-label', $('zoom-fit').title);
  $('zoom-in').disabled = z === maxZoom();
  drawMap();
}
// Bàn lớn thì mở sẵn ở mức ô đủ to để nhìn và bấm
function autoZoom() {
  setZoom(1);
  const cell = box.clientWidth / room.size;
  if (coarse() || box.clientHeight > box.clientWidth + 1) setZoom(Math.max(box.clientHeight / box.clientWidth, CELL / cell)); // Điện thoại: phủ kín khung cao
  else if (cell < 30) setZoom(36 / cell);
  const at = room.moves.at(-1);
  if (at !== undefined) reveal(at, true);
}
function reveal(i, always) {
  if (zoom === 1) return;
  const c = cells[i], pad = c.offsetWidth;
  const x = c.offsetLeft - box.scrollLeft, y = c.offsetTop - box.scrollTop;
  if (!always && x >= pad && y >= pad && x + 2 * pad <= box.clientWidth && y + 2 * pad <= box.clientHeight) return;
  box.scrollTo({
    left: c.offsetLeft + pad / 2 - box.clientWidth / 2, top: c.offsetTop + pad / 2 - box.clientHeight / 2,
    behavior: always || calm() ? 'auto' : 'smooth',
  });
}
$('zoom-in').onclick = () => {
  // Bàn lớn đang thu hết cỡ: nhảy thẳng tới mức ô dễ bấm, ngay chỗ vừa đánh
  if (zoom === 1 && box.clientWidth / room.size < 30) autoZoom();
  else setZoom(zoom * 1.4);
};
$('zoom-out').onclick = () => setZoom(zoom / 1.4 < 1.1 ? 1 : zoom / 1.4);
$('zoom-fit').onclick = () => {
  if (zoom > 1) return setZoom(1);
  autoZoom();
  if (zoom === 1) setZoom(2);
};

// Chụm hai ngón: trong lúc chụm chỉ co giãn hình cho mượt, nhấc tay mới dàn lại bàn
let pinch = null;
const inBox = (x, y) => { const r = box.getBoundingClientRect(); return [x - r.left - box.clientLeft, y - r.top - box.clientTop]; };
const span = ([a, b]) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
const middle = ([a, b]) => inBox((a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
function endPinch() {
  if (!pinch) return;
  const { z, from, to } = pinch;
  pinch = null;
  $('board').style.transform = $('board').style.transformOrigin = '';
  setZoom(z < 1.08 ? 1 : z, from, to);
}
box.addEventListener('touchstart', (e) => {
  if (e.touches.length !== 2) return endPinch();
  e.preventDefault();
  unpick();
  local.set('caro-tip-pinch', '1');
  const from = middle(e.touches);
  pinch = { gap: span(e.touches), base: zoom, z: zoom, from, to: from };
  $('board').style.transformOrigin = `${box.scrollLeft + from[0]}px ${box.scrollTop + from[1] - $('board').offsetTop}px`;
}, { passive: false });
box.addEventListener('touchmove', (e) => {
  if (!pinch || e.touches.length !== 2) return;
  if (e.cancelable) e.preventDefault();
  pinch.z = clampZoom(pinch.base * span(e.touches) / pinch.gap);
  pinch.to = middle(e.touches);
  $('board').style.transform = `translate(${pinch.to[0] - pinch.from[0]}px, ${pinch.to[1] - pinch.from[1]}px) scale(${pinch.z / pinch.base})`;
}, { passive: false });
for (const type of ['touchend', 'touchcancel']) box.addEventListener(type, endPinch);
box.addEventListener('gesturestart', (e) => e.preventDefault()); // Safari
// Chụm trên bàn di chuột tới trình duyệt dưới dạng cuộn kèm Ctrl
box.addEventListener('wheel', (e) => {
  if (!e.ctrlKey) return;
  e.preventDefault();
  setZoom(zoom * Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) * .01), inBox(e.clientX, e.clientY));
}, { passive: false });

// ---------- bản đồ thu nhỏ ----------

const map = $('map');
let mapQueued = false;
function drawMap() {
  if (mapQueued) return;
  mapQueued = true;
  requestAnimationFrame(() => { mapQueued = false; paintMap(); });
}
function paintMap() {
  map.hidden = !room || zoom === 1 || room.size < 30;
  if (map.hidden) return;
  const side = map.clientWidth, px = Math.round(side * devicePixelRatio);
  if (map.width !== px) map.width = map.height = px;
  // Tránh sang góc đối diện để không che mất góc dưới bên phải của bàn
  const rest = [box.scrollWidth - box.clientWidth, box.scrollHeight - box.clientHeight];
  map.classList.toggle('flip', box.scrollLeft > rest[0] / 2 && (rest[1] < 2 || box.scrollTop > rest[1] / 2));
  const g = map.getContext('2d'), unit = px / room.size, dot = Math.max(unit, 2.4 * devicePixelRatio);
  g.fillStyle = '#f3ecd9';
  g.fillRect(0, 0, px, px);
  const put = (i, color, d) => {
    g.fillStyle = color;
    g.fillRect(((i % room.size) + .5) * unit - d / 2, (Math.floor(i / room.size) + .5) * unit - d / 2, d, d);
  };
  const { moves } = room;
  if (moves.length) put(moves.at(-1), '#5cc4b6', dot * 3);
  moves.forEach((i, k) => put(i, k & 1 ? '#1f5bb0' : '#e5432d', dot));
  const at = px / box.scrollWidth, w = box.clientWidth * at, h = Math.min(px, box.clientHeight * at), x = box.scrollLeft * at, y = box.scrollTop * at;
  g.fillStyle = 'rgba(10, 58, 59, .16)';
  g.beginPath();
  g.rect(0, 0, px, px);
  g.rect(x, y, w, h);
  g.fill('evenodd');
  g.lineWidth = 2 * devicePixelRatio;
  g.strokeStyle = '#0a3a3b';
  g.strokeRect(x + g.lineWidth / 2, y + g.lineWidth / 2, w - g.lineWidth, h - g.lineWidth);
}
let mapIdle;
function wakeMap() {
  map.classList.add('awake');
  clearTimeout(mapIdle);
  mapIdle = setTimeout(() => map.classList.remove('awake'), 1500);
}
box.addEventListener('scroll', () => { wakeMap(); drawMap(); }, { passive: true });
function jump(e) {
  const r = map.getBoundingClientRect();
  box.scrollTo((e.clientX - r.left) / r.width * box.scrollWidth - box.clientWidth / 2, (e.clientY - r.top) / r.height * box.scrollWidth - box.clientHeight / 2);
}
map.onpointerdown = (e) => { wakeMap(); map.setPointerCapture(e.pointerId); jump(e); };
map.onpointermove = (e) => { if (map.hasPointerCapture(e.pointerId)) jump(e); };

// Kéo bàn bằng chuột (cảm ứng thì trình duyệt tự cuộn)
let drag = null, dragged = false;
box.addEventListener('pointerdown', (e) => {
  dragged = false;
  if (e.pointerType === 'mouse' && e.button === 0 && zoom > 1) drag = { x: e.clientX, y: e.clientY, l: box.scrollLeft, t: box.scrollTop };
});
addEventListener('pointermove', (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!dragged && Math.hypot(dx, dy) < 8) return;
  dragged = true;
  box.classList.add('dragging');
  box.scrollTo(drag.l - dx, drag.t - dy);
});
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => { drag = null; box.classList.remove('dragging'); });

// Ô quá nhỏ trên màn hình cảm ứng: chạm hai lần để khỏi đánh nhầm
const tiny = () => coarse() && cells[0]?.offsetWidth < 32;
// Mỗi mẹo chỉ nhắc một lần trên một máy
function tip(key, text) {
  if (local.get(`caro-tip-${key}`)) return;
  local.set(`caro-tip-${key}`, '1');
  toast(text);
}
// Đổi cỡ hay xoay máy: giữ nguyên chỗ đang xem ở giữa khung
window.addEventListener('resize', () => {
  const [ow, oh] = laid.map((v) => v * 2), [x, y] = center();
  laid = [x, y];
  if (!room || !ow) return;
  const k = (2 * x) / ow, left = box.scrollLeft, top = box.scrollTop;
  setZoom(zoom);
  if (zoom > 1) box.scrollTo((left + ow / 2) * k - x, (top + oh / 2) * k - y);
});
// Khung đổi dáng giữa điện thoại và màn hình rộng thì chọn lại mức phóng
matchMedia('(max-width: 560px)').addEventListener('change', () => { if (room) requestAnimationFrame(autoZoom); });
function unpick() { cells[picked]?.classList.remove('pick'); picked = -1; }

$('board').onclick = (e) => {
  if (dragged && e.detail > 0) { dragged = false; return; }
  const c = e.target.closest('.cell');
  if (!c || !myTurn()) return;
  const i = Number(c.dataset.i);
  if (room.moves.includes(i)) return;
  if (tiny() && e.detail > 0 && picked !== i) {
    unpick();
    picked = i;
    c.classList.add('pick');
    tip('tap', 'Ô đang nhỏ: chạm lần nữa để đánh.');
    return;
  }
  unpick();
  send({ t: 'move', i });
};
$('board').addEventListener('focusin', (e) => {
  const i = Number(e.target.dataset.i);
  if (!Number.isInteger(i)) return;
  cells[focusAt].tabIndex = -1;
  focusAt = i;
  cells[i].tabIndex = 0;
});
$('board').onkeydown = (e) => {
  const s = room.size, x = focusAt % s, y = (focusAt - x) / s;
  const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (!d) return;
  e.preventDefault();
  const X = x + d[0], Y = y + d[1];
  if (X >= 0 && Y >= 0 && X < s && Y < s) cells[Y * s + X].focus();
};

let worker = null, botAsked = -1;
function askBot() {
  if (!room.bot || room.status !== 'playing' || room.toss || room.paused || mySeat() < 0 || room.seats[room.turn]?.id !== 'bot' || botAsked === room.ver) return;
  botAsked = room.ver;
  if (!worker) {
    worker = new Worker('/bot-worker.js', { type: 'module' });
    worker.onerror = () => { worker = null; botAsked = -1; toast('Máy gặp trục trặc. Bấm “Đi lại” rồi đánh lại nhé.'); };
  }
  const code = room.code, started = Date.now();
  worker.onmessage = ({ data }) => {
    // Đánh quá nhanh thì khó theo dõi, nên chờ tối thiểu nửa giây
    setTimeout(() => {
      if (room?.code === code && room.ver === data.ver) send({ t: 'botmove', i: data.i, ver: data.ver });
    }, Math.max(0, 500 - (Date.now() - started)));
  };
  worker.postMessage({ size: room.size, block2: room.block2, moves: room.moves, level: room.bot, ver: room.ver });
}

$('rematch').onclick = $('result-again').onclick = () => send({ t: 'rematch' });
$('result-close').onclick = () => { hideResult(); drawRoom(); };
$('sit').onclick = () => send({ t: 'sit' });
$('stand').onclick = () => send({ t: 'stand' });
$('pause').onclick = () => send({ t: 'pause' });
$('resume').onclick = () => send({ t: 'resume' });
$('undo').onclick = () => send({ t: 'undo' });
$('undo-yes').onclick = () => send({ t: 'undoReply', ok: true });
$('undo-no').onclick = () => send({ t: 'undoReply', ok: false });
$('leave').onclick = leave;
$('resign').onclick = async () => {
  if (await confirmBox('Đầu hàng ván này?', 'Đối thủ sẽ được tính thắng.', 'Đầu hàng')) send({ t: 'resign' });
};

async function copy(suffix) {
  const url = `${location.origin}/#${room.code}${suffix}`;
  try { await navigator.clipboard.writeText(url); toast('Đã chép link'); } catch { prompt('Chép link này:', url); }
}
$('copy-play').onclick = () => copy('');
const canShare = navigator.share && matchMedia('(pointer: coarse)').matches;
if (canShare) $('wait-share').textContent = 'Gửi link mời';
$('wait-share').onclick = async () => {
  if (!canShare) return copy('');
  try { await navigator.share({ title: 'Caro', text: 'Vào đánh caro với mình', url: `${location.origin}/#${room.code}` }); } catch { /* người dùng đóng bảng chia sẻ */ }
};
$('copy-watch').onclick = () => copy('-xem');

// ---------- chat ----------

// Trên màn hình hẹp, chat là khung nổi mở bằng nút bong bóng
const narrow = matchMedia('(max-width: 860px)');
let unread = 0;
function drawUnread() {
  $('unread').hidden = !unread;
  $('unread').textContent = unread > 99 ? '99+' : unread;
  $('chat-open').setAttribute('aria-label', unread ? `Trò chuyện, ${unread} tin chưa đọc` : 'Trò chuyện');
}
const chatOpen = () => $('chat-box').classList.contains('open');
function openChat(on) {
  $('chat-box').classList.toggle('open', on);
  $('chat-open').hidden = on;
  if (on || !room) unread = 0;
  if (on) $('chat').scrollTop = $('chat').scrollHeight;
  drawUnread();
}
$('chat-open').onclick = () => { openChat(true); $('chat').focus({ preventScroll: true }); };
$('chat-close').onclick = () => { openChat(false); $('chat-open').focus(); };
$('chat-box').onkeydown = (e) => { if (e.key === 'Escape' && chatOpen()) $('chat-close').click(); };
// Màn hình hẹp: các nút của ván nằm chung một hàng ngay dưới bàn, nút tạm dừng lên thanh trên cùng.
// Màn hình rộng: tất cả sang cột bên để bàn cờ được cao hết màn hình
const placeActions = () => {
  const actions = document.querySelector('.actions');
  const under = document.querySelector('.under'), pause = $('pause');
  if (narrow.matches) {
    document.querySelector('.play').append(under);
    under.prepend(actions);
    $('sound').before(pause);
  } else {
    $('ask').after(actions, under);
    $('resign').after(pause);
  }
  pause.className = narrow.matches ? 'icon-btn' : 'btn';
};
placeActions();
narrow.onchange = () => { unread = 0; openChat(false); placeActions(); };
// Bàn phím ảo che đáy màn hình: đẩy khung chat lên trên nó
const view = window.visualViewport;
view?.addEventListener('resize', () => {
  $('chat-box').style.setProperty('--keys', `${Math.max(0, innerHeight - view.height - view.offsetTop)}px`);
  $('chat-box').style.setProperty('--room', `${view.height}px`);
});

function addChat({ from, seat, text }, fresh) {
  if (fresh && narrow.matches && !chatOpen()) { unread++; drawUnread(); note(700, 0, .06); }
  const list = $('chat');
  const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  list.append(el('li', {}, el('b', { className: 'xo'[seat] ?? '', textContent: `${from}: ` }), text));
  if (stick) list.scrollTop = list.scrollHeight;
}
$('say').onsubmit = (e) => {
  e.preventDefault();
  if (!$('text').value.trim() || !ready) return;
  send({ t: 'chat', text: $('text').value });
  $('text').value = '';
};

// ---------- âm thanh và hiệu ứng ----------

const roundName = (count) => ({ 1: 'Chung kết', 2: 'Bán kết', 4: 'Tứ kết' }[count] ?? `Vòng ${count * 2} người`);
// Đã thua trong nhánh loại trực tiếp và không còn trận nào
function knockedOut() {
  if (room.mode !== 'cup' || !room.bracket) return false;
  const all = [...room.bracket.rounds.flat(), ...(room.bracket.third ? [room.bracket.third] : [])];
  return !all.some((m) => m.win === null && m.ids.includes(me)) && all.some((m) => m.win !== null && !m.bye && m.ids[1 - m.win] === me);
}

function drawCup() {
  const cup = room.bracket;
  $('see-cup').hidden = $('podium-cup').hidden = !cup;
  if (!cup) return $('cup').close();
  const slot = (name, m, i) => el('span', { className: `slot${m.bye && name ? '' : m.win === i ? ' win' : m.win !== null ? ' out' : ''}${name ? '' : ' empty'}`, textContent: name ?? (m.bye ? 'Vào thẳng' : 'Chờ kết quả') });
  const card = (m) => {
    const c = el(m.no ? 'button' : 'div', { className: `match${m.no ? ' live' : ''}` }, slot(m.a, m, 0), slot(m.b, m, 1));
    if (m.no) {
      c.type = 'button';
      c.append(el('small', { textContent: inGame() && room.no === m.no ? 'Ván của bạn' : `Đang đánh ở bàn ${m.no}` }));
      c.onclick = () => { send({ t: 'view', no: m.no }); $('cup').close(); scrollTo(0, 0); };
    }
    return c;
  };
  $('rounds').replaceChildren(...cup.rounds.map((round) => el('div', { className: 'round' }, el('h3', { textContent: roundName(round.length) }),
    el('div', { className: 'matches' }, ...round.map((m) => el('div', { className: `tie${m.win === null ? '' : ' done'}` }, card(m)))))));
  $('third').hidden = !cup.third;
  if (cup.third) $('third').replaceChildren(el('h3', { textContent: 'Tranh hạng ba' }), card(cup.third));
}
$('see-cup').onclick = $('podium-cup').onclick = () => $('cup').showModal();
$('see-rank').onclick = () => $('rank').showModal();
$('rank-close').onclick = () => $('rank').close();
$('rank').onclick = (e) => { if (e.target === $('rank')) $('rank').close(); };
$('cup-close').onclick = () => $('cup').close();
$('cup').onclick = (e) => { if (e.target === $('cup')) $('cup').close(); };

// Bảng kết quả hiện sau khi vạch thắng chạy xong
let resultOn = false, resultTimer;
function hideResult() { clearTimeout(resultTimer); resultOn = false; }
function drawResult(group, rematch) {
  $('result').hidden = !(resultOn && room.status === 'over');
  $('result').closest('.play').classList.toggle('showing', !$('result').hidden);
  if ($('result').hidden) return;
  const { seats, result: { winner, reason }, votes } = room, seat = mySeat();
  $('result').classList.toggle('lost', winner < 0 || (seat >= 0 && winner === 1 - seat));
  $('result-h').textContent = winner < 0 ? 'Hòa' : seat < 0 ? `${seats[winner]?.name ?? 'XO'[winner]} thắng` : winner === seat ? 'Bạn thắng!' : 'Bạn thua';
  const by = { five: 'Đủ năm quân một hàng', resign: 'Đối thủ đầu hàng', timeout: 'Đối thủ hết giờ', left: 'Đối thủ rời phòng' };
  const lost = { five: 'Đối thủ đủ năm quân một hàng', resign: 'Bạn đã đầu hàng', timeout: 'Bạn hết giờ', left: 'Bạn đã rời ván' };
  $('result-why').textContent = `${winner < 0 ? 'Kín bàn rồi' : (seat >= 0 && winner !== seat ? lost : by)[reason]}, sau ${room.moves.length} nước`;
  $('result-score').replaceChildren(...[0, 1].map((i) => el('div', { className: `side-${'xo'[i]}${winner === i ? ' best' : ''}` },
    el('span', { className: `tile ${'xo'[i]}` }, mark(i)), el('b', { textContent: seats[i]?.name ?? 'Đã rời phòng' }),
    el('strong', { textContent: seats[i]?.score ?? '' }), el('small', { textContent: group && room.mode !== 'cup' ? 'điểm' : 'ván thắng' }))));
  $('result-note').textContent = seat >= 0 && !room.bot && votes[1 - seat] && !votes[seat] ? 'Đối thủ muốn chơi ván mới' : '';
  $('result-again').hidden = !rematch;
  $('result-again').disabled = $('rematch').disabled;
  $('result-again').textContent = $('rematch').textContent;
  tick();
}

function drawPodium(host) {
  $('podium').hidden = !(room.tour && room.phase === 'done' && room.status === 'waiting');
  if ($('podium').hidden) return;
  $('medals').replaceChildren(...room.podium.map((p) => el('li', { className: `medal m${p.rank}` },
    el('b', { textContent: ['Nhất', 'Nhì', 'Ba'][p.rank - 1] }), el('span', { textContent: p.name + (p.id === me ? ' (bạn)' : '') }))));
  $('again').hidden = !host;
}

function drawGuess(seat) {
  const { guesses, guess, guessOpen, status, result, fans, seats } = room;
  const total = guesses[0] + guesses[1];
  $('guess').hidden = seat >= 0 || status === 'waiting' || (!guessOpen && !total);
  if ($('guess').hidden) return;
  $('picks').replaceChildren(...[0, 1].map((i) => {
    const pct = total ? Math.round((guesses[i] / total) * 100) : 0;
    const b = el('button', { type: 'button', className: `pick-side ${'xo'[i]}`, disabled: !guessOpen, onclick: () => send({ t: 'guess', side: i }) },
      el('span', { className: 'tile' }, mark(i)), el('b', { textContent: seats[i]?.name ?? 'XO'[i] }), el('small', { textContent: total ? `${pct}%` : 'Chưa ai chọn' }));
    b.style.setProperty('--pct', `${pct}%`);
    b.setAttribute('aria-pressed', guess === i);
    return b;
  }));
  $('guess-note').textContent = status === 'over' && guess !== null && result.winner >= 0 ? (guess === result.winner ? 'Bạn đoán đúng!' : 'Bạn đoán sai rồi.')
    : guessOpen ? 'Khóa sau 10 nước, trước đó vẫn đổi được.' : `Đã khóa, ${total} người đoán.`;
  $('fans').textContent = fans.length ? `Đoán giỏi: ${fans.map((f) => `${f.name} ${f.right}/${f.total}`).join(', ')}` : '';
}

// ---------- cảm xúc ----------

function openFeel(on) {
  $('feel').classList.toggle('open', on);
  $('emotes').classList.toggle('live', on);
  $('emote-open').setAttribute('aria-expanded', on);
}
$('emote-open').onclick = () => openFeel(!$('feel').classList.contains('open'));
addEventListener('pointerdown', (e) => { if (!$('feel').contains(e.target)) openFeel(false); });
$('emotes').replaceChildren(...EMOTES.map(([kind, label], e) => {
  const b = el('button', { type: 'button', title: label, onclick: () => { send({ t: 'emote', e }); openFeel(false); } }, face(kind));
  b.setAttribute('aria-label', label);
  // Đứng yên cho đỡ rối, rê chuột vào mới cử động
  b.onpointerenter = b.onfocus = () => b.classList.add('live');
  b.onpointerleave = b.onblur = () => b.classList.remove('live');
  return b;
}));
function float({ e, name: who, seat }) {
  if (!room || !EMOTES[e]) return;
  const at = (seat >= 0 ? $('players').children[seat] : $('board').closest('.frame')).getBoundingClientRect();
  const f = el('div', { className: 'float live' }, face(EMOTES[e][0]), el('small', { textContent: who }));
  f.setAttribute('aria-hidden', 'true');
  f.style.left = `${at.left + at.width * (seat >= 0 ? .6 : .15 + Math.random() * .7)}px`;
  f.style.top = `${seat >= 0 ? at.bottom - 16 : Math.min(at.bottom, innerHeight) - 70}px`;
  document.body.append(f);
  setTimeout(() => f.remove(), 2600);
}
$('begin').onclick = () => send({ t: 'begin' });
$('again').onclick = () => send({ t: 'again' });

let sound = local.get('caro-sound') !== 'off', audio = null;
function drawSound() {
  $('sound').querySelector('use').setAttribute('href', sound ? '#i-sound' : '#i-mute');
  $('sound').title = sound ? 'Tắt âm thanh' : 'Bật âm thanh';
  $('sound').setAttribute('aria-pressed', sound);
}
drawSound();
$('sound').onclick = () => {
  sound = !sound;
  local.set('caro-sound', sound ? 'on' : 'off');
  drawSound();
  note(520, 0, .08);
};
// Trình duyệt chỉ cho phát tiếng sau lần bấm đầu tiên
addEventListener('pointerdown', () => { audio ??= window.AudioContext && new AudioContext(); audio?.resume(); });
function note(freq, at, len, type = 'triangle') {
  if (!sound || audio?.state !== 'running') return;
  const osc = audio.createOscillator(), gain = audio.createGain(), t = audio.currentTime + at;
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  gain.gain.setValueAtTime(.16, t);
  gain.gain.exponentialRampToValueAtTime(.001, t + len);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + len);
}

const startSound = () => [392, 523].forEach((f, i) => note(f, i * .1, .14));

function react(before) {
  if (room.moves.length > before.moves.length) {
    reveal(room.result?.line ? [...room.result.line].sort((a, b) => a - b)[2] : room.moves.at(-1));
    note(room.moves.length % 2 ? 420 : 330, 0, .09);
  }
  const live = (r) => r.status === 'playing' && !r.toss;
  if (!live(before) && live(room)) startSound();
  if (before.status !== 'playing' || room.status !== 'over') return;
  const { winner, line } = room.result, seat = mySeat();
  if (line && !calm()) $('board').closest('.frame').animate(
    [0, -5, 5, -4, 3, -1, 0].map((x) => ({ transform: `translate(${x}px, ${Math.abs(x) / 2}px)` })), { duration: 380, delay: 480 });
  hideResult();
  resultTimer = setTimeout(() => {
    if (room?.status !== 'over') return;
    resultOn = true;
    drawRoom();
    if (winner >= 0 && winner === seat) confetti(winner);
  }, line ? 1500 : 500);
  if (seat >= 0 && winner === 1 - seat) return [330, 262, 196].forEach((f, i) => note(f, .15 + i * .16, .25));
  [523, 659, 784, 1047].forEach((f, i) => note(f, .15 + i * .11, .3));
}

function confetti(side) {
  if (calm()) return;
  const box = el('div', { className: 'confetti' });
  for (let i = 0; i < 28; i++) {
    const bit = el('span', { className: 'xo'[i % 4 ? side : 1 - side] }, mark(i % 4 ? side : 1 - side));
    bit.style.cssText = `left:${Math.random() * 100}%;--s:${20 + Math.random() * 26}px;--r:${Math.random() * 720 - 360}deg;animation-delay:${Math.random() * .7}s;animation-duration:${1.8 + Math.random() * 1.2}s`;
    box.append(bit);
  }
  document.body.append(box);
  setTimeout(() => box.remove(), 4000);
}

// ---------- bàn cờ tự chơi ở sảnh ----------

function demo() {
  const size = 11, box = $('demo');
  const tiles = Array.from({ length: size * size }, (_, i) => {
    const c = el('span', { className: 'cell' });
    return c;
  });
  box.style.gridTemplate = `repeat(${size}, minmax(0, 1fr)) / repeat(${size}, minmax(0, 1fr))`;
  box.replaceChildren(...tiles);
  let moves = [60, 48];
  const draw = (i, side, fall) => { tiles[i].replaceChildren(mark(side)); tiles[i].className = `cell ${'xo'[side]}`; if (fall) drop(tiles[i]); };
  const reset = () => {
    tiles.forEach((c) => { c.replaceChildren(); c.className = 'cell'; });
    box.classList.remove('done');
    const spot = () => 36 + Math.floor(Math.random() * 5) + size * Math.floor(Math.random() * 4);
    const a = spot();
    let b = spot();
    while (b === a) b = spot();
    moves = [a, b];
    moves.forEach((i, k) => draw(i, k));
    strike(box, size, null);
  };
  reset();
  const still = calm();
  if (still) { for (const [i, side] of [[61, 0], [49, 1], [72, 0], [37, 1], [50, 0], [71, 1]]) if (!moves.includes(i)) draw(i, side); return; }
  const w = new Worker('/bot-worker.js', { type: 'module' });
  const ask = () => {
    if (room || document.hidden || !box.offsetWidth) return setTimeout(ask, 1000);
    w.postMessage({ size, block2: true, moves, level: moves.length % 2 ? 'easy' : 'medium', ver: 0, timeMs: 100 });
  };
  w.onmessage = ({ data: { i } }) => {
    const side = moves.length & 1;
    const board = new Uint8Array(size * size);
    moves.forEach((m, k) => { board[m] = (k & 1) + 1; });
    if (board[i] !== 0) { reset(); return setTimeout(ask, 700); }
    board[i] = side + 1;
    moves.push(i);
    draw(i, side, true);
    const line = findWin(board, size, i, true);
    if (line) strike(box, size, line);
    line?.sort((a, b) => a - b).forEach((c, n) => { tiles[c].classList.add('win'); tiles[c].style.setProperty('--n', n); });
    box.classList.toggle('done', !!line);
    if (line || moves.length > 70) setTimeout(() => { reset(); ask(); }, 3000);
    else setTimeout(ask, 650);
  };
  setTimeout(ask, 700);
}
demo();
connect();
