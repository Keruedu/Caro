// Luật chơi, dùng chung cho server và trình duyệt.
// Bàn cờ là mảng phẳng size*size: 0 = trống, 1 = X, 2 = O.

export const MIN_SIZE = 10;
export const MAX_SIZE = 100;
export const START_SIZE = 20; // Bàn vô hạn bắt đầu từ cỡ này
const PAD = 4, GROW = 5; // Còn dưới PAD ô trống tới mép thì nới; GROW khớp với vạch đậm mỗi 5 ô
export const DIRS = [[1, 0], [0, 1], [1, 1], [1, -1]];

/**
 * Tìm chuỗi thắng đi qua ô vừa đánh.
 * block2 = true: chuỗi bị quân đối phương chặn cả hai đầu thì không thắng
 * (mép bàn cờ không tính là chặn).
 * @returns {number[] | null} các ô của chuỗi thắng
 */
export function findWin(board, size, idx, block2) {
  const me = board[idx];
  if (!me) return null;
  const x0 = idx % size;
  const y0 = (idx - x0) / size;
  const at = (x, y) => (x < 0 || y < 0 || x >= size || y >= size ? 0 : board[y * size + x]);

  for (const [dx, dy] of DIRS) {
    let a = 1;
    while (at(x0 + a * dx, y0 + a * dy) === me) a++;
    let b = 1;
    while (at(x0 - b * dx, y0 - b * dy) === me) b++;
    if (a + b - 1 < 5) continue;
    if (block2 && at(x0 + a * dx, y0 + a * dy) && at(x0 - b * dx, y0 - b * dy)) continue;
    const line = [];
    for (let k = -(b - 1); k <= a - 1; k++) line.push((y0 + k * dy) * size + x0 + k * dx);
    return line;
  }
  return null;
}

/**
 * Bàn vô hạn: có quân sát mép thì nới bàn, hoặc bỏ bớt phần trống phía đối diện khi đã chạm cỡ lớn nhất.
 * @returns {{ size: number, shift: [number, number] } | null} cỡ mới và số ô phải dời các quân
 */
export function growth(moves, size) {
  if (!moves.length) return null;
  const axis = (at) => {
    const lo = Math.min(...moves.map(at)), hi = Math.max(...moves.map(at));
    return { lo, hi, before: lo < PAD ? GROW : 0, after: size - 1 - hi < PAD ? GROW : 0 };
  };
  const axes = [axis((i) => i % size), axis((i) => Math.floor(i / size))];
  const want = size + Math.max(...axes.map((a) => a.before + a.after));
  if (want === size) return null;
  const next = Math.min(MAX_SIZE, want), room = next - size;
  const shift = axes.map(({ lo, hi, before, after }) => {
    // Đưa các quân về gần giữa, nhưng không cắt mất ô nào nếu bàn còn nới được
    const middle = Math.round(((next - 1 - hi - lo) / 2) / GROW) * GROW;
    const [min, max] = next === want ? [before, room - after] : [Math.ceil(-lo / GROW) * GROW, Math.floor((next - 1 - hi) / GROW) * GROW];
    return Math.min(max, Math.max(min, middle)) + 0;
  });
  return room || shift[0] || shift[1] ? { size: next, shift } : null;
}
