import test from 'node:test';
import assert from 'node:assert/strict';
import { findWin, growth, MAX_SIZE, START_SIZE } from '../public/shared/rules.js';

// Dựng một hàng ngang tại dòng 7, bắt đầu từ cột x
function row(text, x = 3, size = 15) {
  const b = new Uint8Array(size * size);
  [...text].forEach((c, i) => { b[7 * size + x + i] = c === 'X' ? 1 : c === 'O' ? 2 : 0; });
  return (at, block2) => findWin(b, size, 7 * size + x + at, block2);
}

test('năm quân liên tiếp thắng, bốn quân thì chưa', () => {
  assert.equal(row('XXXXX')(2, false).length, 5);
  assert.equal(row('XXXX')(2, false), null);
  assert.equal(row('XX.XXX')(4, false), null);
});

test('chặn hai đầu chỉ có tác dụng khi bật luật', () => {
  assert.equal(row('OXXXXXO')(3, true), null);
  assert.equal(row('OXXXXXO')(3, false).length, 5);
  assert.equal(row('OXXXXX.')(3, true).length, 5);
  assert.equal(row('OXXXXXXO')(3, true), null);
});

test('mép bàn cờ không tính là một đầu bị chặn', () => {
  assert.equal(row('XXXXXO', 0)(0, true).length, 5);
});

test('không nối chuỗi qua mép bàn cờ', () => {
  const b = new Uint8Array(225);
  for (const i of [12, 13, 14, 15, 16]) b[i] = 1;
  assert.equal(findWin(b, 15, 14, false), null);
});

test('thắng dọc và hai đường chéo', () => {
  for (const step of [15, 16, 14]) {
    const b = new Uint8Array(225);
    for (let k = 0; k < 5; k++) b[37 + k * step] = 2;
    assert.equal(findWin(b, 15, 37 + 2 * step, true).length, 5);
  }
});

test('bàn vô hạn: đi mãi một hướng vẫn luôn có ô trống trước mặt', () => {
  for (const [ux, uy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1]]) {
    let size = START_SIZE, moves = [];
    for (let k = 0; k < 90; k++) {
      const last = moves.at(-1) ?? 10 * size + 10;
      const x = (last % size) + ux, y = Math.floor(last / size) + uy;
      assert.ok(x >= 0 && y >= 0 && x < size && y < size, `kẹt ở nước ${k}, hướng ${ux},${uy}`);
      moves.push(y * size + x);
      const g = growth(moves, size);
      if (!g) continue;
      const seen = moves.map((i) => [i % size + g.shift[0], Math.floor(i / size) + g.shift[1]]);
      assert.ok(seen.every(([p, q]) => p >= 0 && q >= 0 && p < g.size && q < g.size), 'mất quân');
      assert.ok(g.shift.every((v) => v % 5 === 0));
      moves = seen.map(([p, q]) => q * g.size + p);
      size = g.size;
      assert.ok(size <= MAX_SIZE);
    }
  }
  assert.equal(growth([], 20), null);
  assert.equal(growth([10 * 20 + 10], 20), null);
});
