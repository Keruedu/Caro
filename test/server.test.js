import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';
import { startServer } from '../server/index.js';

async function setup(t, options = {}) {
  const srv = await startServer({ toss: false, ...options }); // Oẳn tù tì có bài thử riêng
  t.after(() => srv.stop());
  const client = async (name, token = randomUUID()) => {
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
    const c = { ws, token, room: null, lobby: null, chat: [], errors: [], closed: null, waiting: [] };
    const check = () => { c.waiting = c.waiting.filter((w) => !w()); };
    ws.on('message', (d) => {
      const m = JSON.parse(d);
      if (m.t === 'welcome') { c.id = m.id; c.build = m.build; }
      if (m.t === 'room') c.room = m;
      if (m.t === 'lobby') c.lobby = m;
      if (m.t === 'chat') c.chat.push(m.msg);
      if (m.t === 'error') c.errors.push(m.msg);
      check();
    });
    ws.on('close', (code) => { c.closed = code; check(); });
    c.send = (msg) => ws.send(JSON.stringify(msg));
    c.until = (fn, what = fn.toString()) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${name} chờ quá lâu: ${what}`)), 3000);
      const attempt = () => { if (!fn(c)) return false; clearTimeout(timer); resolve(c); return true; };
      if (!attempt()) c.waiting.push(attempt);
    });
    await new Promise((r) => ws.on('open', r));
    c.send({ t: 'hello', token, name });
    await c.until(() => c.id);
    return c;
  };
  return { srv, client };
}

// Hai người vào phòng, a cầm X
async function pair(client, create = {}) {
  const a = await client('An'), b = await client('Bình');
  a.send({ t: 'create', ...create });
  await a.until(() => a.room);
  b.send({ t: 'join', code: a.room.code });
  await Promise.all([a, b].map((c) => c.until(() => c.room?.status === 'playing')));
  return [a, b];
}

async function play(players, moves) {
  let n = players[0].room.moves.length;
  for (const i of moves) {
    players[n % 2].send({ t: 'move', i });
    n++;
    await Promise.all(players.map((p) => p.until(() => p.room.moves.length === n)));
  }
}

test('hai người chơi, khán giả xem trực tiếp, thắng rồi đổi bên', async (t) => {
  const { client } = await setup(t);
  const [a, b] = await pair(client);
  const v = await client('Khán giả');
  v.send({ t: 'join', code: a.room.code, watch: true });
  await a.until(() => a.room.watchers.length === 1);
  assert.equal(a.room.mode, 'duel');

  await play([a, b], [0, 30, 1, 31, 2, 32, 3, 33, 4]);
  await v.until(() => v.room.status === 'over');
  assert.deepEqual(v.room.result, { winner: 0, reason: 'five', line: [0, 1, 2, 3, 4] });
  assert.equal(v.room.seats[0].score, 1);

  a.send({ t: 'rematch' });
  await b.until(() => b.room.votes[0]);
  b.send({ t: 'rematch' });
  await v.until(() => v.room.status === 'playing');
  assert.deepEqual(v.room.seats.map((s) => s.name), ['Bình', 'An']);
  assert.equal(v.room.seats[1].score, 1);
});

test('chặn nước sai lượt, ô đã đánh, ngoài bàn và nước của khán giả', async (t) => {
  const { client } = await setup(t);
  const [a, b] = await pair(client);
  const v = await client('V');
  v.send({ t: 'join', code: a.room.code, watch: true });
  await v.until(() => v.room);
  b.send({ t: 'move', i: 5 });
  v.send({ t: 'move', i: 6 });
  v.send({ t: 'resign' });
  for (const i of [-1, 225, 1.5, '3', null]) a.send({ t: 'move', i });
  await play([a, b], [7]);
  b.send({ t: 'move', i: 7 });
  b.send({ t: 'botmove', i: 8, ver: b.room.ver });
  await play([a, b], [9]);
  assert.deepEqual(a.room.moves, [7, 9]);
  assert.equal(a.room.status, 'playing');
});

test('luật chặn hai đầu áp dụng theo tùy chọn phòng', async (t) => {
  const { client } = await setup(t);
  const moves = [16, 15, 17, 21, 18, 100, 19, 102, 20];
  const strict = await pair(client, { block2: true });
  await play(strict, moves);
  assert.equal(strict[0].room.status, 'playing');
  const free = await pair(client, { block2: false });
  await play(free, moves);
  assert.equal(free[0].room.status, 'over');
});

test('đánh với máy: chỉ nhận nước của máy đúng phiên bản, đi lại được ngay', async (t) => {
  const { client } = await setup(t);
  const a = await client('An');
  a.send({ t: 'create', bot: 'hard', side: 'X' });
  await a.until(() => a.room?.status === 'playing');
  a.send({ t: 'move', i: 112 });
  await a.until(() => a.room.moves.length === 1);
  const stale = a.room.ver;
  a.send({ t: 'move', i: 113 }); // không đánh hộ máy bằng move
  a.send({ t: 'undo' });
  await a.until(() => a.room.moves.length === 0);
  a.send({ t: 'move', i: 100 });
  await a.until(() => a.room.moves.length === 1);
  a.send({ t: 'botmove', i: 50, ver: stale });
  a.send({ t: 'botmove', i: 51, ver: a.room.ver });
  await a.until(() => a.room.moves.length === 2);
  assert.deepEqual(a.room.moves, [100, 51]);
  a.send({ t: 'resign' });
  await a.until(() => a.room.status === 'over');
  a.send({ t: 'rematch' });
  await a.until(() => a.room.status === 'playing');
  assert.equal(a.room.seats[0].id, 'bot');
});

test('xin đi lại cần đối thủ đồng ý', async (t) => {
  const { client } = await setup(t);
  const [a, b] = await pair(client);
  b.send({ t: 'undo' }); // chưa đánh nước nào
  await play([a, b], [1, 2]);
  a.send({ t: 'undo' });
  await b.until(() => b.room.undo === 0);
  a.send({ t: 'undoReply', ok: true }); // không tự duyệt được
  b.send({ t: 'undoReply', ok: false });
  await a.until(() => a.errors.length);
  assert.equal(a.room.moves.length, 2);
  a.send({ t: 'undo' });
  await b.until(() => b.room.undo === 0);
  b.send({ t: 'undoReply', ok: true });
  await a.until(() => a.room.moves.length === 0);
  assert.equal(a.room.turn, 0);
});

test('hết giờ thì thua', async (t) => {
  const { client } = await setup(t, { timeUnit: 5 });
  const [a] = await pair(client, { timer: 30 });
  await a.until(() => a.room.status === 'over');
  assert.equal(a.room.result.reason, 'timeout');
  assert.equal(a.room.result.winner, 1);
});

test('rớt mạng rồi vào lại vẫn giữ ghế; đi luôn thì bị xử thua', async (t) => {
  const { client } = await setup(t, { graceMs: 300 });
  const [a, b] = await pair(client);
  await play([a, b], [1]);
  b.ws.terminate();
  await a.until(() => a.room.seats[1].online === false);
  const b2 = await client('Bình', b.token);
  await b2.until(() => b2.room);
  assert.equal(b2.id, b.id);
  await play([a, b2], [2]);
  b2.ws.terminate();
  await a.until(() => a.room.status === 'over');
  assert.equal(a.room.result.reason, 'left');
  await a.until(() => a.room.seats[1] === null);
});

test('mở cùng phiên ở tab khác thì tab cũ bị thay', async (t) => {
  const { client } = await setup(t);
  const a = await client('An');
  await client('An', a.token);
  await a.until(() => a.closed === 4001);
});

test('khán giả vào thay ghế trống, phòng trống thì tự đóng', async (t) => {
  const { srv, client } = await setup(t);
  const [a, b] = await pair(client);
  const v = await client('V');
  v.send({ t: 'join', code: a.room.code }); // đủ người nên thành khán giả
  await v.until(() => v.room?.watchers.length === 1);
  v.send({ t: 'sit' });
  await v.until(() => v.errors.length);
  b.send({ t: 'leave' });
  await v.until(() => v.room.seats[1] === null);
  v.send({ t: 'sit' });
  await v.until(() => v.room.status === 'playing');
  assert.equal(v.room.seats[1].name, 'V');
  a.send({ t: 'leave' });
  v.send({ t: 'leave' });
  await v.until(() => v.lobby?.rooms.length === 0);
  assert.equal(srv.hub.rooms.size, 0);
});

test('chơi nhanh ghép hai người; phòng riêng không hiện ở sảnh', async (t) => {
  const { client } = await setup(t);
  const p = await client('Riêng');
  p.send({ t: 'create', private: true });
  await p.until(() => p.room);
  const a = await client('An'), b = await client('Bình');
  a.send({ t: 'quick' });
  await a.until(() => a.room);
  await b.until(() => b.lobby?.rooms.length === 1);
  assert.equal(b.lobby.rooms[0].code, a.room.code);
  b.send({ t: 'quick' });
  await a.until(() => a.room.status === 'playing');
});

test('chat tới cả phòng, tên và tin nhắn được làm sạch', async (t) => {
  const { client } = await setup(t);
  const a = await client('  A\n\u202eB  ' + 'x'.repeat(50));
  a.send({ t: 'create' });
  await a.until(() => a.room);
  assert.equal(a.room.seats[0].name.length, 20);
  assert.ok(!/[\n\u202e]/.test(a.room.seats[0].name));
  a.send({ t: 'chat', text: ' xin  chào ' });
  await a.until(() => a.chat.length);
  assert.equal(a.chat[0].text, 'xin chào');
});

test('gửi rác hoặc gửi dồn dập không làm sập server', async (t) => {
  const { client } = await setup(t);
  const a = await client('A');
  for (const raw of ['', 'null', '[]', '{', '{"t":1}', '{"t":"join","code":{}}', '{"t":"create","size":"9"}']) a.ws.send(raw);
  await a.until(() => a.room?.size === 15);
  for (let i = 0; i < 100; i++) a.send({ t: 'ping' });
  await a.until(() => a.closed === 1008);
  await client('B');
});

test('phục vụ file tĩnh, không lộ file ngoài public', async (t) => {
  const { srv } = await setup(t);
  const get = (p) => fetch(`http://127.0.0.1:${srv.port}${p}`).then((r) => r.status);
  assert.equal(await get('/healthz'), 200);
  assert.equal(await get('/shared/rules.js'), 200);
  assert.equal(await get('/%2e%2e/package.json'), 404);
  assert.equal(await get('/server/index.js'), 404);
});

