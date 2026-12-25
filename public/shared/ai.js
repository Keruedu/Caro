// Máy đánh caro. Không phụ thuộc DOM nên chạy được trong Web Worker lẫn Node (để test).
//
// Mỗi ô trống, với mỗi màu và mỗi hướng, có một "mã cửa sổ" 20 bit mô tả 10 ô lân cận
// (cách tối đa 5 ô). Mã được tra ra thế cờ sẽ tạo thành nếu đánh vào ô đó.
// Đánh / rút một quân chỉ cộng trừ vào mã của 40 ô xung quanh nên tìm kiếm rất nhanh.

const EMPTY = 0, OWN = 1, OPP = 2, EDGE = 3;
export const NONE = 0, TWO = 1, OPEN2 = 2, THREE = 3, OPEN3 = 4, FOUR = 5, OPEN4 = 6, FIVE = 7;

// Vị trí 0..9 trong cửa sổ ứng với khoảng cách -5..-1, 1..5
const cellAt = (code, pos) => (code >> (2 * pos)) & 3;

class ShapeTable {
  constructor(block2) {
    this.block2 = block2;
    this.memo = new Int8Array(1 << 20).fill(-1);
  }

  isWin(code) {
    let a = 0;
    while (a < 5 && cellAt(code, 5 + a) === OWN) a++;
    let b = 0;
    while (b < 5 && cellAt(code, 4 - b) === OWN) b++;
    if (a + b + 1 < 5) return false;
    if (!this.block2) return true;
    const right = a < 5 && cellAt(code, 5 + a) === OPP;
    const left = b < 5 && cellAt(code, 4 - b) === OPP;
    return !(left && right);
  }

  canWinNext(code) {
    for (let p = 0; p < 10; p++) {
      if (cellAt(code, p) === EMPTY && this.isWin(code | (OWN << (2 * p)))) return true;
    }
    return false;
  }

  get(code) {
    const m = this.memo[code];
    return m >= 0 ? m : (this.memo[code] = this.classify(code));
  }

  classify(code) {
    if (this.isWin(code)) return FIVE;
    if (this.canWinNext(code)) {
      // Tứ mở: đối phương chặn ô nào cũng vẫn còn đường thắng.
      for (let p = 0; p < 10; p++) {
        if (cellAt(code, p) === EMPTY && !this.canWinNext(code | (OPP << (2 * p)))) return FOUR;
      }
      return OPEN4;
    }
    let best = NONE;
    for (let p = 0; p < 10; p++) {
      if (cellAt(code, p) !== EMPTY) continue;
      const next = this.get(code | (OWN << (2 * p)));
      const mine = next === OPEN4 ? OPEN3 : next === FOUR ? THREE : next === OPEN3 ? OPEN2 : next === THREE ? TWO : NONE;
      if (mine > best) best = mine;
    }
    return best;
  }
}

const tables = new Map();
export function shapeTable(block2) {
  const key = !!block2;
  if (!tables.has(key)) tables.set(key, new ShapeTable(key));
  return tables.get(key);
}

const ORDER = [0, 12, 100, 120, 1000, 1200, 12000, 100000];
const EVAL = [0, 2, 12, 14, 60, 70, 260, 400];
const WIN = 1000000;
const TT_SIZE = 1 << 17;
const OUT_OF_TIME = Symbol('out of time');

let seed = 0x9e3779b9;
function rand32() {
  seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
  return seed | 0;
}

