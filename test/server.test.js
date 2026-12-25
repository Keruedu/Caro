import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { randomUUID } from 'node:crypto';
import { startServer } from '../server/index.js';

async function setup(t, options = {}) {
  const srv = await startServer(options);
  t.after(() => srv.stop());
  const client = async (name, token = randomUUID()) => {
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
    const c = { ws, token, room: null, lobby: null, chat: [], errors: [], closed: null, waiting: [] };
    const check = () => { c.waiting = c.waiting.filter((w) => !w()); };
    ws.on('message', (d) => {
      const m = JSON.parse(d);
      if (m.t === 'welcome') c.id = m.id;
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
