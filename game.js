'use strict';

const COLS = 10;
const ROWS = 20;
const BLOCK = 30;
const WILD = 9;        // celda comodín
const TINT = 10;       // pieza especial Tinte
const TINT_EVERY = 5;  // líneas eliminadas entre cada Tinte

const COLORS = [
  null,
  '#4dd0e1', // I - cyan
  '#ffd54f', // O - yellow
  '#ba68c8', // T - purple
  '#81c784', // S - green
  '#e57373', // Z - red
  '#90caf9', // J - azul pálido
  '#ffb74d', // L - orange
  '#9e9e9e', // Tuerca - gris metálico
  '#f5f5f5', // Comodín - se dibuja con degradado
  '#e91e63', // Tinte - magenta
];

const PIECES = [
  null,
  [[0,0,0,0],[1,1,1,1],[0,0,0,0],[0,0,0,0]], // I
  [[2,2],[2,2]],                               // O
  [[0,3,0],[3,3,3],[0,0,0]],                  // T
  [[0,4,4],[4,4,0],[0,0,0]],                  // S
  [[5,5,0],[0,5,5],[0,0,0]],                  // Z
  [[6,0,0],[6,6,6],[0,0,0]],                  // J
  [[0,0,7],[7,7,7],[0,0,0]],                  // L
  [[8,8,8],[8,0,8],[8,8,8]],                  // Tuerca (hueco central)
];

const LINE_SCORES = [0, 100, 300, 500, 800];

const canvas = document.getElementById('board');
const ctx = canvas.getContext('2d');
const nextCanvas = document.getElementById('next-canvas');
const nextCtx = nextCanvas.getContext('2d');
const scoreEl = document.getElementById('score');
const linesEl = document.getElementById('lines');
const levelEl = document.getElementById('level');
const overlay = document.getElementById('overlay');
const overlayTitle = document.getElementById('overlay-title');
const overlayScore = document.getElementById('overlay-score');
const restartBtn = document.getElementById('restart-btn');

let board, current, next, score, lines, level, paused, gameOver, lastTime, dropAccum, dropInterval, animId, pendingTints;

function createBoard() {
  return Array.from({ length: ROWS }, () => new Array(COLS).fill(0));
}

function randomPiece() {
  const type = Math.floor(Math.random() * (PIECES.length - 1)) + 1;
  const shape = PIECES[type].map(row => [...row]);
  return { type, shape, x: Math.floor(COLS / 2) - Math.floor(shape[0].length / 2), y: 0 };
}

// Fuera de PIECES para que randomPiece no la sortee
function tintPiece() {
  return { type: TINT, shape: [[TINT]], x: Math.floor(COLS / 2), y: 0 };
}

function collide(shape, ox, oy) {
  for (let r = 0; r < shape.length; r++) {
    for (let c = 0; c < shape[r].length; c++) {
      if (!shape[r][c]) continue;
      const nx = ox + c;
      const ny = oy + r;
      if (nx < 0 || nx >= COLS || ny >= ROWS) return true;
      if (ny >= 0 && board[ny][nx]) return true;
    }
  }
  return false;
}

function rotateCW(shape) {
  const rows = shape.length, cols = shape[0].length;
  const result = Array.from({ length: cols }, () => new Array(rows).fill(0));
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++)
      result[c][rows - 1 - r] = shape[r][c];
  return result;
}

function tryRotate() {
  const rotated = rotateCW(current.shape);
  const kicks = [0, -1, 1, -2, 2];
  for (const kick of kicks) {
    if (!collide(rotated, current.x + kick, current.y)) {
      current.shape = rotated;
      current.x += kick;
      return;
    }
  }
}

function merge() {
  for (let r = 0; r < current.shape.length; r++)
    for (let c = 0; c < current.shape[r].length; c++)
      if (current.shape[r][c])
        board[current.y + r][current.x + c] = current.shape[r][c];
}

// Convierte en comodín todo el color que más toca la pieza Tinte
function applyTint() {
  const { x, y } = current;
  const counts = new Map();
  // abajo, izquierda, derecha, arriba: en empate gana el primero
  for (const [nx, ny] of [[x, y + 1], [x - 1, y], [x + 1, y], [x, y - 1]]) {
    const v = board[ny]?.[nx];
    if (v && v !== WILD) counts.set(v, (counts.get(v) || 0) + 1);
  }
  let target = 0, best = 0;
  for (const [color, n] of counts)
    if (n > best) { target = color; best = n; }
  if (!target) return;
  board = board.map(row => row.map(v => (v === target ? WILD : v)));
}

// Fila llena, o con un solo hueco si tiene algún comodín
function isComplete(row) {
  const holes = row.filter(v => v === 0).length;
  return holes === 0 || (holes === 1 && row.includes(WILD));
}

