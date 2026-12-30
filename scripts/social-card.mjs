// Optional GitHub social preview. Run on Windows after npm run build.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdir, writeFile } from 'node:fs/promises';
const canvas = createCanvas(1280, 640),
  ctx = canvas.getContext('2d');
const bg = ctx.createRadialGradient(965, 320, 40, 965, 320, 880);
bg.addColorStop(0, '#223e50');
bg.addColorStop(0.5, '#101c2a');
bg.addColorStop(1, '#0b111d');
ctx.fillStyle = bg;
ctx.fillRect(0, 0, 1280, 640);
const dot = (x, y, r, c) => {
  ctx.fillStyle = c;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
};
const line = (x, y, a, b, c, w = 1) => {
  ctx.strokeStyle = c;
  ctx.lineWidth = w;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(a, b);
  ctx.stroke();
};
for (let y = 0; y < 640; y += 26) for (let x = 650; x < 1280; x += 26) dot(x, y, 1.2, '#6d93a833');
const pts = [
  [738, 220],
  [838, 110],
  [1020, 79],
  [1192, 162],
  [1151, 340],
  [1220, 460],
  [1066, 531],
  [854, 569],
  [748, 451],
  [699, 358],
  [976, 319],
  [808, 284],
  [950, 152],
  [1120, 432]
];
for (const [i, j] of [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 8],
  [8, 9],
  [9, 0],
  [10, 11],
  [11, 0],
  [11, 1],
  [11, 8],
  [10, 7],
  [10, 8],
  [10, 3],
  [10, 4],
  [1, 12],
  [2, 12],
  [3, 12],
  [12, 10],
  [12, 11],
  [10, 13],
  [13, 5],
  [13, 6],
  [13, 4],
  [13, 7],
  [11, 9],
  [4, 2],
  [6, 10]
])
  line(...pts[i], ...pts[j], i === 10 ? '#568a99' : '#335063', 1.8);
pts.forEach(([x, y], i) => {
  const c = ['#56cebc', '#ffa448', '#8daade'][i % 3];
  dot(x, y, 13, c + '20');
  dot(x, y, [6, 8, 5, 8, 6][i % 5], c);
});
ctx.shadowBlur = 46;
ctx.shadowColor = '#020617aa';
ctx.shadowOffsetY = 16;
ctx.drawImage(await loadImage('dist/zhiyu.png'), 846, 197, 246, 246);
ctx.shadowBlur = 0;
ctx.shadowOffsetY = 0;
function label(text, x, y, size, color, bold = true, font = 'Microsoft YaHei') {
  ctx.font = (bold ? 'bold ' : '') + size + 'px "' + font + '"';
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}
line(88, 142, 144, 142, '#69e1cb', 4);
label('PERSONAL KNOWLEDGE BASE', 162, 150, 21, '#72dac6', true, 'Segoe UI');
label('知隅', 83, 282, 102, '#f2f6ff');
label('LLM Wiki', 314, 280, 68, '#86ecd2', true, 'Segoe UI');
label('问答能查到出处，笔记能带走。', 88, 374, 36, '#e1eaf3', false);
line(88, 450, 595, 450, '#2a3c50', 2);
label('Markdown    /    Obsidian    /    Windows', 88, 507, 24, '#9cb2cb', false, 'Segoe UI');
await mkdir('test-results', { recursive: true });
await writeFile('test-results/zhiyu-social.png', canvas.toBuffer('image/png'));