// Người cầm X thắng nhanh ở hàng đầu
async function winAsX(clients, watcher) {
  const by = (i) => clients.find((c) => c.id === watcher.room.seats[i].id);
  const x = by(0), o = by(1);
  let n = 0;
  for (const i of [0, 60, 1, 61, 2, 62, 3, 63, 4]) {
    (n % 2 ? o : x).send({ t: 'move', i });
    n++;
    await watcher.until(() => watcher.room.moves.length === n, `nước ${n}`);
  }
  await watcher.until(() => watcher.room.status === 'over');
  return [x, o];
}
async function group(client, mode, names, boards, extra = {}) {
  const all = [];
  for (const n of names) {
    const c = await client(n);
    c.send(all.length ? { t: 'join', code: all[0].room.code } : { t: 'create', mode, boards, ...extra });
    await c.until(() => c.room);
    all.push(c);
  }
  await all[0].until(() => all[0].room.status === 'playing' && all[0].room.table.length === names.length);
  return all;
}
const names = (c) => c.room.seats.map((s) => s?.name);

test('xoay vòng: thắng ở lại, thua xuống cuối hàng, bảng xếp hạng cộng điểm', async (t) => {
  const { client } = await setup(t, { gapMs: 40 });
  const all = await group(client, 'king', ['A', 'B', 'C', 'D']);
  const a = all[0];
  assert.equal(a.room.mode, 'king');
  assert.deepEqual(names(a), ['A', 'B']);
  assert.deepEqual(a.room.waiting, ['C', 'D']);
  await winAsX(all, a);
  await a.until(() => a.room.status === 'playing');
  assert.deepEqual(names(a), ['C', 'A']); // người mới vào đi trước
  await winAsX(all, a); // C hạ A
  await a.until(() => a.room.status === 'playing');
  assert.deepEqual(names(a), ['D', 'C']);
  assert.deepEqual(a.room.table.map((p) => [p.name, p.pts]).slice(0, 2), [['C', 3], ['A', 3]]);
  all[2].send({ t: 'rematch' });
  all[2].send({ t: 'stand' });
  await all[2].until(() => all[2].errors.length); // đang đánh thì không nghỉ được
});