function clearLines() {
  let cleared = 0;
  for (let r = ROWS - 1; r >= 0; r--) {
    if (isComplete(board[r])) {
      board.splice(r, 1);
      board.unshift(new Array(COLS).fill(0));
      cleared++;
      r++;
    }
  }
  if (cleared) {
    pendingTints += Math.floor((lines + cleared) / TINT_EVERY) - Math.floor(lines / TINT_EVERY);
    lines += cleared;
    // el Tinte puede borrar más de 4 filas a la vez
    score += (LINE_SCORES[cleared] ?? 200 * cleared) * level;
    level = gameStartLevel + Math.floor(lines / 10);
    dropInterval = dropIntervalFor(level);
    updateHUD();
  }
}

function ghostY() {
  let gy = current.y;
  while (!collide(current.shape, current.x, gy + 1)) gy++;
  return gy;
}

function hardDrop() {
  const gy = ghostY();
  score += (gy - current.y) * 2;
  current.y = gy;
  lockPiece();
}

function softDrop() {
  if (!collide(current.shape, current.x, current.y + 1)) {
    current.y++;
    score += 1;
    updateHUD();
  } else {
    lockPiece();
  }
}

function lockPiece() {
  if (current.type === TINT) applyTint(); // se consume, no ocupa celda
  else merge();
  clearLines();
  spawn();
}

function spawn() {
  current = next;
  if (pendingTints > 0) {
    pendingTints--;
    next = tintPiece();
  } else {
    next = randomPiece();
  }
  if (collide(current.shape, current.x, current.y)) {
    endGame();
  }
  drawNext();
}

function updateHUD() {
  scoreEl.textContent = score.toLocaleString();
  linesEl.textContent = lines;
  levelEl.textContent = level;
}

function drawBlock(context, x, y, colorIndex, size, alpha) {
  if (!colorIndex) return;
  const color = COLORS[colorIndex];
  context.globalAlpha = alpha ?? 1;
  context.fillStyle = color;
  if (colorIndex === WILD) {
    const gradient = context.createLinearGradient(x * size, y * size, (x + 1) * size, (y + 1) * size);
    ['#e57373', '#ffd54f', '#81c784', '#4dd0e1', '#ba68c8']
      .forEach((stop, i) => gradient.addColorStop(i / 4, stop));
    context.fillStyle = gradient;
  }
  context.fillRect(x * size + 1, y * size + 1, size - 2, size - 2);
  if (colorIndex === WILD || colorIndex === TINT) {
    // símbolo para distinguirlos sin depender solo del color
    context.fillStyle = '#fff';
    const cx = (x + 0.5) * size;
    const cy = (y + 0.5) * size;
    if (colorIndex === WILD) {
      context.font = `${Math.floor(size * 0.6)}px sans-serif`;
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText('★', cx, cy + 1);
    } else {
      // gota
      context.beginPath();
      context.moveTo(cx, cy - size * 0.3);
      context.lineTo(cx + size * 0.17, cy);
      context.arc(cx, cy + size * 0.08, size * 0.19, -0.45, Math.PI + 0.45);
      context.closePath();
      context.fill();
    }
  }
  // highlight
  context.fillStyle = 'rgba(255,255,255,0.12)';
  context.fillRect(x * size + 1, y * size + 1, size - 2, 4);
  context.globalAlpha = 1;
}

function drawGrid() {
  ctx.strokeStyle = getComputedStyle(document.body).getPropertyValue('--grid');
  ctx.lineWidth = 0.5;
  for (let c = 1; c < COLS; c++) {
    ctx.beginPath();
    ctx.moveTo(c * BLOCK, 0);
    ctx.lineTo(c * BLOCK, ROWS * BLOCK);
    ctx.stroke();
  }
  for (let r = 1; r < ROWS; r++) {
    ctx.beginPath();
    ctx.moveTo(0, r * BLOCK);
    ctx.lineTo(COLS * BLOCK, r * BLOCK);
    ctx.stroke();
  }
}

function draw() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  drawGrid();

  // board
  for (let r = 0; r < ROWS; r++)
    for (let c = 0; c < COLS; c++)
      drawBlock(ctx, c, r, board[r][c], BLOCK);

  // en game over solo el tablero: la pieza nueva no cupo
  if (gameOver) return;

  // ghost
  const gy = ghostY();
  for (let r = 0; r < current.shape.length; r++)
    for (let c = 0; c < current.shape[r].length; c++)
      if (current.shape[r][c])
        drawBlock(ctx, current.x + c, gy + r, current.shape[r][c], BLOCK, 0.2);

  // current piece
  for (let r = 0; r < current.shape.length; r++)
    for (let c = 0; c < current.shape[r].length; c++)
      drawBlock(ctx, current.x + c, current.y + r, current.shape[r][c], BLOCK);
}

function drawNext() {
  const NB = 30;
  nextCtx.clearRect(0, 0, nextCanvas.width, nextCanvas.height);
  const shape = next.shape;
  const offX = Math.floor((4 - shape[0].length) / 2);
  const offY = Math.floor((4 - shape.length) / 2);
  for (let r = 0; r < shape.length; r++)
    for (let c = 0; c < shape[r].length; c++)
      drawBlock(nextCtx, offX + c, offY + r, shape[r][c], NB);
}

