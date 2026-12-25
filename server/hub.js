// Trạng thái phòng chơi và giao thức WebSocket. Server là nơi quyết định mọi nước đi hợp lệ.
import { randomBytes, randomInt } from 'node:crypto';
import { findWin, SIZES } from '../public/shared/rules.js';

const LEVELS = ['easy', 'medium', 'hard'];
const TIMERS = [0, 30, 60];
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const BOT_ID = 'bot';

const cleanText = (v, max) =>
  (typeof v === 'string' ? v : '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();

export class Hub {
  constructor({ graceMs = 60_000, maxRooms = 500, maxUsers = 2000, timeUnit = 1000 } = {}) {
    Object.assign(this, { graceMs, maxRooms, maxUsers, timeUnit });
    this.users = new Map(); // token -> user
    this.rooms = new Map(); // code -> room
    this.lobbyTimer = null;
  }

  // ---------- kết nối ----------

  connect(ws) {
    let user = null;
    let tokens = 30;
    let last = Date.now();

    ws.on('message', (raw, isBinary) => {
      const now = Date.now();
      tokens = Math.min(30, tokens + ((now - last) / 1000) * 10);
      last = now;
      if (--tokens < 0) return ws.close(1008, 'rate limit');
      let m;
      try { m = isBinary ? null : JSON.parse(raw.toString()); } catch { m = null; }
      if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
      if (!user) {
        if (m.t === 'hello') user = this.hello(ws, m);
        return;
      }
      if (user.ws === ws) this.handle(user, m);
    });
    ws.on('close', () => { if (user && user.ws === ws) this.disconnected(user); });
    ws.on('error', () => {});
  }

  hello(ws, m) {
    if (typeof m.token !== 'string' || !/^[\w-]{16,64}$/.test(m.token)) { ws.close(1008, 'bad token'); return null; }
    let user = this.users.get(m.token);
    if (user) {
      clearTimeout(user.grace);
      const old = user.ws;
      user.ws = ws;
      if (old) old.close(4001, 'replaced');
    } else {
      if (this.users.size >= this.maxUsers) { ws.close(1013, 'full'); return null; }
      user = { token: m.token, id: randomBytes(6).toString('hex'), name: 'Khách', ws, room: null, grace: null, chatAt: 0 };
      this.users.set(m.token, user);
    }
    user.name = cleanText(m.name, 20) || user.name;
    this.send(user, { t: 'welcome', id: user.id, name: user.name, room: user.room?.code ?? null });
    if (user.room) {
      this.send(user, { t: 'chatlog', log: user.room.chat });
      this.sync(user.room);
    } else this.send(user, this.lobbyState());
    this.lobbyChanged();
    return user;
  }

  disconnected(user) {
    user.ws = null;
    if (!user.room) this.users.delete(user.token);
    else {
      user.grace = setTimeout(() => {
        this.leave(user);
        this.users.delete(user.token);
      }, this.graceMs);
      user.grace.unref(); // Không giữ tiến trình sống khi server đang tắt
      this.sync(user.room);
    }
    this.lobbyChanged();
  }

  send(user, msg) {
    if (user.ws?.readyState === 1) user.ws.send(JSON.stringify(msg));
  }

  fail(user, msg) { this.send(user, { t: 'error', msg }); }

  // ---------- điều phối tin nhắn ----------

  handle(user, m) {
    const room = user.room;
    const seat = room ? room.seats.findIndex((s) => s?.id === user.id) : -1;
    switch (m.t) {
      case 'ping': return this.send(user, { t: 'pong' });
      case 'name': return this.rename(user, m.name);
      case 'create': return this.create(user, m);
      case 'quick': return this.quick(user);
      case 'join': return this.join(user, m.code, m.watch === true);
      case 'leave': this.leave(user); return this.send(user, this.lobbyState());
    }
    if (!room) return;
    switch (m.t) {
      case 'chat': return this.say(user, m.text);
      case 'sit': return this.sit(user, room);
    }
    if (seat < 0) return;
    switch (m.t) {
      case 'move':
        if (room.turn === seat) this.move(room, m.i);
        return;
      case 'botmove':
        // Trình duyệt của người chơi tính nước cho máy; ver chặn kết quả đã cũ.
        if (room.bot && room.seats[room.turn]?.id === BOT_ID && m.ver === room.ver) this.move(room, m.i);
        return;
      case 'undo': return this.undo(room, seat);
      case 'undoReply': return this.undoReply(room, seat, m.ok === true);
      case 'resign':
        if (room.status === 'playing') this.finish(room, 1 - seat, 'resign');
        return;
      case 'rematch': return this.rematch(room, user);
    }
  }

  rename(user, name) {
    name = cleanText(name, 20);
    if (!name || name === user.name) return;
    user.name = name;
    if (user.room) {
      for (const s of user.room.seats) if (s?.id === user.id) s.name = name;
      this.sync(user.room);
    }
    this.lobbyChanged();
  }

  // ---------- phòng ----------

  create(user, m) {
    if (this.rooms.size >= this.maxRooms) return this.fail(user, 'Máy chủ đang đầy phòng, thử lại sau nhé.');
    this.leave(user);
    let code;
    do code = Array.from({ length: 5 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join(''); while (this.rooms.has(code));
    const bot = LEVELS.includes(m.bot) ? m.bot : null;
    const room = {
      code, bot,
      size: SIZES.includes(m.size) ? m.size : 15,
      block2: m.block2 !== false,
      timer: !bot && TIMERS.includes(m.timer) ? m.timer : 0,
      private: m.private === true,
      members: new Set(), seats: [null, null], chat: [],
      status: 'waiting', turn: 0, moves: [], board: null, ver: 0,
      result: null, undo: null, votes: new Set(), clock: null, deadline: 0,
    };
    this.rooms.set(code, room);
    const side = m.side === 'O' ? 1 : m.side === 'random' ? randomInt(2) : 0;
    if (bot) room.seats[1 - side] = { id: BOT_ID, name: 'Máy', score: 0 };
    this.enter(user, room);
    this.sit(user, room, side);
  }

  quick(user) {
    for (const r of this.rooms.values()) {
      if (r.private || r.bot || r === user.room || r.status === 'playing') continue;
      const seated = r.seats.filter(Boolean);
      if (seated.length === 1 && this.online(r, seated[0].id)) return this.join(user, r.code, false);
    }
    this.create(user, { size: 15, block2: true, timer: 60 });
  }

  join(user, code, watch) {
    const room = this.rooms.get(typeof code === 'string' ? code.trim().toUpperCase() : '');
    if (!room) {
      this.fail(user, 'Không tìm thấy phòng này. Có thể phòng đã đóng.');
      return this.send(user, { t: 'noroom' });
    }
    if (user.room !== room) {
      this.leave(user);
      this.enter(user, room);
    }
    if (!watch && room.seats.includes(null) && !room.seats.some((s) => s?.id === user.id)) this.sit(user, room);
    else this.sync(room);
  }

  enter(user, room) {
    room.members.add(user);
    user.room = room;
    this.send(user, { t: 'chatlog', log: room.chat });
    this.lobbyChanged();
  }

  leave(user) {
    const room = user.room;
    if (!room) return;
    clearTimeout(user.grace);
    room.members.delete(user);
    user.room = null;
    const seat = room.seats.findIndex((s) => s?.id === user.id);
    if (seat >= 0) {
      if (room.status === 'playing') this.finish(room, 1 - seat, 'left');
      room.seats[seat] = null;
      room.votes.clear();
    }
    // Phòng chỉ còn người đã mất kết nối thì đóng luôn
    if (![...room.members].some((u) => u.ws)) this.close(room);
    else this.sync(room);
    this.lobbyChanged();
  }

  close(room) {
    clearTimeout(room.clock);
    this.rooms.delete(room.code);
    for (const u of room.members) {
      u.room = null;
      if (!u.ws) { clearTimeout(u.grace); this.users.delete(u.token); }
    }
    room.members.clear();
  }

  sit(user, room, want) {
    if (room.seats.some((s) => s?.id === user.id)) return;
    const seat = want ?? room.seats.indexOf(null);
    if (seat < 0 || room.seats[seat]) return this.fail(user, 'Phòng đã đủ hai người chơi.');
    room.seats[seat] = { id: user.id, name: user.name, score: 0 };
    if (room.seats.every(Boolean)) this.start(room);
    this.sync(room);
    this.lobbyChanged();
  }

  // ---------- ván đấu ----------

  start(room) {
    Object.assign(room, {
      status: 'playing', turn: 0, moves: [], board: new Uint8Array(room.size ** 2),
      result: null, undo: null, ver: room.ver + 1,
    });
    room.votes.clear();
    this.arm(room);
  }

  arm(room) {
    clearTimeout(room.clock);
    room.deadline = 0;
    if (!room.timer || room.status !== 'playing') return;
    const ms = room.timer * this.timeUnit;
    room.deadline = Date.now() + ms;
    room.clock = setTimeout(() => this.finish(room, 1 - room.turn, 'timeout'), ms);
    room.clock.unref();
  }

  move(room, i) {
    if (room.status !== 'playing' || !Number.isInteger(i) || i < 0 || i >= room.board.length || room.board[i]) return;
    const side = room.turn;
    room.board[i] = side + 1;
    room.moves.push(i);
    room.ver++;
    room.undo = null;
    const line = findWin(room.board, room.size, i, room.block2);
    if (line) return this.finish(room, side, 'five', line);
    if (room.moves.length === room.board.length) return this.finish(room, -1, 'full');
    room.turn = 1 - side;
    this.arm(room);
    this.sync(room);
    if (room.moves.length === 1) this.lobbyChanged();
  }

  finish(room, winner, reason, line = null) {
    if (room.status !== 'playing') return;
    room.status = 'over';
    room.result = { winner, reason, line };
    room.undo = null;
    room.ver++;
    this.arm(room);
    if (winner >= 0 && room.seats[winner]) room.seats[winner].score++;
    this.sync(room);
    this.lobbyChanged();
  }

  undo(room, seat) {
    // Chỉ xin đi lại được khi mình đã đánh ít nhất một nước
    if (room.status !== 'playing' || room.undo !== null || room.moves.length <= seat) return;
    if (room.bot) return this.takeBack(room, seat);
    room.undo = seat;
    this.sync(room);
  }

  undoReply(room, seat, ok) {
    if (room.undo === null || room.undo === seat) return;
    const asker = room.undo;
    room.undo = null;
    if (ok) this.takeBack(room, asker);
    else {
      this.sync(room);
      const user = [...room.members].find((u) => u.id === room.seats[asker]?.id);
      if (user) this.fail(user, 'Đối thủ không đồng ý cho đi lại.');
    }
  }

  takeBack(room, seat) {
    do {
      room.board[room.moves.pop()] = 0;
      room.turn = room.moves.length & 1;
    } while (room.turn !== seat);
    room.ver++;
    this.arm(room);
    this.sync(room);
  }

  rematch(room, user) {
    if (room.status !== 'over' || !room.seats.every(Boolean)) return;
    room.votes.add(user.id);
    if (room.seats.every((s) => s.id === BOT_ID || room.votes.has(s.id))) {
      room.seats.reverse(); // Đổi bên sau mỗi ván
      this.start(room);
      this.lobbyChanged();
    }
    this.sync(room);
  }

  // ---------- chat & đồng bộ ----------

  say(user, text) {
    text = cleanText(text, 200);
    const now = Date.now();
    if (!text || now - user.chatAt < 400) return;
    user.chatAt = now;
    const room = user.room;
    const msg = { from: user.name, id: user.id, seat: room.seats.findIndex((s) => s?.id === user.id), text };
    room.chat.push(msg);
    if (room.chat.length > 50) room.chat.shift();
    for (const u of room.members) this.send(u, { t: 'chat', msg });
  }

  online(room, id) {
    return id === BOT_ID || [...room.members].some((u) => u.id === id && u.ws);
  }

  sync(room) {
    const seated = new Set(room.seats.map((s) => s?.id));
    const state = {
      t: 'room', code: room.code, size: room.size, block2: room.block2, timer: room.timer, bot: room.bot, private: room.private,
      status: room.status, turn: room.turn, moves: room.moves, ver: room.ver, result: room.result, undo: room.undo,
      votes: room.seats.map((s) => !!s && room.votes.has(s.id)),
      left: room.deadline ? Math.max(0, room.deadline - Date.now()) : null,
      seats: room.seats.map((s) => s && { ...s, online: this.online(room, s.id) }),
      watchers: [...room.members].filter((u) => u.ws && !seated.has(u.id)).map((u) => ({ id: u.id, name: u.name })),
    };
    for (const u of room.members) this.send(u, state);
  }

  lobbyState() {
    const rooms = [...this.rooms.values()].filter((r) => !r.private).slice(-60).reverse().map((r) => ({
      code: r.code, size: r.size, block2: r.block2, timer: r.timer, bot: r.bot, status: r.status,
      seats: r.seats.map((s) => s && s.name),
      watchers: [...r.members].filter((u) => u.ws && !r.seats.some((s) => s?.id === u.id)).length,
    }));
    let online = 0;
    for (const u of this.users.values()) if (u.ws) online++;
    return { t: 'lobby', rooms, online };
  }

  lobbyChanged() {
    this.lobbyTimer ??= setTimeout(() => {
      this.lobbyTimer = null;
      const state = this.lobbyState();
      for (const u of this.users.values()) if (!u.room) this.send(u, state);
    }, 250);
  }
}