test('vòng tròn: sau đủ ván thì mọi cặp gặp nhau đúng một lần', async (t) => {
  const { client } = await setup(t, { gapMs: 30 });
  const all = await group(client, 'round', ['A', 'B', 'C', 'D']);
  const met = new Set();
  for (let k = 0; k < 6; k++) {
    await all[0].until(() => all[0].room.status === 'playing');
    met.add(names(all[0]).sort().join(''));
    await winAsX(all, all[0]);
  }
  assert.equal(met.size, 6);
  assert.equal(all[0].room.table.reduce((s, p) => s + p.pts, 0), 18);
});

test('xoay vòng: rời giữa ván bị thua, thiếu người thì chờ, có người vào thì chạy tiếp', async (t) => {
  const { client } = await setup(t, { gapMs: 30 });
  const [a, b] = await group(client, 'king', ['A', 'B']);
  const v = await client('V');
  v.send({ t: 'join', code: a.room.code, watch: true });
  await v.until(() => v.room?.watchers.length === 1);
  b.send({ t: 'leave' });
  await a.until(() => a.room.status === 'waiting');
  assert.deepEqual(names(a), ['A', undefined]);
  assert.deepEqual(a.room.table.map((p) => [p.name, p.win, p.loss, p.gone]), [['A', 1, 0, false], ['B', 0, 1, true]]);
  v.send({ t: 'sit' });
  await a.until(() => a.room.status === 'playing');
  assert.deepEqual(names(a), ['V', 'A']);
  await winAsX([a, v], a);
  a.send({ t: 'stand' });
  await v.until(() => v.room.status === 'waiting');
  assert.deepEqual(v.room.watchers.map((w) => w.name), ['A']);
  a.send({ t: 'leave' });
  v.send({ t: 'leave' });
  await v.until(() => v.lobby?.rooms.length === 0);
});

test('chơi nhanh không ghép vào phòng xoay vòng; cỡ bàn tùy chọn từ 10 tới 100', async (t) => {
  const { client } = await setup(t);
  const a = await client('A'), b = await client('B');
  a.send({ t: 'create', mode: 'round', size: 100 });
  await a.until(() => a.room);
  assert.equal(a.room.size, 100);
  b.send({ t: 'quick' });
  await b.until(() => b.room);
  assert.notEqual(b.room.code, a.room.code);
  for (const [size, want] of [[10, 10], [23, 23], [9, 15], [101, 15], [12.5, 15]]) {
    b.room = null;
    b.send({ t: 'create', size });
    await b.until(() => b.room);
    assert.equal(b.room.size, want);
  }
});

// Mọi bàn đang chạy: người cầm X thắng
async function winAll(all) {
  const by = new Map(all.map((c) => [c.id, c]));
  const games = all[0].room.games.filter((g) => g.status === 'playing');
  await Promise.all(games.map((g) => winAsX(all, by.get(g.ids[0]))));
  return games;
}

