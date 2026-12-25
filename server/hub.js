// Trạng thái phòng chơi và giao thức WebSocket. Server là nơi quyết định mọi nước đi hợp lệ.
import { randomBytes, randomInt } from 'node:crypto';
import { findWin, MIN_SIZE, MAX_SIZE } from '../public/shared/rules.js';

const LEVELS = ['easy', 'medium', 'hard'];
const TIMERS = [0, 30, 60];
// duel: hai người. king: thắng ở lại, thua xuống cuối hàng. round: lần lượt ai cũng gặp ai.
const MODES = ['duel', 'king', 'round'];
const MAX_PLAYERS = 20;
const MAX_BOARDS = MAX_PLAYERS / 2;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const BOT_ID = 'bot';

const cleanText = (v, max) =>
  (typeof v === 'string' ? v : '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();

export class Hub {
  constructor({ graceMs = 60_000, maxRooms = 500, maxUsers = 2000, timeUnit = 1000, gapMs = 6000 } = {}) {
    Object.assign(this, { graceMs, maxRooms, maxUsers, timeUnit, gapMs });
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
      user = { token: m.token, id: randomBytes(6).toString('hex'), name: 'Khách', ws, room: null, grace: null, chatAt: 0, viewNo: 0 };
      this.users.set(m.token, user);
    }
    user.name = cleanText(m.name, 20) || user.name;
    this.send(user, { t: 'welcome', id: user.id, name: user.name, room: user.room?.code ?? null });
    if (user.room) {
      this.send(user, { t: 'chatlog', log: user.room.chat });
      if (!this.poke(user.room)) this.sync(user.room);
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
    const game = room ? this.gameOf(room, user.id) : null; // Ván người này đang ngồi
    const seat = game ? game.seats.findIndex((s) => s?.id === user.id) : -1;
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
      case 'stand': return this.stand(user, room);
      case 'view': return this.view(user, room, m.no);
    }
    if (seat < 0) return;
    switch (m.t) {
      case 'move':
        if (game.turn === seat) this.move(game, m.i);
        return;
      case 'botmove':
        // Trình duyệt của người chơi tính nước cho máy; ver chặn kết quả đã cũ.
        if (room.bot && room.seats[room.turn]?.id === BOT_ID && m.ver === room.ver) this.move(room, m.i);
        return;
      case 'undo': return this.undo(game, seat);
      case 'undoReply': return this.undoReply(game, seat, m.ok === true);
      case 'resign':
        if (game.status === 'playing') this.finish(game, 1 - seat, 'resign');
        return;
      case 'rematch': return this.rematch(room, user);
    }
  }

  rename(user, name) {
    name = cleanText(name, 20);
    if (!name || name === user.name) return;
    user.name = name;
    if (user.room) {
      for (const s of [...user.room.seats, ...user.room.table, ...user.room.games.flatMap((g) => g.seats)]) if (s?.id === user.id) s.name = name;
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
      mode: !bot && MODES.includes(m.mode) ? m.mode : 'duel',
      size: Number.isInteger(m.size) && m.size >= MIN_SIZE && m.size <= MAX_SIZE ? m.size : 15,
      block2: m.block2 !== false,
      timer: !bot && TIMERS.includes(m.timer) ? m.timer : 0,
      private: m.private === true,
      members: new Set(), seats: [null, null], chat: [],
      status: 'waiting', turn: 0, moves: [], board: null, ver: 0,
      result: null, undo: null, votes: new Set(), clock: null, deadline: 0,
      // Chỉ dùng cho phòng xoay vòng: queue là thứ tự ưu tiên của mọi người đang tham gia,
      // games là các ván đang chạy, mỗi ván có seats, moves, turn... riêng như một phòng hai người
      boards: Number.isInteger(m.boards) && m.boards >= 1 && m.boards <= MAX_BOARDS ? m.boards : 1,
      table: [], queue: [], meets: new Map(), games: [],
    };
    this.rooms.set(code, room);
    const side = m.side === 'O' ? 1 : m.side === 'random' ? randomInt(2) : 0;
    if (bot) room.seats[1 - side] = { id: BOT_ID, name: 'Máy', score: 0 };
    this.enter(user, room);
    this.sit(user, room, side);
  }

  quick(user) {
    for (const r of this.rooms.values()) {
      if (r.private || r.bot || r.mode !== 'duel' || r === user.room || r.status === 'playing') continue;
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
    if (!watch && room.mode !== 'duel') this.sit(user, room);
    else if (!watch && room.seats.includes(null) && !room.seats.some((s) => s?.id === user.id)) this.sit(user, room);
    else this.sync(room);
  }

  enter(user, room) {
    room.members.add(user);
    user.room = room;
    user.viewNo = 0;
    this.send(user, { t: 'chatlog', log: room.chat });
    this.lobbyChanged();
  }

  leave(user) {
    const room = user.room;
    if (!room) return;
    clearTimeout(user.grace);
    room.members.delete(user);
    user.room = null;
    const game = this.gameOf(room, user.id);
    const seat = game ? game.seats.findIndex((s) => s?.id === user.id) : -1;
    if (seat >= 0 && game.status === 'playing') this.finish(game, 1 - seat, 'left');
    if (room.mode !== 'duel') this.dropPlayer(room, user.id);
    else if (seat >= 0) {
      room.seats[seat] = null;
      room.votes.clear();
    }
    // Phòng chỉ còn người đã mất kết nối thì đóng luôn
    if (![...room.members].some((u) => u.ws)) this.close(room);
    else if (!this.poke(room)) this.sync(room);
    this.lobbyChanged();
  }

  close(room) {
    for (const g of [room, ...room.games]) { clearTimeout(g.clock); clearTimeout(g.next); }
    room.games = [];
    this.rooms.delete(room.code);
    for (const u of room.members) {
      u.room = null;
      if (!u.ws) { clearTimeout(u.grace); this.users.delete(u.token); }
    }
    room.members.clear();
  }

  sit(user, room, want) {
    if (room.mode !== 'duel') return this.addPlayer(user, room);
    if (room.seats.some((s) => s?.id === user.id)) return;
    const seat = want ?? room.seats.indexOf(null);
    if (seat < 0 || room.seats[seat]) return this.fail(user, 'Phòng đã đủ hai người chơi.');
    room.seats[seat] = { id: user.id, name: user.name, score: 0 };
    if (room.seats.every(Boolean)) this.start(room);
    this.sync(room);
    this.lobbyChanged();
  }

  // ---------- phòng xoay vòng ----------

  // Ván mà người này đang ngồi. Phòng hai người thì chính phòng là ván.
  gameOf(room, id) {
    if (room.mode === 'duel') return room;
    return room.games.find((g) => g.seats.some((s) => s.id === id)) ?? null;
  }

  addPlayer(user, room) {
    if (!room.queue.includes(user.id)) {
      if (room.queue.length >= MAX_PLAYERS) this.fail(user, `Phòng đã đủ ${MAX_PLAYERS} người chơi, bạn vẫn xem được.`);
      else {
        // Người vào trễ chơi từ lượt hiện tại, không bắt cả phòng chờ đánh bù
        const lap = this.lap(room, room.queue, true);
        for (const id of room.queue) {
          const key = this.meetKey(user.id, id);
          room.meets.set(key, Math.max(lap, room.meets.get(key) ?? 0));
        }
        room.queue.push(user.id);
        const row = this.row(room, user.id);
        if (row) row.gone = false;
        else room.table.push({ id: user.id, name: user.name, win: 0, draw: 0, loss: 0, x: 0, gone: false, stay: false, foe: null, side: 0 });
      }
    }
    this.schedule(room);
  }

  stand(user, room) {
    if (room.mode === 'duel' || !room.queue.includes(user.id)) return;
    if (this.gameOf(room, user.id)?.status === 'playing') return this.fail(user, 'Đánh xong ván này rồi hãy nghỉ nhé.');
    this.dropPlayer(room, user.id);
    this.schedule(room);
  }

  // Người đã đánh vẫn giữ dòng trong bảng xếp hạng sau khi rời đi
  dropPlayer(room, id) {
    room.queue = room.queue.filter((q) => q !== id);
    const row = this.row(room, id);
    if (!row) return;
    row.gone = true;
    row.stay = false;
    if (!(row.win + row.draw + row.loss)) room.table = room.table.filter((p) => p !== row);
  }

  // Có người vào, ra hoặc nối lại: ghép thêm bàn nếu được. Trả về true nếu đã đồng bộ.
  poke(room) {
    if (room.mode === 'duel') return false;
    this.schedule(room);
    return true;
  }

  row(room, id) { return room.table.find((p) => p.id === id); }
  points(row) { return row.win * 3 + row.draw; }
  meetKey(a, b) { return a < b ? `${a} ${b}` : `${b} ${a}`; }

  // Số lần gặp nhau ít nhất giữa các cặp: cặp nào còn ở mức này là chưa đánh trong lượt hiện tại
  // finished = true: ván đang đánh dở chưa được tính
  lap(room, ids, finished = false) {
    const live = new Set(finished ? room.games.filter((g) => g.status === 'playing').map((g) => this.meetKey(g.seats[0].id, g.seats[1].id)) : []);
    let min = Infinity;
    for (let j = 1; j < ids.length; j++) for (let i = 0; i < j; i++) {
      const key = this.meetKey(ids[i], ids[j]);
      min = Math.min(min, (room.meets.get(key) ?? 0) - (live.has(key) ? 1 : 0));
    }
    return min === Infinity ? 0 : min;
  }

  // Chọn cặp trong số người đang rảnh (xếp theo thứ tự chờ)
  pick(room, free, online) {
    if (free.length < 2) return null;
    if (room.mode === 'king') return free.slice(0, 2);
    // Chỉ ghép cặp chưa gặp trong lượt này; hết cặp thì chờ các bàn khác đánh xong
    const lap = this.lap(room, online);
    let best = null, cost = Infinity;
    for (let j = 1; j < free.length; j++) for (let i = 0; i < j; i++) {
      if (i + j < cost && (room.meets.get(this.meetKey(free[i], free[j])) ?? 0) === lap) { cost = i + j; best = [free[i], free[j]]; }
    }
    return best;
  }

  schedule(room) {
    const online = room.queue.filter((id) => this.online(room, id));
    // Kiểu thắng ở lại luôn chừa ít nhất một người chờ, nếu không thì hai người cứ gặp lại nhau
    const spare = room.mode === 'king' ? 1 : 0;
    const limit = Math.min(room.boards, Math.max(1, (online.length - spare) >> 1));
    while (room.games.length < limit) {
      const pair = this.pick(room, online.filter((id) => !this.gameOf(room, id)), online);
      if (!pair) break;
      this.begin(room, ...pair);
    }
    this.sync(room);
    this.lobbyChanged();
  }

  begin(room, a, b) {
    const ra = this.row(room, a), rb = this.row(room, b);
    let first = a;
    if (ra.foe === b && rb.foe === a) first = ra.side ? a : b; // Gặp lại ngay thì đổi bên
    else if (room.mode === 'king') { if (ra.stay && !rb.stay) first = b; } // Người mới vào được đi trước
    else if (rb.x < ra.x) first = b;

    const key = this.meetKey(a, b);
    room.meets.set(key, (room.meets.get(key) ?? 0) + 1);
    let no = 1;
    while (room.games.some((g) => g.no === no)) no++;
    const sides = first === a ? [ra, rb] : [rb, ra];
    sides.forEach((row, i) => {
      row.side = i;
      row.foe = sides[1 - i].id;
      row.x += 1 - i;
      row.stay = false;
      const user = [...room.members].find((u) => u.id === row.id);
      if (user) user.viewNo = no;
    });
    const game = {
      room, no, size: room.size, block2: room.block2, timer: room.timer, bot: null, mode: room.mode,
      seats: sides.map((row) => ({ id: row.id, name: row.name, score: this.points(row) })),
      ver: 0, votes: new Set(), clock: null, next: null, nextAt: 0,
    };
    room.games.push(game);
    room.games.sort((p, q) => p.no - q.no);
    this.start(game);
  }

  // Ghi kết quả vào bảng, để mọi người xem kết quả một lát rồi giải phóng bàn
  record(game, winner) {
    game.seats.forEach((s, i) => {
      const row = this.row(game.room, s.id);
      row[winner < 0 ? 'draw' : winner === i ? 'win' : 'loss']++;
      row.stay = game.mode === 'king' && winner === i && !row.gone;
      s.score = this.points(row);
    });
    game.nextAt = Date.now() + this.gapMs;
    game.next = setTimeout(() => this.release(game), this.gapMs);
    game.next.unref();
  }

  release(game) {
    const room = game.room;
    room.games = room.games.filter((g) => g !== game);
    const ids = game.seats.map((s) => s.id).filter((id) => room.queue.includes(id));
    const stay = ids.filter((id) => this.row(room, id).stay);
    room.queue = [...stay, ...room.queue.filter((id) => !ids.includes(id)), ...ids.filter((id) => !stay.includes(id))];
    this.schedule(room);
  }

  // Bàn mà người này đang nhìn: đang đánh thì luôn là bàn của mình
  viewed(room, user) {
    const mine = room.games.find((g) => g.status === 'playing' && g.seats.some((s) => s.id === user.id));
    const g = mine ?? room.games.find((x) => x.no === user.viewNo) ?? room.games[0] ?? null;
    if (g) user.viewNo = g.no;
    return g;
  }

  view(user, room, no) {
    if (room.mode === 'duel' || !room.games.some((g) => g.no === no)) return;
    user.viewNo = no;
    this.sync(room, [user]);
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
    if (room.room) this.record(room, winner);
    else if (winner >= 0 && room.seats[winner]) room.seats[winner].score++;
    this.sync(room.room ?? room); // Bảng xếp hạng đổi nên báo cho cả phòng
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
      const user = [...(room.room ?? room).members].find((u) => u.id === room.seats[asker]?.id);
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
    if (room.mode !== 'duel' || room.status !== 'over' || !room.seats.every(Boolean)) return;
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
    const msg = { from: user.name, id: user.id, seat: (this.gameOf(room, user.id) ?? room).seats.findIndex((s) => s?.id === user.id), text };
    room.chat.push(msg);
    if (room.chat.length > 50) room.chat.shift();
    for (const u of room.members) this.send(u, { t: 'chat', msg });
  }

  online(room, id) {
    return id === BOT_ID || [...room.members].some((u) => u.id === id && u.ws);
  }

  // Nhận phòng, hoặc một ván trong phòng xoay vòng (khi đó chỉ báo cho người đang nhìn bàn đó)
  sync(target, only = null) {
    const room = target.room ?? target;
    const users = only ?? [...room.members];
    if (room.mode === 'duel') {
      const state = this.stateOf(room, room);
      for (const u of users) this.send(u, state);
      return;
    }
    const states = new Map();
    for (const u of users) {
      const game = this.viewed(room, u);
      if (target.room && game !== target) continue;
      if (!states.has(game)) states.set(game, this.stateOf(room, game));
      this.send(u, states.get(game));
    }
  }

  stateOf(room, game) {
    const seated = new Set([...room.seats.map((s) => s?.id), ...room.queue]);
    const online = room.queue.filter((id) => this.online(room, id));
    const g = game ?? {
      status: 'waiting', turn: 0, moves: [], ver: 0, result: null, undo: null, votes: new Set(), deadline: 0, nextAt: 0,
      seats: [online.length ? { id: online[0], name: this.row(room, online[0]).name, score: this.points(this.row(room, online[0])) } : null, null],
    };
    const state = {
      t: 'room', code: room.code, mode: room.mode, size: room.size, block2: room.block2, timer: room.timer, bot: room.bot, private: room.private,
      status: g.status, turn: g.turn, moves: g.moves, ver: g.ver, result: g.result, undo: g.undo,
      votes: g.seats.map((s) => !!s && g.votes.has(s.id)),
      left: g.deadline ? Math.max(0, g.deadline - Date.now()) : null,
      seats: g.seats.map((s) => s && { ...s, online: this.online(room, s.id) }),
      watchers: [...room.members].filter((u) => u.ws && !seated.has(u.id)).map((u) => ({ id: u.id, name: u.name })),
    };
    if (room.mode === 'duel') return state;
    state.no = g.no ?? 0;
    state.boards = room.boards;
    state.nextIn = g.nextAt ? Math.max(0, g.nextAt - Date.now()) : null;
    state.games = room.games.map((x) => ({ no: x.no, names: x.seats.map((s) => s.name), ids: x.seats.map((s) => s.id), status: x.status, winner: x.result?.winner ?? null }));
    state.waiting = online.filter((id) => !this.gameOf(room, id)).map((id) => this.row(room, id).name);
    state.table = room.table
      .map((p) => ({ id: p.id, name: p.name, win: p.win, draw: p.draw, loss: p.loss, pts: this.points(p), gone: p.gone, online: this.online(room, p.id) }))
      .sort((a, b) => b.pts - a.pts || a.loss - b.loss || b.win - a.win);
    return state;
  }

  lobbyState() {
    const rooms = [...this.rooms.values()].filter((r) => !r.private).slice(-60).reverse().map((r) => ({
      code: r.code, size: r.size, block2: r.block2, timer: r.timer, bot: r.bot, mode: r.mode, players: r.queue.length,
      status: r.mode === 'duel' ? r.status : r.games.length ? 'playing' : 'waiting', games: r.games.length,
      open: r.mode === 'duel' ? r.seats.includes(null) : r.queue.length < MAX_PLAYERS,
      seats: (r.mode === 'duel' ? r : r.games[0] ?? { seats: [this.row(r, r.queue[0]) ?? null, null] }).seats.map((s) => s && s.name),
      watchers: [...r.members].filter((u) => u.ws && !r.queue.includes(u.id) && !r.seats.some((s) => s?.id === u.id)).length,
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
