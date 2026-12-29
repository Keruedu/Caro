// Hình tự vẽ: bàn tay oẳn tù tì và bộ biểu cảm. Chuyển động nằm ở art.css.
function draw(html) {
  const t = document.createElement('template');
  t.innerHTML = html;
  return t.content.firstElementChild;
}

// Bàn tay đeo găng chỉ về bên phải. Mỗi ngón có hai phần: đốt gập nằm trước lòng bàn tay
// và ngón duỗi nằm sau. Đổi data-pose thì ngón tự thụt vào hoặc bung ra.
export const POSES = ['scissors', 'rock', 'paper']; // Kéo, búa, bao, đúng thứ tự của server
const FINGER_Y = [54, 74, 94, 114], FOLD_X = [119, 123, 120, 114];
const THUMB = 'M74 66H140', GLOVE = 'stroke="url(#glove)"';
export function hand(pose, box = '0 0 190 160') {
  const long = (cls, attr) => `<g class="${cls}" ${attr}>${FINGER_Y.map((y, i) => `<path class="f${i}" d="M96 ${y}H190"/>`).join('')}<path class="thumb" d="${THUMB}"/></g>`;
  const both = (cls, d) => `<g class="${cls}"><path class="ol" d="${d}"/><path class="fl" ${GLOVE} d="${d}"/></g>`;
  return draw(`<svg class="hand" data-pose="${pose}" viewBox="${box}" aria-hidden="true">
    <path class="sleeve" d="M-420 64H30V108H-420z"/>
    <rect class="palm-ol" x="44" y="42" width="66" height="84" rx="26"/>${long('ext ol', '')}
    <rect class="cuff" x="16" y="50" width="38" height="68" rx="11"/><path class="cuff-shine" d="M25 61V83"/>
    ${long('ext fl', GLOVE)}<rect x="44" y="42" width="66" height="84" rx="26" fill="url(#glove)"/>
    <path class="crease" d="M66 104q22 4 32-14M62 88q14 2 24-12"/>
    <g class="folds">${FINGER_Y.map((y, i) => both(`fold k${i}`, `M92 ${y}H${FOLD_X[i]}`)).join('')}${both('fold tuck', 'M66 72H102')}</g>
  </svg>`);
}

// Mặt men tròn, cùng kiểu mép dày và vệt sáng với quân X, O
const head = (tone, inner) => `<g class="head"><circle class="rim ${tone}" cx="50" cy="55" r="40"/><circle class="skin" cx="50" cy="48" r="40" fill="url(#${tone})"/><path class="gleam" d="M19 41A32 32 0 0 1 38 19"/>${inner}</g>`;
const drop = (cls) => `<path class="drop ${cls}" d="M0-10C6-2 7 2 7 5A7 7 0 0 1-7 5C-7 2-6-2 0-10z"/>`;
const star = (cls) => `<path class="star ${cls}" d="M0-9Q1.5-1.5 9 0 1.5 1.5 0 9-1.5 1.5-9 0-1.5-1.5 0-9z"/>`;
const eye = (x, y) => `<circle class="white" cx="${x}" cy="${y}" r="9"/>`;

const FACES = {
  laugh: head('sun', `<path class="ink" d="M24 42q8-12 17 0M59 42q8-12 17 0"/>
    <g class="mouth"><path class="hole" d="M26 52H74C74 67 64 77 50 77S26 67 26 52z"/><path class="teeth" d="M30 54H70V60Q50 64 30 60z"/><path class="tongue" d="M36 71Q50 60 64 71 58 75.5 50 75.5T36 71z"/></g>`)
    + `<g transform="translate(12 52)">${drop('left')}</g><g transform="translate(88 52)">${drop('right')}</g>`,
  wow: `<path class="ray" d="M12 13 5 5M50 1V-9M88 13 95 5"/>` + head('peach', `<path class="ink brow" d="M23 27q8-8 17-4M60 23q9-4 17 4"/>
    ${eye(33, 41)}${eye(67, 41)}<g class="pupils"><circle cx="33" cy="41" r="4.2"/><circle cx="67" cy="41" r="4.2"/></g><ellipse class="hole mouth" cx="50" cy="67" rx="9" ry="12"/>`),
  cry: head('sky', `<path class="ink" d="M22 34 38 26M78 34 62 26M24 43q8 7 16 0M60 43q8 7 16 0"/>
    <path class="hole mouth" d="M34 73C35 56 65 56 66 73 58 78 42 78 34 73z"/><path class="stream" d="M32 49V80M68 49V80"/>`)
    + `<g transform="translate(22 86)">${drop('left')}</g><g transform="translate(78 86)">${drop('right')}</g>`,
  fire: `<g class="sparks"><circle cx="24" cy="24" r="3.5"/><circle cx="76" cy="26" r="3"/><circle cx="64" cy="8" r="2.5"/></g>
    <path class="flame" fill="url(#ember)" d="M52 3C55 21 82 32 85 59 87 81 71 97 50 97S13 81 15 59C16 46 24 40 27 27 34 31 38 37 39 44 47 34 52 20 52 3z"/>
    <path class="core" d="M51 42C55 53 71 59 71 76A21 20 0 0 1 29 76C29 63 46 57 51 42z"/>
    <path class="ink" d="M31 60 43 66M69 60 57 66M39 82Q50 91 61 82"/><g class="pupils"><circle cx="40" cy="73" r="4"/><circle cx="60" cy="73" r="4"/></g>`,
  think: `<g class="dots"><circle cx="80" cy="13" r="4"/><circle cx="90" cy="3" r="5"/><circle cx="103" cy="-7" r="6.5"/></g>` + head('mint', `<path class="ink" d="M23 31H40"/><path class="ink brow" d="M60 25q8-8 17 0"/>
    ${eye(33, 43)}${eye(67, 41)}<g class="pupils"><circle cx="36" cy="40" r="4.2"/><circle cx="70" cy="38" r="4.2"/></g><path class="ink" d="M42 67Q52 69 62 62"/>`)
    + `<g class="chin"><path class="ol" d="M31 88 57 79"/><rect class="palm-ol" x="14" y="76" width="27" height="24" rx="10"/><path class="fl" ${GLOVE} d="M31 88 57 79"/><rect x="14" y="76" width="27" height="24" rx="10" fill="url(#glove)"/></g>`,
};

export function face(kind) {
  if (kind === 'nice') {
    const h = hand('thumb', '4 -4 136 140');
    h.classList.add('face', 'nice');
    h.append(...draw(`<svg><g transform="translate(26 22) scale(1.5)">${star('s1')}</g><g transform="translate(118 20) scale(1.8)">${star('s2')}</g><g transform="translate(130 48)">${star('s3')}</g></svg>`).children);
    return h;
  }
  return draw(`<svg class="face ${kind}" viewBox="0 0 100 100" aria-hidden="true">${FACES[kind]}</svg>`);
}