test('nhiều bàn: vòng tròn đánh song song, mỗi lượt mọi cặp gặp nhau đúng một lần', async (t) => {
  const { client } = await setup(t, { gapMs: 60 });
  const all = await group(client, 'round', ['A', 'B', 'C', 'D'], 10);
  await all[3].until(() => all[3].room.games.length === 2);
  const met = [];
  for (let k = 0; k < 3; k++) {
    await Promise.all(all.map((c) => c.until(() => c.room.status === 'playing' && c.room.games.length === 2 && c.room.games.every((g) => g.status === 'playing') && c.room.seats.some((s) => s.id === c.id))));
    met.push(...(await winAll(all)).map((g) => [...g.names].sort().join('')));
    // Mọi người đều phải thấy hết ván, kẻo vòng sau đọc nhầm trạng thái cũ
    await Promise.all(all.map((c) => c.until(() => !c.room.games.some((g) => g.status === 'playing'))));
  }
  assert.deepEqual(met.sort(), ['AB', 'AC', 'AD', 'BC', 'BD', 'CD']);
});

test('nhiều bàn: ván độc lập, khán giả chuyển bàn, nước đi chỉ gửi cho người đang nhìn', async (t) => {
  const { client } = await setup(t, { gapMs: 5000 });
  const all = await group(client, 'king', ['A', 'B', 'C', 'D', 'E'], 10);
  const [a, , c] = all;
  await c.until(() => c.room.games.length === 2 && c.room.seats.some((s) => s.id === c.id));
  assert.deepEqual(a.room.waiting, ['E']); // thắng ở lại luôn chừa người chờ
  const v = await client('V');
  v.send({ t: 'join', code: a.room.code, watch: true });
  await v.until(() => v.room?.no === 1);
  a.send({ t: 'move', i: 7 });
  await v.until(() => v.room.moves.length === 1);
  assert.equal(c.room.moves.length, 0);
  v.send({ t: 'view', no: 2 });
  await v.until(() => v.room.no === 2);
  assert.deepEqual(v.room.seats.map((s) => s.name), ['C', 'D']);
  a.send({ t: 'view', no: 2 }); // đang đánh thì không rời mắt khỏi bàn mình
  c.send({ t: 'move', i: 7 });
  await v.until(() => v.room.moves.length === 1);
  assert.equal(a.room.no, 1);
  c.send({ t: 'resign' });
  await a.until(() => a.room.table.find((p) => p.name === 'D').win === 1);
  assert.equal(a.room.status, 'playing');
});

test('nhiều bàn: người vào trễ được ghép ngay, không bắt cả phòng chờ', async (t) => {
  const { client } = await setup(t, { gapMs: 30 });
  const all = await group(client, 'round', ['A', 'B'], 10);
  for (let k = 0; k < 2; k++) {
    await all[0].until(() => all[0].room.status === 'playing');
    await winAsX(all, all[0]);
  }
  await all[0].until(() => all[0].room.status === 'playing');
  for (const n of ['C', 'D']) {
    const x = await client(n);
    x.send({ t: 'join', code: all[0].room.code });
    await x.until(() => x.room);
    all.push(x);
  }
  await all[2].until(() => all[2].room.games.length === 2);
  assert.deepEqual(names(all[2]).sort(), ['C', 'D']);
});

// Đánh tới khi giải xong; trả về số ván đã đánh. win(game) chọn bên thắng, mặc định X.
async function finishTour(all, win = () => 0) {
  const by = new Map(all.map((c) => [c.id, c]));
  const host = all[0];
  let games = 0;
  while (host.room.phase !== 'done') {
    const live = host.room.games.filter((g) => g.status === 'playing');
    for (const g of live) by.get(g.ids[1 - win(g)]).send({ t: 'resign' });
    games += live.length;
    const over = (g) => !host.room.games.some((x) => x.status === 'playing' && x.ids.join() === g.ids.join());
    await host.until(() => host.room.phase === 'done' || live.every(over), 'ván kết thúc');
    await host.until(() => host.room.phase === 'done' || host.room.games.some((g) => g.status === 'playing'), 'ván mới');
  }
  return games;
}

test('giải vòng tròn: đủ người mới bắt đầu, đủ lượt thì dừng và trao hạng, đấu lại được', async (t) => {
  const { client } = await setup(t, { gapMs: 20 });
  const order = ['A', 'B', 'C', 'D'];
  const all = [];
  for (const n of order) {
    const c = await client(n);
    c.send(all.length ? { t: 'join', code: all[0].room.code } : { t: 'create', mode: 'round', laps: 2, cap: 4, boards: 10 });
    await c.until(() => c.room);
    if (all.length < 3) assert.equal(c.room.phase, 'open');
    all.push(c);
  }
  await all[0].until(() => all[0].room.phase === 'running');
  const late = await client('E');
  late.send({ t: 'join', code: all[0].room.code });
  await late.until(() => late.room?.watchers.length === 1);
  late.send({ t: 'sit' });
  await late.until(() => late.errors.length);
  // Tên đứng trước luôn thắng: A > B > C > D
  const games = await finishTour(all, (g) => (g.names[0] < g.names[1] ? 0 : 1));
  assert.equal(games, 12);
  assert.deepEqual(all[0].room.podium.map((p) => [p.rank, p.name]), [[1, 'A'], [2, 'B'], [3, 'C']]);
  assert.deepEqual(all[0].room.progress, { done: 12, total: 12 });
  all[1].send({ t: 'again' }); // không phải chủ phòng
  all[3].send({ t: 'stand' });
  await all[0].until(() => all[0].room.joined === 3);
  assert.equal(all[0].room.phase, 'done');
  all[0].send({ t: 'again' });
  await all[0].until(() => all[0].room.phase === 'open');
  assert.equal(all[0].room.table.length, 3);
  late.send({ t: 'sit' });
  await all[0].until(() => all[0].room.phase === 'running');
});

