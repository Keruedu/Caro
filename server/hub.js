// Trạng thái phòng chơi và giao thức WebSocket. Server là nơi quyết định mọi nước đi hợp lệ.
import { randomBytes, randomInt } from 'node:crypto';
import { findWin, growth, MIN_SIZE, MAX_SIZE, START_SIZE } from '../public/shared/rules.js';

const LEVELS = ['easy', 'medium', 'hard'];
// Giờ tính bằng giây: mỗi nước, hoặc tổng cho cả ván của mỗi người (kiểu cờ vua)
const MOVE_TIME = [5, 600];
const TOTAL_TIME = [60, 7200];
// duel: hai người. king: thắng ở lại, thua xuống cuối hàng. round: lần lượt ai cũng gặp ai. cup: loại trực tiếp.
const MODES = ['duel', 'king', 'round', 'cup'];
const EMOTES = 6; // Số cảm xúc có sẵn ở giao diện
const GUESS_UNTIL = 10; // Khóa dự đoán sau từng này nước
const PAUSES = 2; // Số lần tạm dừng của mỗi người trong một ván với người
const PAUSE_SECONDS = 300; // Quá lâu thì ván tự chạy tiếp
const TOSS_SECONDS = 10; // Thời gian ra kéo búa bao
const TOSS_ROUNDS = 3; // Hòa từng này lần liền thì bốc thăm
const MAX_PLAYERS = 20;
const MAX_BOARDS = MAX_PLAYERS / 2;
const MAX_BENCH = MAX_PLAYERS - 2;
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const BOT_ID = 'bot';

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const within = (v, [min, max], otherwise) => (Number.isInteger(v) && v >= min && v <= max ? v : otherwise);