function endGame() {
  gameOver = true;
  cancelAnimationFrame(animId);
  draw(); // tablero final, incluida la última pieza fijada
  overlayTitle.textContent = 'GAME OVER';
  overlayScore.textContent = `Puntuación: ${score.toLocaleString()}`;
  overlay.classList.remove('hidden');
}

// ---- Menú de pausa ----
const pauseMenu = document.getElementById('pause-menu');
const pauseMain = document.getElementById('pause-main');
const pauseControls = document.getElementById('pause-controls');
const resumeBtn = document.getElementById('resume-btn');
const showControlsBtn = document.getElementById('show-controls-btn');
const backBtn = document.getElementById('back-btn');
const startLevelSelect = document.getElementById('start-level');
let startLevel = 1;         // elegido en el menú, vale para la próxima partida
let gameStartLevel = 1;     // nivel inicial de la partida en curso
const pausedKeys = new Set(); // pulsadas en pausa: se ignoran hasta su keyup

function dropIntervalFor(lvl) {
  return Math.max(100, 1000 - (lvl - 1) * 90);
}

function showControlsView(show) {
  pauseMain.classList.toggle('hidden', show);
  pauseControls.classList.toggle('hidden', !show);
  (show ? backBtn : resumeBtn).focus();
}

function closePauseMenu() {
  // sin blur, las flechas podrían seguir cambiando el selector oculto
  if (pauseMenu.contains(document.activeElement)) document.activeElement.blur();
  pauseMenu.classList.add('hidden');
}

resumeBtn.addEventListener('click', togglePause);
showControlsBtn.addEventListener('click', () => showControlsView(true));
backBtn.addEventListener('click', () => showControlsView(false));
document.getElementById('pause-restart-btn').addEventListener('click', () => {
  closePauseMenu();
  init();
});
startLevelSelect.addEventListener('change', () => {
  startLevel = Number(startLevelSelect.value);
});

function togglePause() {
  if (gameOver) return;
  paused = !paused;
  if (!paused) {
    closePauseMenu();
    lastTime = performance.now();
    loop(lastTime);
  } else {
    cancelAnimationFrame(animId);
    pauseMenu.classList.remove('hidden');
    showControlsView(false);
  }
}

function loop(ts) {
  const dt = ts - lastTime;
  lastTime = ts;
  dropAccum += dt;
  if (dropAccum >= dropInterval) {
    dropAccum = 0;
    if (!collide(current.shape, current.x, current.y + 1)) {
      current.y++;
    } else {
      lockPiece();
      if (gameOver) return; // endGame no puede cancelar el frame en curso
    }
  }
  draw();
  animId = requestAnimationFrame(loop);
}

function init() {
  board = createBoard();
  score = 0;
  lines = 0;
  level = gameStartLevel = startLevel;
  paused = false;
  gameOver = false;
  dropInterval = dropIntervalFor(level);
  dropAccum = 0;
  pendingTints = 0;
  lastTime = performance.now();
  next = randomPiece();
  spawn();
  updateHUD();
  overlay.classList.add('hidden');
  cancelAnimationFrame(animId);
  animId = requestAnimationFrame(loop);
}

document.addEventListener('keydown', e => {
  if (e.code === 'KeyP' || e.code === 'Escape') {
    if (e.repeat) return;
    if (e.code === 'Escape' && paused && !pauseControls.classList.contains('hidden')) {
      showControlsView(false);
    } else {
      togglePause();
    }
    return;
  }
  if (gameOver) return;
  if (paused) {
    pausedKeys.add(e.code);
    // Enter mantenido no debe pulsar botones del menú en cadena
    if (e.repeat && e.code === 'Enter') e.preventDefault();
    return;
  }
  // una pulsación nueva implica que la tecla ya se soltó
  if (!e.repeat) pausedKeys.delete(e.code);
  if (pausedKeys.has(e.code)) { e.preventDefault(); return; }
  switch (e.code) {
    case 'ArrowLeft':
      if (!collide(current.shape, current.x - 1, current.y)) current.x--;
      break;
    case 'ArrowRight':
      if (!collide(current.shape, current.x + 1, current.y)) current.x++;
      break;
    case 'ArrowDown':
      softDrop();
      break;
    case 'ArrowUp':
    case 'KeyX':
      tryRotate();
      break;
    case 'Space':
      e.preventDefault();
      hardDrop();
      break;
  }
  updateHUD();
});

document.addEventListener('keyup', e => pausedKeys.delete(e.code));

restartBtn.addEventListener('click', init);

// ---- Tema claro/oscuro (oscuro por defecto) ----
const themeToggle = document.getElementById('theme-toggle');
const themeLabel = document.getElementById('theme-label');

function setTheme(light) {
  document.body.classList.toggle('light', light);
  themeToggle.setAttribute('aria-checked', String(light));
  themeLabel.textContent = light ? 'Claro' : 'Oscuro';
  if (board) draw();
}

themeToggle.addEventListener('click', () => {
  setTheme(!document.body.classList.contains('light'));
  themeToggle.blur(); // evita que Space/Enter vuelvan a activar el botón
});

init();