for (const n of [2, 3, 5, 6, 8]) {
  test(`loại trực tiếp ${n} người: thua là bị loại, có tranh hạng ba`, async (t) => {
    const { client } = await setup(t, { gapMs: 10 });
    const all = [];
    for (let i = 0; i < n; i++) {
      const c = await client(`P${i}`);
      c.send(i ? { t: 'join', code: all[0].room.code } : { t: 'create', mode: 'cup', cap: 20, boards: 10 });
      await c.until(() => c.room);
      all.push(c);
    }
    await all[0].until(() => all[0].room.joined === n);
    all[1].send({ t: 'begin' }); // chỉ chủ phòng được bắt đầu sớm
    all[0].send({ t: 'begin' });
    await all[0].until(() => all[0].room.phase === 'running');
    const games = await finishTour(all, (g) => (g.names[0] < g.names[1] ? 0 : 1));
    // n - 1 trận loại, cộng trận tranh hạng ba khi có đủ hai người thua bán kết
    assert.equal(games, n - 1 + (n > 3 ? 1 : 0));
    const { podium, bracket } = all[0].room;
    assert.equal(podium[0].name, 'P0');
    assert.equal(podium.length, Math.min(3, n));
    assert.equal(new Set(podium.map((p) => p.id)).size, podium.length);
    assert.equal(bracket.rounds.at(-1).length, 1);
  });
}

test('bỏ giải giữa chừng: đối thủ được xử thắng, giải vẫn kết thúc', async (t) => {
  const { client } = await setup(t, { gapMs: 10 });
  for (const [mode, laps] of [['round', 1], ['cup', 0]]) {
    const all = await group(client, mode, ['A', 'B', 'C', 'D'], 10, { laps, cap: 4 });
    all[3].send({ t: 'leave' });
    await all[0].until(() => all[0].room.table.find((p) => p.name === 'D').gone);
    await finishTour(all.slice(0, 3), (g) => (g.names[0] < g.names[1] ? 0 : 1));
    assert.equal(all[0].room.podium[0].name, 'A');
    if (mode === 'round') {
      assert.deepEqual(all[0].room.table.map((p) => [p.name, p.win, p.loss]), [['A', 3, 0], ['B', 2, 1], ['C', 1, 2], ['D', 0, 3]]);
    }
    all[0].send({ t: 'leave' });
    await all[1].until(() => all[1].room.host !== all[0].id);
  }
});

test('khán giả dự đoán: khóa sau 10 nước, tính đúng sai; người chơi không đoán được', async (t) => {
  const { client } = await setup(t);
  const [a, b] = await pair(client);
  const v = await client('V'), w = await client('W');
  for (const c of [v, w]) c.send({ t: 'join', code: a.room.code, watch: true });
  await a.until(() => a.room.watchers.length === 2);
  a.send({ t: 'guess', side: 0 });
  v.send({ t: 'guess', side: 1 });
  v.send({ t: 'guess', side: 0 });
  w.send({ t: 'guess', side: 1 });
  w.send({ t: 'guess', side: 7 });
  await a.until(() => a.room.guesses[0] === 1 && a.room.guesses[1] === 1);
  await v.until(() => v.room.guess === 0);
  await play([a, b], [0, 30, 2, 32, 4, 34, 6, 36, 60, 90]);
  await v.until(() => !v.room.guessOpen);
  v.send({ t: 'guess', side: 1 });
  b.send({ t: 'resign' });
  await v.until(() => v.room.status === 'over');
  assert.deepEqual(v.room.fans.map((f) => [f.name, f.right, f.total]), [['V', 1, 1], ['W', 0, 1]]);
});

test('cảm xúc tới người cùng bàn, bị giới hạn tần suất', async (t) => {
  const { client } = await setup(t);
  const [a, b] = await pair(client);
  const got = [];
  b.ws.on('message', (d) => { const m = JSON.parse(d); if (m.t === 'emote') got.push(m); });
  for (const e of [99, -1, 'x', 2, 3]) a.send({ t: 'emote', e });
  a.send({ t: 'chat', text: 'xong' });
  await b.until(() => b.chat.length);
  assert.deepEqual(got.map((m) => [m.e, m.seat, m.name]), [[2, 0, 'An']]);
});

test('trang và server cùng mã bản dựng', async (t) => {
  const { srv, client } = await setup(t);
  const html = await fetch(`http://127.0.0.1:${srv.port}/`).then((r) => r.text());
  const build = html.match(/name="build" content="([\w-]{12})"/)?.[1];
  assert.ok(build);
  assert.equal((await client('A')).build, build);
});