const cleanText = (v, max) =>
  (typeof v === 'string' ? v : '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();

export class Hub {
  constructor({ graceMs = 60_000, maxRooms = 500, maxUsers = 2000, timeUnit = 1000, gapMs = 6000, showMs = 4400, toss = true, build = '' } = {}) {
    Object.assign(this, { graceMs, maxRooms, maxUsers, timeUnit, gapMs, showMs, toss, build });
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
      user = { token: m.token, id: randomBytes(6).toString('hex'), name: 'Khách', ws, room: null, grace: null, chatAt: 0, emoteAt: 0, viewNo: 0 };
      this.users.set(m.token, user);
    }
    user.name = cleanText(m.name, 20) || user.name;
    this.send(user, { t: 'welcome', id: user.id, name: user.name, room: user.room?.code ?? null, build: this.build });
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
      case 'emote': return this.emote(user, room, m.e);
      case 'guess': return this.guess(user, room, m.side);
      case 'begin':
        if (room.tour && room.phase === 'open' && room.host === user.id && room.queue.length >= 2) this.startTour(room);
        return;
      case 'again': return this.again(user, room);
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
      case 'hand': return this.throwHand(game, seat, m.h);
      case 'pause': return this.pause(game, seat);
      case 'resume':
        if (game.paused?.by === seat) this.resume(game);
        return;
      case 'undo': return this.undo(game, seat);
      case 'undoReply': return this.undoReply(game, seat, m.ok === true);
      case 'resign':
        if (game.status === 'playing' && !game.toss) this.finish(game, 1 - seat, 'resign');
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
    const mode = !bot && MODES.includes(m.mode) ? m.mode : 'duel';
    const laps = mode === 'round' && [1, 2].includes(m.laps) ? m.laps : 0; // 0 = xoay mãi
    const tour = mode === 'cup' || laps > 0; // Giải có mở đầu và kết thúc
    const room = {
      code, bot, mode, laps, tour,
      cap: tour && Number.isInteger(m.cap) && m.cap >= 2 && m.cap <= MAX_PLAYERS ? m.cap : MAX_PLAYERS,
      phase: tour ? 'open' : 'running', // open: gom người, running: đang đấu, done: đã xong
      host: user.id, podium: null, bracket: null, third: null, h2h: new Map(),
      guesses: new Map(), fans: new Map(),
      endless: m.endless === true, // Bàn tự nở ra khi đánh gần mép; size khi đó là cỡ hiện tại
      size: m.endless === true ? START_SIZE : within(m.size, [MIN_SIZE, MAX_SIZE], 15), origin: [0, 0],
      block2: m.block2 !== false,
      total: !bot && m.total === true, // true: timer là tổng giờ của mỗi người, false: giờ của từng nước
      timer: bot ? 0 : within(m.timer, m.total === true ? TOTAL_TIME : MOVE_TIME, 0),
      private: m.private === true,
      members: new Set(), seats: [null, null], chat: [],
      status: 'waiting', turn: 0, moves: [], board: null, ver: 0,
      result: null, undo: null, toss: null, paused: null, pauses: [0, 0], votes: new Set(), clock: null, deadline: 0, bank: null,
      // Chỉ dùng cho phòng xoay vòng: queue là thứ tự ưu tiên của mọi người đang tham gia,
      // games là các ván đang chạy, mỗi ván có seats, moves, turn... riêng như một phòng hai người
      boards: within(m.boards, [1, MAX_BOARDS], 1),
      bench: within(m.bench, [0, MAX_BENCH], 0), // Luôn chừa ít nhất từng này người ngồi chờ
      table: [], queue: [], meets: new Map(), opened: new Map(), games: [],
    };
    this.rooms.set(code, room);
    const side = m.side === 'O' ? 1 : 0;
    room.draw = !bot || m.side === 'random'; // Chọn sẵn X hoặc O khi đánh với máy thì khỏi oẳn tù tì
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
    this.create(user, { endless: true, block2: true, timer: 60 });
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
    if (!watch && room.mode !== 'duel' && (!room.tour || room.phase === 'open')) this.sit(user, room);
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
    if (seat >= 0 && game.toss && room.mode === 'duel') {
      // Chưa vào ván thì không tính thắng thua
      clearTimeout(game.clock);
      Object.assign(game, { toss: null, status: 'waiting' });
    } else if (seat >= 0 && game.status === 'playing') this.finish(game, 1 - seat, 'left');
    if (room.mode !== 'duel') this.dropPlayer(room, user.id);
    else if (seat >= 0) {
      room.seats[seat] = null;
      room.votes.clear();
    }
    if (room.host === user.id) {
      const heirs = [...room.members].filter((u) => u.ws);
      room.host = (heirs.find((u) => room.queue.includes(u.id)) ?? heirs[0])?.id ?? null;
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
    if (room.seats.every(Boolean)) this.start(room, room.draw);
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
      if (room.tour && room.phase !== 'open') this.fail(user, 'Giải đã bắt đầu, bạn xem tạm rồi vào giải sau nhé.');
      else if (room.queue.length >= room.cap) this.fail(user, `Phòng đã đủ ${room.cap} người chơi, bạn vẫn xem được.`);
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
        else room.table.push(this.newRow(user));
        if (room.tour && room.queue.length === room.cap) return this.startTour(room);
      }
    }
    this.schedule(room);
  }

  stand(user, room) {
    if (room.mode === 'duel' || !room.queue.includes(user.id)) return;
    if (this.gameOf(room, user.id)?.status === 'playing') return this.fail(user, 'Đánh xong ván này rồi hãy nghỉ nhé.');
    if (room.tour && room.phase === 'running') return this.fail(user, 'Giải đang diễn ra. Muốn bỏ giải thì bấm Rời phòng.');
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
    if (room.tour && room.phase === 'running') return this.forfeit(room, row);
    if (!(row.win + row.draw + row.loss)) room.table = room.table.filter((p) => p !== row);
  }

  newRow({ id, name }) {
    return { id, name, win: 0, draw: 0, loss: 0, x: 0, gone: false, stay: false, foe: null, side: 0 };
  }

  // ---------- giải đấu (vòng tròn có số lượt, loại trực tiếp) ----------

  startTour(room) {
    room.table = room.queue.map((id) => this.newRow(this.row(room, id)));
    room.meets.clear();
    room.h2h.clear();
    room.podium = null;
    room.phase = 'running';
    if (room.mode === 'cup') this.drawBracket(room);
    this.schedule(room);
  }

  // Chủ phòng mở giải mới sau khi giải cũ xong: ai còn ở lại thì được giữ chỗ
  again(user, room) {
    if (!room.tour || room.phase !== 'done' || room.host !== user.id) return;
    room.phase = 'open';
    room.podium = room.bracket = room.third = null;
    room.table = room.queue.map((id) => this.newRow(this.row(room, id)));
    if (room.queue.length >= room.cap) return this.startTour(room);
    this.schedule(room);
  }

  // Bỏ giải giữa chừng: các ván chưa đánh tính thua (nhánh loại trực tiếp do advance() xử lý)
  forfeit(room, row) {
    if (room.mode !== 'round') return;
    for (const other of room.table) {
      if (other === row) continue;
      const key = this.meetKey(row.id, other.id);
      const left = room.laps - (room.meets.get(key) ?? 0);
      if (left <= 0) continue;
      room.meets.set(key, room.laps);
      row.loss += left;
      if (other.gone) continue;
      other.win += left;
      this.credit(room, other.id, row.id, 3 * left);
    }
  }

  credit(room, id, foe, pts) { room.h2h.set(`${id} ${foe}`, (room.h2h.get(`${id} ${foe}`) ?? 0) + pts); }

  drawBracket(room) {
    const ids = shuffle(room.queue);
    let slots = 2;
    while (slots < ids.length) slots *= 2;
    const byes = slots - ids.length;
    const first = [];
    for (let i = 0; i < slots / 2; i++) {
      const a = ids.pop();
      // Lẻ người thì một số người được vào thẳng vòng sau
      first.push(i < byes ? { a, b: null, winner: a, bye: true } : { a, b: ids.pop(), winner: null });
    }
    room.bracket = [shuffle(first)];
    while (room.bracket.at(-1).length > 1) {
      room.bracket.push(Array.from({ length: room.bracket.at(-1).length / 2 }, () => ({ a: null, b: null, winner: null })));
    }
    room.third = room.bracket.length > 1 ? { a: null, b: null, winner: null } : null;
  }

  loserOf(match) { return match.winner && !match.bye ? (match.winner === match.a ? match.b : match.a) : null; }

  // Đưa người thắng vào vòng sau, xử thắng cho người có đối thủ bỏ giải
  advance(room) {
    const settle = (m) => {
      if (m.winner || !m.a || !m.b) return;
      if (!room.queue.includes(m.a)) m.winner = m.b;
      else if (!room.queue.includes(m.b)) m.winner = m.a;
    };
    room.bracket.forEach((round, r) => round.forEach((m, i) => {
      if (r) { m.a = room.bracket[r - 1][2 * i].winner; m.b = room.bracket[r - 1][2 * i + 1].winner; }
      settle(m);
    }));
    const semis = room.bracket.at(-2);
    if (room.third && semis.every((m) => m.winner)) {
      const [a, b] = semis.map((m) => this.loserOf(m)).filter(Boolean);
      room.third.a = a ?? null;
      room.third.b = b ?? null;
      if (a && !b) Object.assign(room.third, { winner: a, bye: true });
      settle(room.third);
    }
  }

  tourDone(room) {
    if (room.games.length) return false;
    if (room.mode === 'cup') return !!room.bracket.at(-1)[0].winner && (!room.third || !!room.third.winner);
    return room.table.length < 2 || this.lap(room, room.table.map((p) => p.id)) >= room.laps;
  }

  crown(room) {
    room.phase = 'done';
    if (room.mode === 'cup') {
      const final = room.bracket.at(-1)[0];
      room.podium = [final.winner, this.loserOf(final), room.third?.winner]
        .map((id, i) => id && { rank: i + 1, id, name: this.row(room, id).name }).filter(Boolean);
    } else room.podium = this.ranking(room).filter((p) => p.rank <= 3).map(({ rank, id, name }) => ({ rank, id, name }));
  }

  // Bảng xếp hạng. Trong giải, bằng điểm thì xét điểm đối đầu giữa những người bằng điểm.
  ranking(room) {
    const rows = room.table.map((p) => ({ id: p.id, name: p.name, win: p.win, draw: p.draw, loss: p.loss, pts: this.points(p), gone: p.gone, online: this.online(room, p.id) }));
    const duel = (p) => (!room.tour ? 0 : rows.reduce((sum, q) => sum + (q.pts === p.pts ? room.h2h.get(`${p.id} ${q.id}`) ?? 0 : 0), 0));
    const mini = new Map(rows.map((p) => [p, duel(p)]));
    const order = (a, b) => b.pts - a.pts || mini.get(b) - mini.get(a) || a.loss - b.loss || b.win - a.win;
    rows.sort(order);
    rows.forEach((p, i) => { p.rank = i && order(rows[i - 1], p) === 0 ? rows[i - 1].rank : i + 1; });
    return rows;
  }

  progress(room) {
    if (!room.tour || room.phase === 'open') return null;
    const live = room.games.filter((g) => g.status === 'playing').length;
    if (room.mode === 'cup') {
      const all = [...room.bracket.flat(), ...(room.third ? [room.third] : [])].filter((m) => !m.bye);
      return { done: all.filter((m) => m.winner).length, total: all.length };
    }
    let done = 0;
    for (const n of room.meets.values()) done += Math.min(n, room.laps);
    return { done: done - live, total: (room.table.length * (room.table.length - 1) / 2) * room.laps };
  }

  bracketView(room) {
    if (!room.bracket) return null;
    const show = (m) => ({
      a: m.a && this.row(room, m.a).name, b: m.b && this.row(room, m.b).name,
      ids: [m.a, m.b], win: m.winner ? (m.winner === m.a ? 0 : 1) : null, bye: !!m.bye,
      no: room.games.find((g) => g.match === m && g.status === 'playing')?.no ?? null,
    });
    return { rounds: room.bracket.map((round) => round.map(show)), third: room.third && show(room.third) };
  }

  // ---------- ghép cặp ----------

  // Có người vào, ra hoặc nối lại: ghép thêm bàn nếu được. Trả về true nếu đã đồng bộ.
  poke(room) {
    if (room.mode === 'duel') return false;
    this.schedule(room);
    return true;
  }

  row(room, id) { return room.table.find((p) => p.id === id); }
  score(room, row) { return room.mode === 'cup' ? row.win : this.points(row); }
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

  // Chọn cặp trong số người đang rảnh (xếp theo thứ tự chờ): [người, người, trận trong nhánh đấu]
  pick(room, free, online) {
    if (free.length < 2) return null;
    if (room.mode === 'king') return free.slice(0, 2);
    if (room.mode === 'cup') {
      const list = [...room.bracket.slice(0, -1).flat(), ...(room.third ? [room.third] : []), ...room.bracket.at(-1)];
      const m = list.find((x) => !x.winner && free.includes(x.a) && free.includes(x.b));
      return m ? [m.a, m.b, m] : null;
    }
    // Chỉ ghép cặp chưa gặp trong lượt này; hết cặp thì chờ các bàn khác đánh xong
    const lap = this.lap(room, room.tour ? room.queue : online);
    if (room.tour && lap >= room.laps) return null;
    let best = null, cost = Infinity;
    for (let j = 1; j < free.length; j++) for (let i = 0; i < j; i++) {
      if (i + j < cost && (room.meets.get(this.meetKey(free[i], free[j])) ?? 0) === lap) { cost = i + j; best = [free[i], free[j]]; }
    }
    return best;
  }

  schedule(room) {
    if (room.tour && room.phase === 'running') {
      if (room.mode === 'cup') this.advance(room);
      if (this.tourDone(room)) this.crown(room);
    }
    if (room.phase !== 'running') {
      this.sync(room);
      return this.lobbyChanged();
    }
    const online = room.queue.filter((id) => this.online(room, id));
    // Kiểu thắng ở lại luôn chừa ít nhất một người chờ, nếu không thì hai người cứ gặp lại nhau
    const spare = Math.max(room.bench, room.mode === 'king' ? 1 : 0);
    const limit = Math.min(room.boards, Math.max(1, (online.length - spare) >> 1));
    while (room.games.length < limit) {
      const pair = this.pick(room, online.filter((id) => !this.gameOf(room, id)), online);
      if (!pair) break;
      this.begin(room, ...pair);
    }
    this.sync(room);
    this.lobbyChanged();
  }

  begin(room, a, b, match = null) {
    const ra = this.row(room, a), rb = this.row(room, b);
    const key = this.meetKey(a, b);
    let first = a, even = false; // even: chưa ai hơn ai, để oẳn tù tì quyết định
    if (room.mode === 'round' && room.opened.has(key)) first = room.opened.get(key) === a ? b : a; // Lượt về đổi bên so với lượt đi
    else if (ra.foe === b && rb.foe === a) first = ra.side ? a : b; // Gặp lại ngay thì đổi bên
    else if (room.mode === 'king') { // Người mới vào được đi trước
      if (ra.stay === rb.stay) even = true;
      else if (ra.stay) first = b;
    } else if (rb.x === ra.x) even = true;
    else if (rb.x < ra.x) first = b;

    room.meets.set(key, (room.meets.get(key) ?? 0) + 1);
    let no = 1;
    while (room.games.some((g) => g.no === no)) no++;
    const sides = first === a ? [ra, rb] : [rb, ra];
    sides.forEach((row) => {
      row.stay = false;
      const user = [...room.members].find((u) => u.id === row.id);
      if (user) user.viewNo = no;
    });
    const game = {
      room, no, match, endless: room.endless, size: room.size, origin: [0, 0], block2: room.block2, timer: room.timer, total: room.total, bot: null, mode: room.mode,
      seats: sides.map((row) => ({ id: row.id, name: row.name, score: this.score(room, row) })),
      ver: 0, votes: new Set(), clock: null, next: null, nextAt: 0,
    };
    room.games.push(game);
    room.games.sort((p, q) => p.no - q.no);
    this.start(game, even);
  }

  // Ghi lại ai đi trước, để những ván sau chia đều
  seated(game) {
    const { room, seats: [x, o] } = game;
    room.opened.set(this.meetKey(x.id, o.id), x.id);
    game.seats.forEach((s, i) => {
      const row = this.row(room, s.id);
      row.side = i;
      row.foe = game.seats[1 - i].id;
      row.x += 1 - i;
    });
  }

  // ---------- oẳn tù tì ----------

  // Người thắng cầm X. Tay đã ra chỉ gửi cho đối thủ và khán giả khi lật (stage = show).
  beginToss(game, round = 1) {
    game.toss = {
      round, stage: 'pick', winner: null, lot: false, auto: [false, false], at: Date.now(),
      hands: game.seats.map((s) => (s.id === BOT_ID ? randomInt(3) : null)),
    };
    this.tossTimer(game, TOSS_SECONDS * this.timeUnit, () => this.showHands(game));
  }

  tossTimer(game, ms, fn) {
    game.toss.total = ms;
    clearTimeout(game.clock);
    game.clock = setTimeout(fn, ms);
    game.clock.unref();
  }

  throwHand(game, seat, h) {
    const { toss } = game;
    if (toss?.stage !== 'pick' || toss.hands[seat] !== null || ![0, 1, 2].includes(h)) return;
    toss.hands[seat] = h;
    if (toss.hands.includes(null)) this.sync(game);
    else this.showHands(game);
  }

  showHands(game) {
    const { toss } = game;
    // Hết giờ mà chưa ra thì máy ra giúp
    toss.auto = toss.hands.map((h) => h === null);
    toss.hands = toss.hands.map((h) => h ?? randomInt(3));
    const [a, b] = toss.hands;
    toss.lot = a === b && toss.round >= TOSS_ROUNDS;
    // 0 kéo, 1 búa, 2 bao: số ngay sau thắng số ngay trước
    toss.winner = toss.lot ? randomInt(2) : a === b ? -1 : (a - b + 3) % 3 === 1 ? 0 : 1;
    toss.stage = 'show';
    toss.at = Date.now();
    this.tossTimer(game, this.showMs * (toss.lot ? 1.55 : toss.winner < 0 ? .8 : 1), () => {
      if (toss.winner < 0) this.beginToss(game, toss.round + 1);
      else {
        if (toss.winner === 1) game.seats.reverse();
        game.toss = null;
        game.ver++;
        this.play(game);
        this.lobbyChanged();
      }
      this.sync(game);
    });
    this.sync(game);
  }

  // Ghi kết quả vào bảng, để mọi người xem kết quả một lát rồi giải phóng bàn
  record(game, winner) {
    game.seats.forEach((s, i) => {
      const row = this.row(game.room, s.id);
      row[winner < 0 ? 'draw' : winner === i ? 'win' : 'loss']++;
      row.stay = game.mode === 'king' && winner === i && !row.gone;
      s.score = this.score(game.room, row);
      this.credit(game.room, s.id, game.seats[1 - i].id, winner < 0 ? 1 : winner === i ? 3 : 0);
    });
    // Hòa trong loại trực tiếp thì đánh lại, đổi bên
    if (game.match && winner >= 0) game.match.winner = game.seats[winner].id;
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

  watched(room, user) { return room.mode === 'duel' ? room : this.viewed(room, user); }

  emote(user, room, e) {
    const now = Date.now();
    if (!Number.isInteger(e) || e < 0 || e >= EMOTES || now - user.emoteAt < 600) return;
    user.emoteAt = now;
    const game = this.watched(room, user);
    if (!game) return;
    const seat = game.seats.findIndex((s) => s?.id === user.id);
    for (const u of room.members) if (this.watched(room, u) === game) this.send(u, { t: 'emote', e, name: user.name, seat });
  }

  // Khán giả đoán ai thắng, đổi ý được tới khi khóa
  guess(user, room, side) {
    const game = this.watched(room, user);
    if (game?.status !== 'playing' || game.toss || (side !== 0 && side !== 1) || game.moves.length >= GUESS_UNTIL) return;
    if (game.seats.some((s) => s?.id === user.id)) return;
    game.guesses.set(user.id, side);
    this.sync(game);
  }

  view(user, room, no) {
    if (room.mode === 'duel' || !room.games.some((g) => g.no === no)) return;
    user.viewNo = no;
    this.sync(room, [user]);
  }

  // ---------- ván đấu ----------

  start(room, toss = false) {
    if (room.endless) Object.assign(room, { size: START_SIZE, origin: [0, 0] });
    Object.assign(room, {
      status: 'playing', turn: 0, moves: [], board: new Uint8Array(room.size ** 2),
      result: null, undo: null, toss: null, paused: null, pauses: [0, 0], deadline: 0, ver: room.ver + 1,
      bank: room.total && room.timer ? [0, 0].map(() => room.timer * this.timeUnit) : null,
    });
    room.votes.clear();
    room.guesses = new Map();
    if (toss && this.toss) this.beginToss(room);
    else this.play(room);
  }

  // Đã rõ ai đi trước: đồng hồ bắt đầu chạy
  play(room) {
    if (room.room) this.seated(room);
    this.arm(room);
  }

  // Tính theo tổng giờ: ghi lại phần còn lại của người đang tới lượt
  spend(room) {
    if (room.bank && room.deadline) room.bank[room.turn] = Math.max(0, room.deadline - Date.now());
  }

  arm(room, ms = room.bank ? room.bank[room.turn] : room.timer * this.timeUnit) {
    clearTimeout(room.clock);
    room.deadline = 0;
    if (!room.timer || room.status !== 'playing') return;
    room.deadline = Date.now() + ms;
    room.clock = setTimeout(() => this.finish(room, 1 - room.turn, 'timeout'), ms);
    room.clock.unref();
  }

  // Dừng đồng hồ, giữ nguyên thời gian còn lại. Chỉ người bấm dừng mới cho chạy tiếp,
  // nên có giới hạn số lần và thời lượng để không ai bắt đối thủ chờ mãi.
  pause(room, seat) {
    if (room.status !== 'playing' || room.toss || room.paused || (!room.bot && room.pauses[seat] >= PAUSES)) return;
    const left = room.deadline ? Math.max(0, room.deadline - Date.now()) : null;
    const ms = PAUSE_SECONDS * this.timeUnit;
    this.spend(room);
    clearTimeout(room.clock);
    Object.assign(room, { deadline: 0, undo: null, ver: room.ver + 1, paused: { by: seat, left, until: room.bot ? 0 : Date.now() + ms } });
    room.pauses[seat]++;
    if (!room.bot) {
      room.clock = setTimeout(() => this.resume(room), ms);
      room.clock.unref();
    }
    this.sync(room);
  }

  resume(room) {
    if (!room.paused) return;
    const { left } = room.paused;
    room.paused = null;
    room.ver++;
    this.arm(room, left ?? undefined);
    this.sync(room);
  }

  move(room, i) {
    if (room.status !== 'playing' || room.toss || room.paused || !Number.isInteger(i) || i < 0 || i >= room.board.length || room.board[i]) return;
    const side = room.turn;
    this.spend(room);
    room.board[i] = side + 1;
    room.moves.push(i);
    room.ver++;
    room.undo = null;
    const line = findWin(room.board, room.size, i, room.block2);
    if (line) return this.finish(room, side, 'five', line);
    if (room.moves.length === room.board.length) return this.finish(room, -1, 'full');
    room.turn = 1 - side;
    if (room.endless) this.grow(room);
    this.arm(room);
    this.sync(room);
    if (room.moves.length === 1) this.lobbyChanged();
  }

  // Đổi sang bàn lớn hơn: các quân giữ nguyên vị trí với nhau, chỉ đánh số ô lại
  grow(room) {
    const g = growth(room.moves, room.size);
    if (!g) return;
    const [dx, dy] = g.shift, old = room.size;
    room.moves = room.moves.map((i) => (Math.floor(i / old) + dy) * g.size + (i % old) + dx);
    room.size = g.size;
    room.origin = [room.origin[0] + dx, room.origin[1] + dy];
    room.board = new Uint8Array(g.size ** 2);
    room.moves.forEach((i, k) => { room.board[i] = (k & 1) + 1; });
  }

  finish(room, winner, reason, line = null) {
    if (room.status !== 'playing') return;
    this.spend(room);
    room.status = 'over';
    room.paused = null;
    room.toss = null;
    room.result = { winner, reason, line };
    const root = room.room ?? room;
    if (winner >= 0) for (const [id, side] of room.guesses) {
      const fan = root.fans.get(id) ?? { right: 0, total: 0 };
      fan.name = [...root.members].find((u) => u.id === id)?.name ?? fan.name;
      if (!fan.name) continue;
      fan.total++;
      if (side === winner) fan.right++;
      root.fans.set(id, fan);
    }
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
    if (room.status !== 'playing' || room.paused || room.undo !== null || room.moves.length <= seat) return;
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
    this.spend(room);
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
      for (const u of users) this.send(u, { ...state, ...this.own(room, u) });
      return;
    }
    const states = new Map();
    for (const u of users) {
      const game = this.viewed(room, u);
      if (target.room && game !== target) continue;
      if (!states.has(game)) states.set(game, this.stateOf(room, game));
      this.send(u, { ...states.get(game), ...this.own(game, u) });
    }
  }

  // Phần chỉ riêng người này được biết
  own(game, user) {
    const seat = game?.toss ? game.seats.findIndex((s) => s?.id === user.id) : -1;
    return { guess: game?.guesses.get(user.id) ?? null, hand: seat < 0 ? null : game.toss.hands[seat] };
  }

  stateOf(room, game) {
    const seated = new Set([...room.seats.map((s) => s?.id), ...room.queue]);
    const online = room.queue.filter((id) => this.online(room, id));
    const g = game ?? {
      status: 'waiting', turn: 0, moves: [], ver: 0, result: null, undo: null, toss: null, paused: null, pauses: [0, 0], votes: new Set(), deadline: 0, nextAt: 0, guesses: new Map(),
      seats: [online.length ? { id: online[0], name: this.row(room, online[0]).name, score: this.score(room, this.row(room, online[0])) } : null, null],
    };
    const state = {
      t: 'room', code: room.code, mode: room.mode, endless: room.endless, size: g.size ?? room.size, origin: g.origin ?? [0, 0], block2: room.block2, timer: room.timer, total: room.total, bot: room.bot, private: room.private,
      status: g.status, turn: g.turn, moves: g.moves, ver: g.ver, result: g.result, undo: g.undo,
      votes: g.seats.map((s) => !!s && g.votes.has(s.id)),
      left: g.paused ? g.paused.left : g.deadline ? Math.max(0, g.deadline - Date.now()) : null,
      bank: g.bank?.map((ms, i) => (g.deadline && i === g.turn ? Math.max(0, g.deadline - Date.now()) : ms)) ?? null,
      paused: g.paused && { by: g.paused.by, left: g.paused.until ? Math.max(0, g.paused.until - Date.now()) : null },
      pausesLeft: g.pauses.map((n) => (room.bot ? null : PAUSES - n)),
      seats: g.seats.map((s) => s && { ...s, online: this.online(room, s.id) }),
      watchers: [...room.members].filter((u) => u.ws && !seated.has(u.id)).map((u) => ({ id: u.id, name: u.name })),
    };
    const picks = [...g.guesses.values()];
    state.guesses = [picks.filter((x) => x === 0).length, picks.filter((x) => x === 1).length];
    if (g.toss) {
      const { round, stage, winner, lot, auto, hands, at, total } = g.toss, open = stage === 'show';
      state.toss = { round, stage, total, age: Date.now() - at, ready: hands.map((h) => h !== null), ...(open && { hands, winner, lot, auto }) };
    }
    state.guessOpen = g.status === 'playing' && !g.toss && g.moves.length < GUESS_UNTIL;
    state.fans = [...room.fans].map(([id, f]) => ({ id, ...f })).sort((a, b) => b.right - a.right || a.total - b.total).slice(0, 3);
    if (room.mode === 'duel') return state;
    Object.assign(state, {
      tour: room.tour, phase: room.phase, cap: room.cap, laps: room.laps, host: room.host, joined: room.queue.length,
      podium: room.podium, progress: this.progress(room), bracket: this.bracketView(room),
    });
    state.no = g.no ?? 0;
    state.boards = room.boards;
    state.bench = room.bench;
    state.nextIn = g.nextAt ? Math.max(0, g.nextAt - Date.now()) : null;
    state.games = room.games.map((x) => ({ no: x.no, names: x.seats.map((s) => s.name), ids: x.seats.map((s) => s.id), status: x.status, winner: x.result?.winner ?? null }));
    state.waiting = online.filter((id) => !this.gameOf(room, id)).map((id) => this.row(room, id).name);
    state.table = this.ranking(room);
    return state;
  }

  lobbyState() {
    const rooms = [...this.rooms.values()].filter((r) => !r.private).slice(-60).reverse().map((r) => ({
      code: r.code, endless: r.endless, size: r.size, block2: r.block2, timer: r.timer, total: r.total, bot: r.bot, mode: r.mode, players: r.queue.length,
      status: r.mode === 'duel' ? r.status : r.games.length ? 'playing' : r.phase === 'done' ? 'over' : 'waiting', games: r.games.length,
      tour: r.tour, phase: r.phase, cap: r.cap,
      open: r.mode === 'duel' ? r.seats.includes(null) : r.queue.length < r.cap && (!r.tour || r.phase === 'open'),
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
