// Luật chơi, dùng chung cho server và trình duyệt.
// Bàn cờ là mảng phẳng size*size: 0 = trống, 1 = X, 2 = O.

export const MIN_SIZE = 10;
export const MAX_SIZE = 100;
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