test('tạm dừng: đồng hồ đứng, không đánh được, chỉ người dừng cho chạy tiếp, tối đa hai lần', async (t) => {
  const { client } = await setup(t, { timeUnit: 20 }); // 30 giây của ván thành 600 ms, 5 phút dừng thành 6 giây
  const [a, b] = await pair(client, { timer: 30 });
  a.send({ t: 'pause' });
  await b.until(() => b.room.paused);
  assert.equal(b.room.paused.by, 0);
  const left = b.room.left;
  assert.ok(left > 0 && left <= 600);
  a.send({ t: 'move', i: 5 });
  a.send({ t: 'undo' });
  b.send({ t: 'resume' }); // Không phải người bấm dừng
  await new Promise((r) => setTimeout(r, 900)); // Lâu hơn hạn của nước đi
  a.send({ t: 'chat', text: 'x' });
  await a.until(() => a.chat.length === 1);
  assert.equal(a.room.status, 'playing');
  assert.ok(a.room.paused);
  assert.equal(a.room.moves.length, 0);
  a.send({ t: 'resume' });
  await a.until(() => !a.room.paused);
  assert.ok(a.room.left <= left, 'không được cộng thêm giờ');
  a.send({ t: 'pause' });
  await a.until(() => a.room.paused);
  assert.deepEqual(a.room.pausesLeft, [0, 2]);
  a.send({ t: 'resume' });
  await a.until(() => !a.room.paused);
  a.send({ t: 'pause' }); // Hết lượt dừng
  await a.until(() => a.room.status === 'over');
  assert.equal(a.room.result.reason, 'timeout');
});

test('tạm dừng quá lâu thì ván tự chạy tiếp; đang dừng vẫn đầu hàng được', async (t) => {
  const { client } = await setup(t, { timeUnit: 1 }); // 5 phút thành 300 ms
  const [a, b] = await pair(client);
  a.send({ t: 'pause' });
  await b.until(() => b.room.paused);
  await b.until(() => !b.room.paused);
  await play([a, b], [3]);
  b.send({ t: 'pause' });
  await a.until(() => a.room.paused);
  a.send({ t: 'resign' });
  await a.until(() => a.room.status === 'over');
  assert.equal(a.room.paused, null);
  assert.equal(a.room.result.winner, 1);
});

test('đánh với máy: tạm dừng không giới hạn, máy không đánh khi đang dừng', async (t) => {
  const { client } = await setup(t);
  const a = await client('An');
  a.send({ t: 'create', bot: 'easy' });
  await a.until(() => a.room?.status === 'playing');
  a.send({ t: 'move', i: 0 });
  await a.until(() => a.room.moves.length === 1);
  const old = a.room.ver;
  for (let n = 0; n < 3; n++) {
    a.send({ t: 'pause' });
    await a.until(() => a.room.paused);
    a.send({ t: 'botmove', i: 9, ver: a.room.ver });
    a.send({ t: 'resume' });
    await a.until(() => !a.room.paused);
  }
  a.send({ t: 'botmove', i: 9, ver: old });
  assert.equal(a.room.moves.length, 1);
  a.send({ t: 'botmove', i: 10, ver: a.room.ver });
  await a.until(() => a.room.moves.length === 2);
  assert.equal(a.room.moves[1], 10);
});

// ---------- oẳn tù tì: 0 kéo, 1 búa, 2 bao ----------

const TOSS = { toss: true, showMs: 30 };

test('oẳn tù tì: giữ kín tay tới lúc lật, người thắng cầm X, ván sau đổi bên', async (t) => {
  const { client } = await setup(t, { ...TOSS, showMs: 200 });
  const [a, b] = await pair(client);
  const v = await client('Khách xem');
  v.send({ t: 'join', code: a.room.code, watch: true });
  await v.until(() => v.room?.toss);
  for (const m of [{ t: 'move', i: 1 }, { t: 'pause' }, { t: 'resign' }, { t: 'hand', h: 9 }]) a.send(m);
  v.send({ t: 'guess', side: 0 });
  v.send({ t: 'hand', h: 1 });
  a.send({ t: 'hand', h: 0 });
  await Promise.all([a, b, v].map((c) => c.until(() => c.room.toss.ready[0])));
  assert.equal(a.room.hand, 0);
  a.send({ t: 'hand', h: 2 }); // Đã ra rồi thì không đổi được
  for (const c of [b, v]) {
    assert.equal(c.room.hand, null);
    assert.equal(c.room.toss.hands, undefined, 'lộ tay của đối thủ');
    assert.deepEqual(c.room.toss.ready, [true, false]);
  }
  b.send({ t: 'hand', h: 1 }); // Búa đập kéo
  await v.until(() => v.room.toss?.stage === 'show');
  assert.deepEqual([v.room.toss.hands, v.room.toss.winner, v.room.toss.auto], [[0, 1], 1, [false, false]]);
  await Promise.all([a, b].map((c) => c.until(() => !c.room.toss)));
  assert.deepEqual(a.room.seats.map((s) => s.id), [b.id, a.id]);
  assert.deepEqual([a.room.status, a.room.moves, a.room.guesses], ['playing', [], [0, 0]]);
  await play([b, a], [0]);
  b.send({ t: 'resign' });
  await a.until(() => a.room.status === 'over');
  a.send({ t: 'rematch' });
  b.send({ t: 'rematch' });
  await a.until(() => a.room.status === 'playing');
  assert.equal(a.room.toss, undefined);
  assert.equal(a.room.seats[0].id, a.id);
});