export class Engine {
  constructor(size, block2) {
    const n = size * size;
    this.size = size;
    this.n = n;
    this.table = shapeTable(block2);
    this.board = new Uint8Array(n);
    this.code = new Int32Array(2 * n * 4);
    this.shape = new Uint8Array(2 * n * 4);
    this.cls = new Uint8Array(2 * n);
    this.order = new Int32Array(2 * n);
    this.ev = new Int32Array(2 * n);
    this.total = [0, 0];
    this.near = new Uint8Array(n);
    // Số quân nằm cách hàng / cột này tối đa 5 ô, để bỏ qua vùng trống khi quét
    this.busy = new Uint16Array(size);
    this.busyCol = new Uint16Array(size);
    this.count = 0;
    this.h1 = 0;
    this.h2 = 0;
    this.z1 = Int32Array.from({ length: 2 * n }, rand32);
    this.z2 = Int32Array.from({ length: 2 * n }, rand32);
    this.neighbor = new Int16Array(n * 40).fill(-1);
    this.nearList = [];

    const dirs = [[1, 0], [0, 1], [1, 1], [1, -1]];
    for (let i = 0; i < n; i++) {
      const x = i % size, y = (i - x) / size;
      const around = [];
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const X = x + dx, Y = y + dy;
        if ((dx || dy) && X >= 0 && Y >= 0 && X < size && Y < size) around.push(Y * size + X);
      }
      this.nearList.push(around);
      for (let d = 0; d < 4; d++) {
        let code = 0;
        for (let p = 0; p < 10; p++) {
          const k = p < 5 ? p - 5 : p - 4;
          const X = x + k * dirs[d][0], Y = y + k * dirs[d][1];
          if (X < 0 || Y < 0 || X >= size || Y >= size) code |= EDGE << (2 * p);
          else this.neighbor[i * 40 + d * 10 + p] = Y * size + X;
        }
        for (let c = 0; c < 2; c++) {
          this.code[(c * n + i) * 4 + d] = code;
          this.shape[(c * n + i) * 4 + d] = this.table.get(code);
        }
      }
      for (let c = 0; c < 2; c++) {
        this.refresh(c * n + i);
        this.total[c] += this.ev[c * n + i];
      }
    }
  }

  refresh(k) {
    const s = this.shape;
    let max = 0, order = 0, ev = 0, fours = 0, threes = 0;
    for (let d = 0; d < 4; d++) {
      const v = s[k * 4 + d];
      if (v > max) max = v;
      order += ORDER[v];
      ev += EVAL[v];
      if (v === FOUR) fours++;
      else if (v === OPEN3) threes++;
    }
    if (fours >= 2 && max < OPEN4) { max = OPEN4; order += 10000; ev += 200; }
    else if (fours && threes) { order += 7000; ev += 160; }
    else if (threes >= 2) { order += 3000; ev += 90; }
    this.cls[k] = max;
    this.order[k] = order;
    this.ev[k] = ev;
  }

  // sign = 1: đặt quân, sign = -1: rút quân. c = 0 | 1
  apply(i, c, sign) {
    const { n, board, code, shape, neighbor, table, total, ev } = this;
    if (sign > 0) {
      total[0] -= ev[i];
      total[1] -= ev[n + i];
      board[i] = c + 1;
      this.count++;
    }
    const base = i * 40;
    for (let d = 0; d < 4; d++) for (let p = 0; p < 10; p++) {
      const q = neighbor[base + d * 10 + p];
      if (q < 0) continue;
      const shift = 2 * (9 - p);
      const empty = board[q] === 0;
      for (let side = 0; side < 2; side++) {
        const k = side * n + q;
        const next = (code[k * 4 + d] += sign * ((side === c ? OWN : OPP) << shift));
        if (!empty) continue;
        const sh = table.get(next);
        if (sh === shape[k * 4 + d]) continue;
        shape[k * 4 + d] = sh;
        total[side] -= ev[k];
        this.refresh(k);
        total[side] += ev[k];
      }
    }
    for (const q of this.nearList[i]) this.near[q] += sign;
    const y = Math.floor(i / this.size);
    for (let r = Math.max(0, y - 5); r <= Math.min(this.size - 1, y + 5); r++) this.busy[r] += sign;
    const x = i % this.size;
    for (let r = Math.max(0, x - 5); r <= Math.min(this.size - 1, x + 5); r++) this.busyCol[r] += sign;
    this.h1 ^= this.z1[c * n + i];
    this.h2 ^= this.z2[c * n + i];
    if (sign < 0) {
      board[i] = 0;
      this.count--;
      // Các quân quanh ô này có thể đã đổi khi ô còn bị chiếm nên phải tra lại.
      for (let side = 0; side < 2; side++) {
        const k = side * n + i;
        for (let d = 0; d < 4; d++) shape[k * 4 + d] = table.get(code[k * 4 + d]);
        this.refresh(k);
        total[side] += ev[k];
      }
    }
  }

  put(i, c) { this.apply(i, c, 1); }
  take(i, c) { this.apply(i, c, -1); }

  // Khoảng cột có quân: [đầu, cuối)
  columns() {
    const { busyCol, size } = this;
    let lo = 0, hi = size;
    while (lo < hi && !busyCol[lo]) lo++;
    while (hi > lo && !busyCol[hi - 1]) hi--;
    return [lo, hi];
  }

  // Ô trống có thế mạnh nhất của màu c
  strongest(c) {
    let best = -1, max = -1;
    const { size, board, cls, busy } = this;
    const off = c * this.n;
    const [lo, hi] = this.columns();
    for (let y = 0; y < size; y++) {
      if (!busy[y]) continue;
      for (let i = y * size + lo, end = y * size + hi; i < end; i++) {
        if (board[i] === 0 && cls[off + i] > max) { max = cls[off + i]; best = i; }
      }
    }
    return { cls: max, idx: best };
  }

  candidates(s, limit, onlyThreats) {
    const { n, size, board, cls, order, near, busy } = this;
    const a = s * n, b = (1 - s) * n;
    const list = [];
    const [lo, hi] = this.columns();
    for (let y = 0; y < size; y++) {
      if (!busy[y]) continue;
      for (let i = y * size + lo, end = y * size + hi; i < end; i++) {
        if (!near[i] || board[i]) continue;
        if (onlyThreats && cls[a + i] < FOUR && cls[b + i] < FOUR) continue;
        list.push({ i, v: order[a + i] * 1.15 + order[b + i] });
      }
    }
    list.sort((p, q) => q.v - p.v);
    if (list.length > limit) list.length = limit;
    return list;
  }

  search(depth, alpha, beta, s, ply) {
    if ((++this.nodes & 255) === 0 && Date.now() > this.deadline) throw OUT_OF_TIME;
    if (this.count === this.n) return 0;
    const o = 1 - s;
    const mine = this.strongest(s);
    if (mine.cls === FIVE) return WIN - ply - 1;
    const theirs = this.strongest(o);
    if (theirs.cls === FIVE) {
      if (ply > 40) return -this.total[o];
      this.put(theirs.idx, s); // Nước bắt buộc, không trừ độ sâu
      try { return -this.search(depth, -beta, -alpha, o, ply + 1); } finally { this.take(theirs.idx, s); }
    }
    if (mine.cls === OPEN4) return WIN - ply - 3;
    if (depth <= 0) return Math.round(this.total[s] * 1.15 - this.total[o]);

    const slot = (this.h1 ^ (s ? 0x55555555 : 0)) & (TT_SIZE - 1);
    const lock = this.h2 ^ (s ? 0x33333333 : 0);
    let first = -1;
    if (this.ttLock[slot] === lock && this.ttFlag[slot]) {
      first = this.ttMove[slot];
      if (this.ttDepth[slot] >= depth) {
        const v = this.ttVal[slot], f = this.ttFlag[slot];
        if (f === 1 || (f === 2 && v >= beta) || (f === 3 && v <= alpha)) return v;
      }
    }

    const list = this.candidates(s, depth > 2 ? 12 : 9, theirs.cls === OPEN4);
    if (!list.length) return Math.round(this.total[s] - this.total[o]);
    if (first >= 0) {
      const at = list.findIndex((m) => m.i === first);
      if (at > 0) list.unshift(list.splice(at, 1)[0]);
    }

    const alpha0 = alpha;
    let best = -Infinity, move = list[0].i;
    for (const { i } of list) {
      this.put(i, s);
      let v;
      try { v = -this.search(depth - 1, -beta, -alpha, o, ply + 1); } finally { this.take(i, s); }
      if (v > best) { best = v; move = i; }
      if (v > alpha) alpha = v;
      if (alpha >= beta) break;
    }
    // Điểm thắng phụ thuộc số nước đã đi nên không lưu lại.
    if (Math.abs(best) < WIN - 1000) {
      this.ttLock[slot] = lock;
      this.ttDepth[slot] = depth;
      this.ttVal[slot] = best;
      this.ttMove[slot] = move;
      this.ttFlag[slot] = best >= beta ? 2 : best <= alpha0 ? 3 : 1;
    }
    return best;
  }

  // Các ô mà màu c đánh vào sẽ tạo được tứ
  foursOf(c) {
    const { size, board, cls, busy } = this;
    const off = c * this.n, list = [];
    const [lo, hi] = this.columns();
    for (let y = 0; y < size; y++) {
      if (!busy[y]) continue;
      for (let i = y * size + lo, end = y * size + hi; i < end; i++) if (board[i] === 0 && cls[off + i] >= FOUR) list.push(i);
    }
    return list;
  }

  // Tìm đường thắng bằng chuỗi tứ liên tiếp. Trả về nước đầu tiên hoặc -1.
  fours(c, depth, budget) {
    if (budget.left-- <= 0) return -1;
    const mine = this.strongest(c);
    if (mine.cls === FIVE) return mine.idx;
    const theirs = this.strongest(1 - c);
    const forced = theirs.cls === FIVE ? theirs.idx : -1;
    if (forced < 0 && mine.cls === OPEN4) return mine.idx;
    if (depth <= 0 || mine.cls < FOUR) return -1;
    for (const i of this.foursOf(c)) {
      if (forced >= 0 && i !== forced) continue;
      this.put(i, c);
      const reply = this.strongest(c);
      let ok = false;
      if (reply.cls === FIVE) {
        if (this.strongest(1 - c).cls !== FIVE) {
          this.put(reply.idx, 1 - c);
          ok = this.fours(c, depth - 1, budget) >= 0;
          this.take(reply.idx, 1 - c);
        }
      }
      this.take(i, c);
      if (ok) return i;
    }
    return -1;
  }

  think(s, { maxDepth, timeMs, useFours, random = Math.random }) {
    if (this.count === 0) return (this.size >> 1) * (this.size + 1);
    const mine = this.strongest(s);
    if (mine.cls === FIVE) return mine.idx;
    const theirs = this.strongest(1 - s);
    if (theirs.cls === FIVE) return theirs.idx;
    if (mine.cls === OPEN4) return mine.idx;
    if (useFours) {
      const win = this.fours(s, 12, { left: 6000 });
      if (win >= 0) return win;
    }

    let list = this.candidates(s, 18, theirs.cls === OPEN4);
    if (!list.length) list = this.candidates(s, 18, false);
    if (!list.length) return this.board.indexOf(0);
    // Vài nước đầu thêm chút ngẫu nhiên để các ván không giống hệt nhau
    if (this.count < 4) {
      for (const m of list) m.v *= 0.9 + random() * 0.2;
      list.sort((p, q) => q.v - p.v);
    }
    if (useFours) {
      const safe = list.filter(({ i }) => {
        this.put(i, s);
        const lost = this.fours(1 - s, 8, { left: 500 }) >= 0;
        this.take(i, s);
        return !lost;
      });
      if (safe.length) list = safe;
    }
    if (list.length === 1) return list[0].i;

    this.ttLock ??= new Int32Array(TT_SIZE);
    this.ttVal ??= new Int32Array(TT_SIZE);
    this.ttMove ??= new Int16Array(TT_SIZE);
    this.ttDepth ??= new Int8Array(TT_SIZE);
    this.ttFlag ??= new Uint8Array(TT_SIZE);
    this.nodes = 0;
    this.deadline = Date.now() + timeMs;
    this.reached = 0;

    let best = list[0].i;
    try {
      for (let depth = 1; depth <= maxDepth; depth++) {
        let alpha = -Infinity, pick = -1;
        for (const m of list) {
          this.put(m.i, s);
          let v;
          try { v = -this.search(depth - 1, -Infinity, -alpha, 1 - s, 1); } finally { this.take(m.i, s); }
          m.s = v;
          if (v > alpha) {
            alpha = v;
            // Nước xét đầu là nước tốt nhất vòng trước nên hết giờ giữa chừng vẫn an toàn
            best = pick = m.i;
          }
        }
        this.reached = depth;
        if (Math.abs(alpha) > WIN - 1000) break;
        const at = list.findIndex((m) => m.i === pick);
        list.unshift(list.splice(at, 1)[0]);
      }
    } catch (e) {
      if (e !== OUT_OF_TIME) throw e;
    }
    return best;
  }
}

export const LEVELS = ['easy', 'medium', 'hard'];

/** Chọn nước cho bên đang tới lượt. moves: danh sách ô theo thứ tự, X đi trước. */
export function chooseMove({ size, block2, moves, level, timeMs = 1200, random = Math.random }) {
  const e = new Engine(size, block2);
  moves.forEach((i, k) => e.put(i, k & 1));
  const s = moves.length & 1;

  if (level === 'easy') {
    if (!moves.length) return e.think(s, {});
    const mine = e.strongest(s);
    if (mine.cls === FIVE) return mine.idx;
    const theirs = e.strongest(1 - s);
    if (theirs.cls === FIVE && random() < 0.85) return theirs.idx;
    const list = e.candidates(s, 6, false);
    if (!list.length) return e.board.indexOf(0);
    for (const m of list) m.v *= 0.35 + random();
    return list.reduce((p, q) => (q.v > p.v ? q : p)).i;
  }
  if (level === 'medium') return e.think(s, { maxDepth: 2, timeMs, useFours: false, random });
  return e.think(s, { maxDepth: 12, timeMs, useFours: true, random });
}
