import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine, chooseMove, FIVE, FOUR, OPEN3, OPEN4, NONE } from '../public/shared/ai.js';
import { findWin } from '../public/shared/rules.js';

function rng(seed) {
  return () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}

function shapeOf(text, block2) {
  const e = new Engine(15, block2);
  const at = text.indexOf('*');
  [...text].forEach((c, i) => {
    if (c === 'X') e.put(7 * 15 + 2 + i, 0);
    if (c === 'O') e.put(7 * 15 + 2 + i, 1);
  });
  return e.shape[(7 * 15 + 2 + at) * 4];
}

test('nhận diện thế cờ', () => {
  assert.equal(shapeOf('..XX*XX..', false), FIVE);
  assert.equal(shapeOf('OXX*XXO', true), NONE);
  assert.equal(shapeOf('OXX*XXO', false), FIVE);
  assert.equal(shapeOf('..XX*X..', false), OPEN4);
  assert.equal(shapeOf('.OXX*X..', false), FOUR);
  assert.equal(shapeOf('...X*X...', false), OPEN3);
});

test('đánh rồi rút quân trả trạng thái về như cũ', () => {
  const r = rng(7);
  const e = new Engine(15, true);
  const snap = () => JSON.stringify([[...e.code], [...e.cls], [...e.ev], e.total, [...e.near], [...e.busy], [...e.busyCol], e.h1, e.h2]);
  const start = snap();
  const played = [];
  for (let k = 0; k < 60; k++) {
    let i;
    do i = Math.floor(r() * 225); while (e.board[i]);
    e.put(i, k & 1);
    played.push(i);
  }
  // total phải khớp với tổng tính lại từ đầu
  for (let c = 0; c < 2; c++) {
    let sum = 0;
    for (let i = 0; i < 225; i++) if (!e.board[i]) sum += e.ev[c * 225 + i];
    assert.equal(e.total[c], sum);
  }
  while (played.length) e.take(played.pop(), played.length & 1);
  assert.equal(snap(), start);
});

const at = (x, y) => y * 15 + x;

test('máy vừa và khó ăn ngay khi có thể thắng, và chặn khi sắp thua', () => {
  for (const level of ['medium', 'hard']) {
    const win = [at(5, 5), at(0, 0), at(6, 5), at(2, 0), at(7, 5), at(4, 0), at(8, 5), at(6, 0)];
    assert.ok([at(4, 5), at(9, 5)].includes(chooseMove({ size: 15, block2: true, level, moves: win })));
    const block = [at(5, 5), at(4, 5), at(6, 5), at(0, 0), at(7, 5), at(2, 0), at(8, 5)];
    assert.equal(chooseMove({ size: 15, block2: false, level, moves: block }), at(9, 5));
  }
});

export function playGame(levels, { size = 15, block2 = true, timeMs = 60, seed = 1 } = {}) {
  const random = rng(seed);
  const board = new Uint8Array(size * size);
  const moves = [];
  while (moves.length < size * size) {
    const s = moves.length & 1;
    const i = chooseMove({ size, block2, moves, level: levels[s], timeMs, random });
    assert.ok(Number.isInteger(i) && i >= 0 && i < size * size && !board[i], `nước không hợp lệ: ${i}`);
    board[i] = s + 1;
    moves.push(i);
    if (findWin(board, size, i, block2)) return s;
  }
  return -1;
}

test('máy khó thắng máy dễ ở cả hai luật và hai cỡ bàn', () => {
  assert.equal(playGame(['easy', 'hard'], { seed: 3 }), 1);
  assert.equal(playGame(['hard', 'easy'], { seed: 4, block2: false }), 0);
  assert.equal(playGame(['easy', 'hard'], { seed: 5, size: 20 }), 1);
  assert.equal(playGame(['easy', 'hard'], { seed: 6, size: 100, timeMs: 150 }), 1);
});