test('oẳn tù tì: đủ chín cách ra, hòa thì ra lại, hòa ba lần thì bốc thăm', async (t) => {
  const { client } = await setup(t, TOSS);
  await Promise.all([0, 1, 2].flatMap((x) => [0, 1, 2].map(async (y) => {
    const [a, b] = await pair(client);
    for (let round = 1; round <= (x === y ? 3 : 1); round++) {
      await a.until(() => a.room.toss?.round === round && a.room.toss.stage === 'pick');
      a.send({ t: 'hand', h: x });
      b.send({ t: 'hand', h: y });
      await a.until(() => a.room.toss?.round === round && a.room.toss.stage === 'show');
    }
    const { winner, lot } = a.room.toss;
    if (x === y) assert.ok(lot && (winner === 0 || winner === 1));
    else assert.equal(winner, { '10': 0, '21': 0, '02': 0 }[`${x}${y}`] ?? 1, `${x} gặp ${y}`);
    await a.until(() => !a.room.toss);
    assert.equal(a.room.seats[0].id, [a, b][winner].id);
  })));
});

test('oẳn tù tì: hết giờ thì máy ra giúp; rời lúc này không bị tính thua', async (t) => {
  const { client } = await setup(t, { ...TOSS, timeUnit: 20 });
  const [a, b] = await pair(client);
  a.send({ t: 'hand', h: 1 });
  await a.until(() => a.room.toss?.stage === 'show');
  assert.deepEqual(a.room.toss.auto, [false, true]);
  const [c, d] = await pair(client);
  d.send({ t: 'leave' });
  await c.until(() => c.room.status === 'waiting');
  assert.equal(c.room.toss, undefined);
  assert.equal(c.room.seats[0].score, 0);
  await new Promise((r) => setTimeout(r, 300)); // Đồng hồ cũ không được làm gì nữa
  assert.equal(c.room.status, 'waiting');
  const e = await client('E');
  e.send({ t: 'join', code: c.room.code });
  await e.until(() => e.room?.toss);
  assert.ok(b.room);
});

test('oẳn tù tì với máy chỉ khi chọn ngẫu nhiên', async (t) => {
  const { client } = await setup(t, TOSS);
  const a = await client('A');
  a.send({ t: 'create', bot: 'easy', side: 'O' });
  await a.until(() => a.room);
  assert.equal(a.room.toss, undefined);
  a.send({ t: 'create', bot: 'easy', side: 'random' });
  await a.until(() => a.room.toss);
  assert.deepEqual(a.room.toss.ready, [false, true]);
  for (let n = 0; n < 4 && a.room.toss; n++) {
    a.send({ t: 'hand', h: n % 3 });
    await a.until(() => a.room.toss?.stage !== 'pick');
    await a.until(() => a.room.toss?.stage !== 'show');
  }
  assert.equal(a.room.status, 'playing');
});

test('vòng tròn hai lượt: lượt về đổi bên, ngang nhau mới oẳn tù tì', async (t) => {
  const { client } = await setup(t, { ...TOSS, gapMs: 10 });
  const ps = [await client('A'), await client('B'), await client('C')];
  ps[0].send({ t: 'create', mode: 'round', laps: 2, cap: 3 });
  await ps[0].until(() => ps[0].room);
  const opened = [];
  const seen = new Set();
  let tosses = 0;
  ps[1].send({ t: 'join', code: ps[0].room.code });
  await ps[0].until(() => ps[0].room.joined === 2);
  ps[2].send({ t: 'join', code: ps[0].room.code });
  for (let n = 0; n < 6; n++) {
    await ps[0].until(() => ps[0].room.status === 'playing' && ps[0].room.progress.done === n);
    if (ps[0].room.toss) tosses++;
    for (let k = 0; ps[0].room.toss && k < 4; k++) {
      const r = ps[0].room.toss.round;
      const [x, o] = ps[0].room.seats.map((s) => ps.find((p) => p.id === s.id));
      x.send({ t: 'hand', h: 0 });
      o.send({ t: 'hand', h: 1 });
      await ps[0].until(() => !ps[0].room.toss || ps[0].room.toss.round > r);
    }
    const [x, o] = ps[0].room.seats.map((s) => s.id);
    opened.push(`${x} ${o}`);
    assert.ok(!seen.has(`${x} ${o}`), 'lượt về chưa đổi bên');
    seen.add(`${x} ${o}`);
    ps.find((p) => p.id === x).send({ t: 'resign' });
    await ps[0].until(() => ps[0].room.progress.done === n + 1);
  }
  assert.equal(seen.size, 6);
  assert.ok(tosses >= 1 && tosses <= 3, `oẳn tù tì ${tosses} lần`);
});

