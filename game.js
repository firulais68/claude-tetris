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
    level = Math.floor(lines / 10) + 1;
    dropInterval = Math.max(100, 1000 - (level - 1) * 90);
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
  const linesBefore = lines;
  clearLines();
  // combo: fijaciones seguidas que eliminan líneas
  combo = lines > linesBefore ? combo + 1 : 0;
  runBestCombo = Math.max(runBestCombo, combo);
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
  showGameOverRecords(); // después de mostrar el overlay: enfoca el campo nombre
}

function togglePause() {
  if (gameOver) return;
  paused = !paused;
  if (!paused) {
    lastTime = performance.now();
    loop(lastTime);
  } else {
    cancelAnimationFrame(animId);
    overlayTitle.textContent = 'PAUSA';
    overlayScore.textContent = '';
    overlay.classList.remove('hidden');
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
  level = 1;
  paused = false;
  gameOver = false;
  dropInterval = 1000;
  dropAccum = 0;
  pendingTints = 0;
  lastTime = performance.now();
  closeRecords(); // guarda el récord pendiente antes de empezar otra partida
  next = randomPiece();
  spawn();
  updateHUD();
  overlay.classList.add('hidden');
  cancelAnimationFrame(animId);
  animId = requestAnimationFrame(loop);
}

document.addEventListener('keydown', e => {
  if (e.code === 'KeyP') { togglePause(); return; }
  if (paused || gameOver) return;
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

restartBtn.addEventListener('click', init);

// ---- Récords locales y pantalla de inicio ----
const RECORDS_KEY = 'tetris.records';
const MAX_RECORDS = 5;
const DEFAULT_NAME = 'Jugador';

const startScreen = document.getElementById('start-screen');
const startRecords = document.getElementById('start-records');
const recordsBlock = document.getElementById('records-block');
const overRecords = document.getElementById('over-records');
const recordNotice = document.getElementById('record-notice');
const nameForm = document.getElementById('name-form');
const nameInput = document.getElementById('name-input');
const playBtn = document.getElementById('play-btn');

let combo = 0, runBestCombo = 0;
let pendingScore = null; // puntuación en el top aún sin guardar
let records = { top: [], bestCombo: 0, maxLines: 0 };
let storageFailed = false; // si no se puede escribir, manda la copia en memoria

// Descarta lo que no tenga el formato esperado
function sanitizeRecords(data) {
  const count = v => (Number.isInteger(v) && v > 0 ? v : 0);
  const top = (Array.isArray(data?.top) ? data.top : [])
    .filter(e => typeof e?.name === 'string' && Number.isFinite(e.score) && e.score > 0)
    .map(e => ({ name: e.name.slice(0, nameInput.maxLength), score: e.score }))
    .sort((a, b) => b.score - a.score) // estable: en empate se respeta el orden
    .slice(0, MAX_RECORDS);
  return { top, bestCombo: count(data?.bestCombo), maxLines: count(data?.maxLines) };
}

function loadRecords() {
  if (storageFailed) return;
  let raw;
  try {
    raw = localStorage.getItem(RECORDS_KEY);
  } catch {
    return; // sin acceso a localStorage: se conserva lo que hay en memoria
  }
  try {
    records = sanitizeRecords(JSON.parse(raw));
  } catch {
    records = sanitizeRecords(null);
  }
}

function storeRecords() {
  try {
    localStorage.setItem(RECORDS_KEY, JSON.stringify(records));
  } catch {
    // almacenamiento lleno o bloqueado: los récords duran lo que la página
    storageFailed = true;
  }
}

// Posición que ocuparía la puntuación: en empate, el más antiguo queda arriba
function rankOf(value) {
  const i = records.top.findIndex(e => e.score < value);
  return i === -1 ? records.top.length : i;
}

function renderRecords(container, entries, highlight) {
  const nodes = [];
  if (entries.length) {
    const table = document.createElement('table');
    entries.forEach((entry, i) => {
      const row = table.insertRow();
      if (i === highlight) row.className = 'current';
      for (const text of [`${i + 1}.`, entry.name, entry.score.toLocaleString()])
        row.insertCell().textContent = text;
    });
    nodes.push(table);
  } else {
    const empty = document.createElement('p');
    empty.textContent = 'Sin récords todavía';
    nodes.push(empty);
  }
  const stats = document.createElement('p');
  stats.className = 'records-stats';
  stats.textContent = `Mejor combo: ${records.bestCombo} · Máx. líneas: ${records.maxLines}`;
  nodes.push(stats);
  container.replaceChildren(...nodes);
}

// Tabla del game over con la fila pendiente ya colocada en su sitio
function renderPending() {
  const rank = rankOf(pendingScore);
  const entries = [...records.top];
  entries.splice(rank, 0, { name: nameInput.value.trim() || DEFAULT_NAME, score: pendingScore });
  renderRecords(overRecords, entries.slice(0, MAX_RECORDS), rank);
}

function showGameOverRecords() {
  loadRecords();
  records.bestCombo = Math.max(records.bestCombo, runBestCombo);
  records.maxLines = Math.max(records.maxLines, lines);
  storeRecords();

  const qualifies = score > 0 && rankOf(score) < MAX_RECORDS;
  pendingScore = qualifies ? score : null;
  nameInput.value = '';
  recordNotice.classList.toggle('hidden', !qualifies);
  nameForm.classList.toggle('hidden', !qualifies);
  recordsBlock.classList.remove('hidden');
  if (qualifies) {
    renderPending();
    nameInput.focus();
  } else {
    renderRecords(overRecords, records.top, -1);
  }
}

function saveRecord() {
  if (pendingScore === null) return;
  loadRecords();
  const rank = rankOf(pendingScore);
  records.top.splice(rank, 0, { name: nameInput.value.trim() || DEFAULT_NAME, score: pendingScore });
  records.top.length = Math.min(records.top.length, MAX_RECORDS);
  pendingScore = null;
  storeRecords();
  nameForm.classList.add('hidden');
  renderRecords(overRecords, records.top, rank);
}

function closeRecords() {
  saveRecord();
  combo = 0;
  runBestCombo = 0;
  startScreen.classList.add('hidden');
  recordsBlock.classList.add('hidden');
}

function resetRecords() {
  if (!confirm('¿Borrar todos los récords?')) return;
  records = sanitizeRecords(null);
  storeRecords();
  pendingScore = null;
  recordNotice.classList.add('hidden');
  nameForm.classList.add('hidden');
  renderRecords(startRecords, records.top, -1);
  renderRecords(overRecords, records.top, -1);
}

// Estado sin partida: tablero vacío y gameOver, que ya bloquea teclas y pausa
function showStartScreen() {
  board = createBoard();
  paused = false;
  gameOver = true;
  draw();
  loadRecords();
  renderRecords(startRecords, records.top, -1);
  startScreen.classList.remove('hidden');
  playBtn.focus(); // Enter o Espacio empiezan a jugar
}

nameForm.addEventListener('submit', e => {
  e.preventDefault();
  saveRecord();
});
// Las teclas escritas en el nombre no llegan a los controles del juego
nameInput.addEventListener('keydown', e => {
  e.stopPropagation();
  // una tecla de juego aún pulsada al perder no debe rellenar el campo vacío
  if (!nameInput.value && (e.repeat || e.code === 'Space')) e.preventDefault();
});
nameInput.addEventListener('input', () => {
  if (pendingScore !== null) renderPending();
});
playBtn.addEventListener('click', init);
// recargar o cerrar sin pulsar Guardar no pierde la puntuación
window.addEventListener('pagehide', saveRecord);
document.getElementById('start-reset').addEventListener('click', resetRecords);
document.getElementById('over-reset').addEventListener('click', resetRecords);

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

showStartScreen();