test('chừa người ngồi chờ: 8 người chừa 2 thì đánh 3 bàn, ai chờ lâu thì vào trước', async (t) => {
  for (const mode of ['round', 'king']) {
    const { client } = await setup(t, { gapMs: 30 });
    const all = await group(client, mode, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'], 10, { bench: 2 });
    const a = all[0];
    // Bàn mở dần lúc mọi người lần lượt vào, đủ 8 người thì đúng 3 bàn
    await a.until(() => a.room.games.length === 3);
    assert.equal(a.room.bench, 2);
    assert.equal(a.room.waiting.length, 2);
    const waited = a.room.waiting;
    const no = a.room.no;
    all.find((c) => c.id === a.room.seats[0].id).send({ t: 'resign' });
    await a.until(() => a.room.games.some((g) => g.status === 'playing' && g.names.includes(waited[0])));
    assert.ok(a.room.games.length <= 3 && a.room.waiting.length >= 2, `${mode} ${no}`);
  }
});

test('chừa người ngồi chờ: lẻ thì thêm một người chờ, thiếu người vẫn có một bàn; giải loại trực tiếp cũng theo', async (t) => {
  const { client } = await setup(t, { gapMs: 30 });
  const seven = await group(client, 'round', ['A', 'B', 'C', 'D', 'E', 'F', 'G'], 10, { bench: 2 });
  await seven[0].until(() => seven[0].room.games.length === 2);
  assert.equal(seven[0].room.waiting.length, 3);
  const few = await group(client, 'round', ['A', 'B', 'C'], 10, { bench: 5 });
  assert.equal(few[0].room.games.length, 1);
  const cup = await group(client, 'cup', ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'], 10, { bench: 2, cap: 8 });
  assert.equal(cup[0].room.games.length, 3);
  assert.equal(cup[0].room.waiting.length, 2);
});

test('giờ tùy chỉnh: nhận trong khoảng cho phép, ngoài khoảng thì không giới hạn', async (t) => {
  const { client } = await setup(t);
  const a = await client('A');
  for (const [create, timer, total] of [
    [{ timer: 45 }, 45, false], [{ timer: 4 }, 0, false], [{ timer: 601 }, 0, false], [{ timer: '60' }, 0, false],
    [{ timer: 600, total: true }, 600, true], [{ timer: 59, total: true }, 0, true], [{ timer: 7201, total: true }, 0, true],
    [{ timer: 600, total: true, bot: 'easy', side: 'X' }, 0, false],
  ]) {
    const old = a.room?.code;
    a.send({ t: 'create', ...create });
    await a.until(() => a.room && a.room.code !== old);
    assert.deepEqual([a.room.timer, a.room.total], [timer, total], JSON.stringify(create));
  }
});

test('tổng thời gian: chỉ trừ giờ người đang nghĩ, dừng và đi lại không cộng thêm, hết quỹ thì thua', async (t) => {
  const { client } = await setup(t, { timeUnit: 10 }); // 60 "giây" = 600 ms
  const [a, b] = await pair(client, { timer: 60, total: true });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  assert.equal(a.room.bank[1], 600);
  await wait(150);
  a.send({ t: 'move', i: 0 });
  await a.until(() => a.room.moves.length === 1);
  const [x1, o1] = a.room.bank;
  assert.ok(x1 <= 450 && x1 > 250, `X còn ${x1}`);
  assert.ok(o1 > 540, `O còn ${o1}`);
  // Tạm dừng: đồng hồ đứng
  b.send({ t: 'pause' });
  await b.until(() => b.room.paused);
  const held = b.room.bank[1];
  await wait(150);
  b.send({ t: 'resume' });
  await b.until(() => !b.room.paused);
  assert.ok(Math.abs(b.room.bank[1] - held) < 40);
  b.send({ t: 'move', i: 20 });
  await a.until(() => a.room.moves.length === 2);
  assert.ok(Math.abs(a.room.bank[0] - x1) < 40, 'X không mất giờ lúc O nghĩ');
  // Đi lại: giờ đã dùng không được trả lại
  await wait(80);
  b.send({ t: 'undo' });
  await a.until(() => a.room.undo === 1);
  a.send({ t: 'undoReply', ok: true });
  await a.until(() => a.room.moves.length === 1);
  assert.ok(a.room.bank[0] <= x1 - 70);
  b.send({ t: 'move', i: 21 });
  // X hết quỹ sớm hơn một lượt đầy đủ
  await a.until(() => a.room.status === 'over');
  assert.deepEqual([a.room.result.winner, a.room.result.reason], [1, 'timeout']);
  assert.equal(a.room.bank[0], 0);
  // Ván mới thì đầy lại
  a.send({ t: 'rematch' });
  b.send({ t: 'rematch' });
  await a.until(() => a.room.status === 'playing');
  assert.equal(a.room.bank[1], 600);
});

test('bàn vô hạn: đánh sát mép thì nới, quân giữ nguyên thế, thắng ngang qua chỗ nới, ván sau về cỡ đầu', async (t) => {
  const { client } = await setup(t);
  const [a, b] = await pair(client, { endless: true });
  assert.deepEqual([a.room.endless, a.room.size, a.room.origin], [true, 20, [0, 0]]);
  const at = (x, y) => (y + a.room.origin[1]) * a.room.size + x + a.room.origin[0]; // Tọa độ tính theo bàn ban đầu
  const go = async (c, x, y) => {
    const n = a.room.moves.length + 1;
    c.send({ t: 'move', i: at(x, y) });
    await Promise.all([a, b].map((p) => p.until(() => p.room.moves.length === n)));
    assert.equal(a.room.moves.at(-1), at(x, y));
  };
  await go(a, 10, 10);
  assert.equal(a.room.size, 20); // còn xa mép
  await go(b, 0, 0);
  assert.equal(a.room.size, 25);
  assert.deepEqual(a.room.origin, [5, 5]);
  // X đi một hàng vượt ra ngoài mép phải của bàn ban đầu
  for (let k = 0; k < 5; k++) {
    await go(a, 18 + k, 10);
    if (k < 4) await go(b, 0, 2 * k + 2);
  }
  assert.equal(a.room.status, 'over');
  assert.deepEqual(a.room.result.line.map((i) => i % a.room.size - a.room.origin[0]), [18, 19, 20, 21, 22]);
  a.send({ t: 'rematch' });
  b.send({ t: 'rematch' });
  await a.until(() => a.room.status === 'playing');
  assert.deepEqual([a.room.size, a.room.origin], [20, [0, 0]]);
});
