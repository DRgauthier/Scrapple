const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const BOARD_SIZE = 15;
const RACK_SIZE = 7;
const MIN_BAG_FOR_SWAP = 7;
const CENTER_COORD = 7;
const BINGO_BONUS = 50;
const VOWEL_LETTERS = new Set(['A', 'E', 'I', 'O', 'U', '_', ' ']);
const DICTIONARY_PATH = path.join(__dirname, 'dictionary.txt');
const CUSTOM_WORDS_PATH = path.join(__dirname, 'custom-words.txt');

function loadWordFile(filePath, targetSet) {
  if (!fs.existsSync(filePath)) {
    return { found: false, loaded: 0 };
  }

  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split(/\r?\n/);
  let loaded = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const normalized = trimmed.toUpperCase();
    if (/^[A-Z]+$/.test(normalized)) {
      targetSet.add(normalized);
      loaded += 1;
    }
  }

  return { found: true, loaded };
}

/**
 * Loads the primary ENABLE1/NWL dictionary and optional custom-words whitelist
 * into a single unified uppercase Set for O(1) lookup.
 */
function loadDictionary(dictPath = DICTIONARY_PATH, customPath = CUSTOM_WORDS_PATH) {
  const words = new Set();
  const baseResult = loadWordFile(dictPath, words);
  const customResult = loadWordFile(customPath, words);

  if (!baseResult.found) {
    console.warn(`Warning: primary dictionary file not found at ${dictPath}`);
  }

  return {
    words,
    baseCount: baseResult.loaded,
    customCount: customResult.loaded,
    totalCount: words.size,
  };
}

const dictionaryInfo = loadDictionary();
const dictionary = dictionaryInfo.words;

function isValidWord(word, wordSet = dictionary) {
  if (typeof word !== 'string' || word.length < 2) return false;
  return wordSet.has(word.trim().toUpperCase());
}

// Authentic 100-tile English Scrabble distribution (98 A-Z + 2 blanks)
const TILE_DISTRIBUTION = [
  { letter: 'A', count: 9, points: 1 },
  { letter: 'B', count: 2, points: 3 },
  { letter: 'C', count: 2, points: 3 },
  { letter: 'D', count: 4, points: 2 },
  { letter: 'E', count: 12, points: 1 },
  { letter: 'F', count: 2, points: 4 },
  { letter: 'G', count: 3, points: 2 },
  { letter: 'H', count: 2, points: 4 },
  { letter: 'I', count: 9, points: 1 },
  { letter: 'J', count: 1, points: 8 },
  { letter: 'K', count: 1, points: 5 },
  { letter: 'L', count: 4, points: 1 },
  { letter: 'M', count: 2, points: 3 },
  { letter: 'N', count: 6, points: 1 },
  { letter: 'O', count: 8, points: 1 },
  { letter: 'P', count: 2, points: 3 },
  { letter: 'Q', count: 1, points: 10 },
  { letter: 'R', count: 6, points: 1 },
  { letter: 'S', count: 4, points: 1 },
  { letter: 'T', count: 6, points: 1 },
  { letter: 'U', count: 4, points: 1 },
  { letter: 'V', count: 2, points: 4 },
  { letter: 'W', count: 2, points: 4 },
  { letter: 'X', count: 1, points: 8 },
  { letter: 'Y', count: 2, points: 4 },
  { letter: 'Z', count: 1, points: 10 },
  { letter: ' ', count: 2, points: 0 },
];

// Authentic 15x15 Scrabble bonus square coordinates (0-indexed [row, col])
const BONUS_COORDS = {
  tws: [
    [0, 0], [0, 7], [0, 14],
    [7, 0], [7, 14],
    [14, 0], [14, 7], [14, 14],
  ],
  dws: [
    [1, 1], [2, 2], [3, 3], [4, 4],
    [1, 13], [2, 12], [3, 11], [4, 10],
    [13, 1], [12, 2], [11, 3], [10, 4],
    [13, 13], [12, 12], [11, 11], [10, 10],
  ],
  tls: [
    [1, 5], [1, 9],
    [5, 1], [5, 5], [5, 9], [5, 13],
    [9, 1], [9, 5], [9, 9], [9, 13],
    [13, 5], [13, 9],
  ],
  dls: [
    [0, 3], [0, 11],
    [2, 6], [2, 8],
    [3, 0], [3, 7], [3, 14],
    [6, 2], [6, 6], [6, 8], [6, 12],
    [7, 3], [7, 11],
    [8, 2], [8, 6], [8, 8], [8, 12],
    [11, 0], [11, 7], [11, 14],
    [12, 6], [12, 8],
    [14, 3], [14, 11],
  ],
  star: [[7, 7]],
};

const bonusGrid = Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null));
for (const [type, coords] of Object.entries(BONUS_COORDS)) {
  for (const [r, c] of coords) {
    bonusGrid[r][c] = type;
  }
}

const app = express();
app.use(
  express.static(path.join(__dirname, 'public'), {
    setHeaders(res, filePath) {
      if (filePath.endsWith(`${path.sep}sw.js`)) {
        res.setHeader('Cache-Control', 'no-cache');
      } else if (filePath.endsWith(`${path.sep}manifest.json`)) {
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      }
    },
  })
);

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

/**
 * In-memory dictionary of active game rooms keyed by room ID.
 * Each room stores its two seats (with private racks), 15x15 board state,
 * shuffled 100-tile bag, and turn metadata.
 */
const rooms = {};

function createEmptyBoard() {
  return Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null));
}

function isVowelTile(tile) {
  if (!tile) return false;
  if (tile.isBlank) return true;
  const letter = typeof tile.letter === 'string' ? tile.letter.toUpperCase() : '';
  return VOWEL_LETTERS.has(letter);
}

function countVowels(tiles) {
  if (!Array.isArray(tiles)) return 0;
  let count = 0;
  for (const tile of tiles) {
    if (isVowelTile(tile)) count += 1;
  }
  return count;
}

function shuffleInPlace(items) {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

function createTileBag() {
  const bag = [];
  let seq = 1;
  for (const { letter, count, points } of TILE_DISTRIBUTION) {
    for (let i = 0; i < count; i += 1) {
      bag.push({
        id: `tile-${seq}`,
        letter,
        points,
        isBlank: letter === ' ',
      });
      seq += 1;
    }
  }

  return shuffleInPlace(bag);
}

function pullMatchingTile(bag, predicate) {
  if (bag.length === 0) return null;

  if (typeof predicate === 'function') {
    const matchingIndices = [];
    for (let i = 0; i < bag.length; i += 1) {
      if (predicate(bag[i])) {
        matchingIndices.push(i);
      }
    }
    if (matchingIndices.length > 0) {
      const chosenIdx = matchingIndices[crypto.randomInt(matchingIndices.length)];
      return bag.splice(chosenIdx, 1)[0];
    }
  }

  const randomIdx = crypto.randomInt(bag.length);
  return bag.splice(randomIdx, 1)[0];
}

/**
 * Smart Rack Smoothing draw:
 * Draws up to `count` tiles from `bag` relative to `currentRack` so racks stay playable.
 * Vowels include A, E, I, O, U, and blanks ('_' / ' ').
 * - vowels < 2: attempt to pull a vowel (fallback to any tile)
 * - vowels >= 4: attempt to pull a consonant (fallback to any tile)
 * - 2 or 3 vowels: pull a completely random tile
 */
function drawTiles(bag, count, currentRack = []) {
  const drawn = [];
  const workingRack = Array.isArray(currentRack) ? [...currentRack] : [];

  for (let i = 0; i < count && bag.length > 0; i += 1) {
    const vowelCount = countVowels(workingRack);
    let tile;

    if (vowelCount < 2) {
      tile = pullMatchingTile(bag, isVowelTile);
    } else if (vowelCount >= 4) {
      tile = pullMatchingTile(bag, (candidate) => !isVowelTile(candidate));
    } else {
      tile = pullMatchingTile(bag, null);
    }

    if (!tile) break;
    workingRack.push(tile);
    drawn.push(tile);
  }

  return drawn;
}

/**
 * Validates and executes a Scrabble tile swap/exchange:
 * - Requires at least MIN_BAG_FOR_SWAP (7) tiles in the bag
 * - Requires 1..7 unique tileIds present in `rack`
 * - Draws smoothed replacement tiles FIRST, then shuffles returned tiles back into `bag`
 */
function validateAndExecuteSwap(bag, rack, rawTileIds) {
  if (!Array.isArray(bag) || bag.length < MIN_BAG_FOR_SWAP) {
    return {
      ok: false,
      error: `Cannot swap tiles when fewer than ${MIN_BAG_FOR_SWAP} tiles remain in the bag.`,
    };
  }

  if (!Array.isArray(rawTileIds) || rawTileIds.length === 0) {
    return {
      ok: false,
      error: 'Select between 1 and 7 tiles from your rack to swap.',
    };
  }

  if (rawTileIds.length > RACK_SIZE) {
    return {
      ok: false,
      error: `You can swap at most ${RACK_SIZE} tiles at once.`,
    };
  }

  const rackById = new Map(rack.map((tile) => [tile.id, tile]));
  const selectedIds = new Set();

  for (const tileId of rawTileIds) {
    if (typeof tileId !== 'string' || !rackById.has(tileId)) {
      return {
        ok: false,
        error: 'One or more selected tiles are not in your rack.',
      };
    }
    if (selectedIds.has(tileId)) {
      return {
        ok: false,
        error: 'Duplicate tile detected in swap selection.',
      };
    }
    selectedIds.add(tileId);
  }

  if (selectedIds.size > bag.length) {
    return {
      ok: false,
      error: 'Not enough tiles remaining in the bag to complete this swap.',
    };
  }

  const keptTiles = [];
  const returnedTiles = [];
  for (const tile of rack) {
    if (selectedIds.has(tile.id)) {
      returnedTiles.push(tile);
    } else {
      keptTiles.push(tile);
    }
  }

  // Draw replacements first (with smart smoothing against kept tiles) so returned tiles cannot be redrawn
  const drawnTiles = drawTiles(bag, returnedTiles.length, keptTiles);

  // Shuffle returned tiles back into the bag
  bag.push(...returnedTiles);
  shuffleInPlace(bag);

  return {
    ok: true,
    newRack: [...keptTiles, ...drawnTiles],
    keptTiles,
    drawnTiles,
    returnedTiles,
    swappedCount: returnedTiles.length,
  };
}

function generateRoomId() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let id = '';
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i += 1) {
    id += alphabet[bytes[i] % alphabet.length];
  }
  return rooms[id] ? generateRoomId() : id;
}

function createRoom(roomId) {
  const normalizedId =
    (roomId || generateRoomId())
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '')
      .slice(0, 12) || generateRoomId();

  if (!rooms[normalizedId]) {
    rooms[normalizedId] = {
      id: normalizedId,
      createdAt: Date.now(),
      started: false,
      status: 'waiting',
      turnIndex: 0,
      board: createEmptyBoard(),
      bag: createTileBag(),
      seats: [null, null],
      lastMove: null,
      consecutivePasses: 0,
      moveCount: 0,
    };
  }
  return rooms[normalizedId];
}

function hasAnyBoardTile(board) {
  for (let r = 0; r < BOARD_SIZE; r += 1) {
    for (let c = 0; c < BOARD_SIZE; c += 1) {
      if (board[r][c] !== null) return true;
    }
  }
  return false;
}

function scoreWord(cells, placedKeySet) {
  let letterSum = 0;
  let wordMultiplier = 1;
  let wordText = '';

  for (const { row, col, tile } of cells) {
    const key = `${row},${col}`;
    const isNew = placedKeySet.has(key);
    let tileScore = tile.isBlank ? 0 : tile.points || 0;

    if (isNew) {
      const bonus = bonusGrid[row][col];
      if (bonus === 'dls') {
        tileScore *= 2;
      } else if (bonus === 'tls') {
        tileScore *= 3;
      } else if (bonus === 'dws' || bonus === 'star') {
        wordMultiplier *= 2;
      } else if (bonus === 'tws') {
        wordMultiplier *= 3;
      }
    }

    letterSum += tileScore;
    wordText += (tile.letter || '').toUpperCase();
  }

  return {
    word: wordText,
    score: letterSum * wordMultiplier,
  };
}

function traceWord(startRow, startCol, dr, dc, getTileAt) {
  let r = startRow;
  let c = startCol;

  while (
    r - dr >= 0 &&
    r - dr < BOARD_SIZE &&
    c - dc >= 0 &&
    c - dc < BOARD_SIZE &&
    getTileAt(r - dr, c - dc) !== null
  ) {
    r -= dr;
    c -= dc;
  }

  const cells = [];
  while (r >= 0 && r < BOARD_SIZE && c >= 0 && c < BOARD_SIZE) {
    const tile = getTileAt(r, c);
    if (!tile) break;
    cells.push({ row: r, col: c, tile });
    r += dr;
    c += dc;
  }

  return cells;
}

function formatPlaySummary(playerName, words, scoreDelta, isBingo = false) {
  const wordList = Array.isArray(words) && words.length > 0 ? words.join(', ') : '';
  const ptsLabel = scoreDelta === 1 ? 'pt' : 'pts';
  const bingoNote = isBingo ? ' (BINGO +50!)' : '';
  if (!wordList) {
    return `${playerName} scored ${scoreDelta} ${ptsLabel}!${bingoNote}`;
  }
  return `${playerName} played ${wordList} for ${scoreDelta} ${ptsLabel}!${bingoNote}`;
}

/**
 * Validates tile placement geometry, rack ownership, connectivity, every formed
 * primary & cross word against the unified dictionary Set, and computes
 * authentic Scrabble word scores (including stacked multipliers and +50 Bingo).
 */
function validateAndScoreMove(board, rack, rawPlacements, wordSet = dictionary) {
  if (!Array.isArray(rawPlacements) || rawPlacements.length === 0) {
    return { ok: false, error: 'Place at least one tile on the board before playing.' };
  }

  if (rawPlacements.length > RACK_SIZE) {
    return { ok: false, error: 'Too many tiles placed in a single turn.' };
  }

  const rackById = new Map(rack.map((tile) => [tile.id, tile]));
  const usedTileIds = new Set();
  const placedByCoord = new Map();
  const placements = [];

  for (const item of rawPlacements) {
    if (!item || typeof item.tileId !== 'string') {
      return { ok: false, error: 'Invalid tile placement payload.' };
    }
    const { tileId, row, col } = item;

    if (
      !Number.isInteger(row) ||
      !Number.isInteger(col) ||
      row < 0 ||
      row >= BOARD_SIZE ||
      col < 0 ||
      col >= BOARD_SIZE
    ) {
      return { ok: false, error: 'Tile coordinates are out of bounds.' };
    }

    const tile = rackById.get(tileId);
    if (!tile) {
      return { ok: false, error: 'One or more placed tiles are not in your rack.' };
    }
    if (usedTileIds.has(tileId)) {
      return { ok: false, error: 'Duplicate tile detected in move.' };
    }

    const coordKey = `${row},${col}`;
    if (placedByCoord.has(coordKey)) {
      return { ok: false, error: 'Two tiles cannot occupy the same square.' };
    }
    if (board[row][col] !== null) {
      return { ok: false, error: 'Cannot place a tile on an already occupied square.' };
    }

    let resolvedTile = tile;
    if (tile.isBlank) {
      const candidate =
        typeof item.designatedLetter === 'string'
          ? item.designatedLetter.trim().toUpperCase()
          : '';
      if (!/^[A-Z]$/.test(candidate)) {
        return {
          ok: false,
          error: 'Choose a letter (A–Z) for your blank tile before playing.',
        };
      }
      resolvedTile = {
        ...tile,
        letter: candidate,
        points: 0,
        isBlank: true,
      };
    }

    usedTileIds.add(tileId);
    placedByCoord.set(coordKey, resolvedTile);
    placements.push({ tile: resolvedTile, row, col });
  }

  const allSameRow = placements.every((p) => p.row === placements[0].row);
  const allSameCol = placements.every((p) => p.col === placements[0].col);

  if (!allSameRow && !allSameCol) {
    return {
      ok: false,
      error: 'Tiles must be placed in a single straight horizontal or vertical line.',
    };
  }

  const getTileAt = (r, c) => {
    const existing = board[r][c];
    if (existing) return existing;
    return placedByCoord.get(`${r},${c}`) || null;
  };

  // Verify contiguity (no gaps between first and last placed tile)
  if (placements.length > 1) {
    if (allSameRow) {
      const r = placements[0].row;
      const minC = Math.min(...placements.map((p) => p.col));
      const maxC = Math.max(...placements.map((p) => p.col));
      for (let c = minC; c <= maxC; c += 1) {
        if (!getTileAt(r, c)) {
          return {
            ok: false,
            error: 'Placed tiles must form a continuous line with no gaps.',
          };
        }
      }
    } else {
      const c = placements[0].col;
      const minR = Math.min(...placements.map((p) => p.row));
      const maxR = Math.max(...placements.map((p) => p.row));
      for (let r = minR; r <= maxR; r += 1) {
        if (!getTileAt(r, c)) {
          return {
            ok: false,
            error: 'Placed tiles must form a continuous line with no gaps.',
          };
        }
      }
    }
  }

  const boardHasTiles = hasAnyBoardTile(board);

  if (!boardHasTiles) {
    const coversCenter = placements.some(
      (p) => p.row === CENTER_COORD && p.col === CENTER_COORD
    );
    if (!coversCenter) {
      return {
        ok: false,
        error: 'The first word must cover the center star (★).',
      };
    }
    if (placements.length < 2) {
      return {
        ok: false,
        error: 'The first word must be at least 2 tiles long.',
      };
    }
  } else {
    const dirs = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ];
    const connectsToExisting = placements.some(({ row, col }) =>
      dirs.some(([dr, dc]) => {
        const nr = row + dr;
        const nc = col + dc;
        return (
          nr >= 0 &&
          nr < BOARD_SIZE &&
          nc >= 0 &&
          nc < BOARD_SIZE &&
          board[nr][nc] !== null
        );
      })
    );

    if (!connectsToExisting) {
      return {
        ok: false,
        error: 'New tiles must connect to existing tiles on the board.',
      };
    }
  }

  // Sort placements in reading order along the played axis for predictable word ordering
  const orderedPlacements = [...placements].sort((a, b) =>
    allSameRow ? a.col - b.col : a.row - b.row
  );

  // Extract all newly formed words (primary + perpendicular cross-words) and score them
  const placedKeySet = new Set(placedByCoord.keys());
  const scoredWords = [];

  if (orderedPlacements.length === 1) {
    const { row, col } = orderedPlacements[0];
    const horiz = traceWord(row, col, 0, 1, getTileAt);
    const vert = traceWord(row, col, 1, 0, getTileAt);

    if (horiz.length >= 2) {
      scoredWords.push(scoreWord(horiz, placedKeySet));
    }
    if (vert.length >= 2) {
      scoredWords.push(scoreWord(vert, placedKeySet));
    }
  } else {
    const isHorizontal = allSameRow;
    const mainDr = isHorizontal ? 0 : 1;
    const mainDc = isHorizontal ? 1 : 0;
    const crossDr = isHorizontal ? 1 : 0;
    const crossDc = isHorizontal ? 0 : 1;

    const mainWord = traceWord(
      orderedPlacements[0].row,
      orderedPlacements[0].col,
      mainDr,
      mainDc,
      getTileAt
    );
    if (mainWord.length >= 2) {
      scoredWords.push(scoreWord(mainWord, placedKeySet));
    }

    for (const p of orderedPlacements) {
      const crossWord = traceWord(p.row, p.col, crossDr, crossDc, getTileAt);
      if (crossWord.length >= 2) {
        scoredWords.push(scoreWord(crossWord, placedKeySet));
      }
    }
  }

  if (scoredWords.length === 0) {
    return {
      ok: false,
      error: 'Move must form at least one word of 2 or more letters.',
    };
  }

  // Validate EVERY formed word against the unified dictionary Set
  const invalidWords = [];
  const seenInvalid = new Set();
  for (const entry of scoredWords) {
    if (!isValidWord(entry.word, wordSet)) {
      if (!seenInvalid.has(entry.word)) {
        seenInvalid.add(entry.word);
        invalidWords.push(entry.word);
      }
    }
  }

  if (invalidWords.length > 0) {
    const error =
      invalidWords.length === 1
        ? `'${invalidWords[0]}' is not a valid word!`
        : `${invalidWords.map((w) => `'${w}'`).join(', ')} are not valid words!`;
    return {
      ok: false,
      error,
      invalidWords,
    };
  }

  const isBingo = orderedPlacements.length === RACK_SIZE;
  const bingoBonus = isBingo ? BINGO_BONUS : 0;
  const totalScore =
    scoredWords.reduce((sum, entry) => sum + entry.score, 0) + bingoBonus;

  return {
    ok: true,
    placements: orderedPlacements,
    words: scoredWords.map((w) => w.word),
    wordDetails: scoredWords,
    isBingo,
    bingoBonus,
    scoreDelta: totalScore,
  };
}

function getPublicPlayers(room) {
  return [0, 1].map((idx) => {
    const player = room.seats[idx];
    if (!player) {
      return {
        id: null,
        name: `Player ${idx + 1}`,
        seat: idx + 1,
        score: 0,
        tileCount: 0,
        connected: false,
      };
    }
    return {
      id: player.id,
      name: player.name,
      seat: player.seat,
      score: player.score,
      tileCount: player.rack.length,
      connected: player.connected,
    };
  });
}

function sendJson(ws, data) {
  if (ws && ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function broadcastRoomState(room) {
  const connectedCount = room.seats.filter((seat) => seat && seat.connected).length;
  const publicPlayers = getPublicPlayers(room);

  const sharedState = {
    type: 'room_state',
    roomId: room.id,
    status: room.status,
    started: room.started,
    playerCount: connectedCount,
    turnIndex: room.turnIndex,
    bagCount: room.bag.length,
    moveCount: room.moveCount,
    consecutivePasses: room.consecutivePasses,
    players: publicPlayers,
    board: room.board,
    lastMove: room.lastMove,
  };

  for (const seat of room.seats) {
    if (seat && seat.connected && seat.ws && seat.ws.readyState === seat.ws.OPEN) {
      // Each player receives ONLY their own private rack; opponents only see tileCount.
      sendJson(seat.ws, {
        ...sharedState,
        yourSeat: seat.seat,
        yourPlayerId: seat.id,
        yourRack: seat.rack,
      });
    }
  }
}

function removePlayerFromRoom(ws) {
  const { roomId, seatIndex } = ws.meta || {};
  if (!roomId || !rooms[roomId] || typeof seatIndex !== 'number') return;

  const room = rooms[roomId];
  const seat = room.seats[seatIndex];
  if (seat && seat.ws === ws) {
    if (!room.started) {
      room.seats[seatIndex] = null;
    } else {
      seat.connected = false;
      seat.ws = null;
    }
  }

  ws.meta = null;

  const connectedCount = room.seats.filter((s) => s && s.connected).length;
  if (connectedCount === 0) {
    delete rooms[roomId];
    return;
  }

  room.status = connectedCount >= 2 ? 'playing' : 'waiting';
  broadcastRoomState(room);
}

function joinRoom(ws, requestedRoomId) {
  removePlayerFromRoom(ws);

  const room = createRoom(requestedRoomId);

  let seatIndex = room.seats.findIndex((s) => s === null);
  if (seatIndex === -1) {
    // Allow reconnecting into a disconnected seat
    seatIndex = room.seats.findIndex((s) => s && !s.connected);
  }

  if (seatIndex === -1) {
    sendJson(ws, {
      type: 'room_full',
      roomId: room.id,
      message: 'This room is full (2 players maximum).',
    });
    return;
  }

  let player = room.seats[seatIndex];
  if (!player) {
    player = {
      id: crypto.randomUUID(),
      name: `Player ${seatIndex + 1}`,
      seat: seatIndex + 1,
      score: 0,
      rack: [],
      ws,
      connected: true,
    };
    room.seats[seatIndex] = player;
  } else {
    player.ws = ws;
    player.connected = true;
  }

  ws.meta = {
    roomId: room.id,
    playerId: player.id,
    seatIndex,
  };

  // Deal initial 7 tiles to both players once both seats are filled
  if (!room.started && room.seats[0] && room.seats[1]) {
    room.started = true;
    room.turnIndex = 0;
    room.seats[0].rack = drawTiles(room.bag, RACK_SIZE, []);
    room.seats[1].rack = drawTiles(room.bag, RACK_SIZE, []);
  }

  const connectedCount = room.seats.filter((s) => s && s.connected).length;
  room.status = room.started && connectedCount === 2 ? 'playing' : 'waiting';

  sendJson(ws, {
    type: 'welcome',
    playerId: player.id,
    seat: player.seat,
    roomId: room.id,
  });

  broadcastRoomState(room);
}

function handleSubmitMove(ws, message) {
  const { roomId, seatIndex } = ws.meta || {};
  if (!roomId || !rooms[roomId] || typeof seatIndex !== 'number') {
    sendJson(ws, { type: 'move_error', message: 'You are not in an active game room.' });
    return;
  }

  const room = rooms[roomId];
  if (!room.started || room.status !== 'playing') {
    sendJson(ws, { type: 'move_error', message: 'Waiting for both players to be connected.' });
    return;
  }

  if (room.turnIndex !== seatIndex) {
    sendJson(ws, { type: 'move_error', message: 'It is not your turn.' });
    return;
  }

  const player = room.seats[seatIndex];
  const result = validateAndScoreMove(room.board, player.rack, message.placements);

  if (!result.ok) {
    sendJson(ws, {
      type: 'move_error',
      message: result.error,
      invalidWords: result.invalidWords || [],
    });
    return;
  }

  const usedIds = new Set(result.placements.map((p) => p.tile.id));
  for (const { tile, row, col } of result.placements) {
    room.board[row][col] = {
      id: tile.id,
      letter: tile.letter,
      points: tile.isBlank ? 0 : tile.points,
      isBlank: tile.isBlank,
      placedBySeat: player.seat,
    };
  }

  player.rack = player.rack.filter((tile) => !usedIds.has(tile.id));
  const needed = Math.max(0, RACK_SIZE - player.rack.length);
  if (needed > 0 && room.bag.length > 0) {
    player.rack.push(...drawTiles(room.bag, needed, player.rack));
  }

  player.score += result.scoreDelta;
  room.consecutivePasses = 0;
  room.moveCount += 1;
  room.lastMove = {
    type: 'play',
    seat: player.seat,
    playerName: player.name,
    scoreDelta: result.scoreDelta,
    newTotalScore: player.score,
    words: result.words,
    wordDetails: result.wordDetails,
    isBingo: result.isBingo,
    bingoBonus: result.bingoBonus,
    summary: formatPlaySummary(player.name, result.words, result.scoreDelta, result.isBingo),
    coords: result.placements.map(({ row, col }) => ({ row, col })),
  };
  room.turnIndex = 1 - room.turnIndex;

  broadcastRoomState(room);
}

function handlePassTurn(ws) {
  const { roomId, seatIndex } = ws.meta || {};
  if (!roomId || !rooms[roomId] || typeof seatIndex !== 'number') {
    sendJson(ws, { type: 'move_error', message: 'You are not in an active game room.' });
    return;
  }

  const room = rooms[roomId];
  if (!room.started || room.status !== 'playing') {
    sendJson(ws, { type: 'move_error', message: 'Waiting for both players to be connected.' });
    return;
  }

  if (room.turnIndex !== seatIndex) {
    sendJson(ws, { type: 'move_error', message: 'It is not your turn.' });
    return;
  }

  const player = room.seats[seatIndex];
  room.consecutivePasses += 1;
  room.moveCount += 1;
  room.lastMove = {
    type: 'pass',
    seat: player.seat,
    playerName: player.name,
    scoreDelta: 0,
    words: [],
    wordDetails: [],
    isBingo: false,
    bingoBonus: 0,
    summary: `${player.name} passed their turn.`,
    coords: [],
  };
  room.turnIndex = 1 - room.turnIndex;

  broadcastRoomState(room);
}

function handleSwapTiles(ws, message) {
  const { roomId, seatIndex } = ws.meta || {};
  if (!roomId || !rooms[roomId] || typeof seatIndex !== 'number') {
    sendJson(ws, { type: 'move_error', message: 'You are not in an active game room.' });
    return;
  }

  const room = rooms[roomId];
  if (!room.started || room.status !== 'playing') {
    sendJson(ws, { type: 'move_error', message: 'Waiting for both players to be connected.' });
    return;
  }

  if (room.turnIndex !== seatIndex) {
    sendJson(ws, { type: 'move_error', message: 'It is not your turn.' });
    return;
  }

  const player = room.seats[seatIndex];
  const result = validateAndExecuteSwap(room.bag, player.rack, message.tileIds);

  if (!result.ok) {
    sendJson(ws, { type: 'move_error', message: result.error });
    return;
  }

  player.rack = result.newRack;
  room.consecutivePasses = 0;
  room.moveCount += 1;

  const tileWord = result.swappedCount === 1 ? 'tile' : 'tiles';
  room.lastMove = {
    type: 'swap',
    seat: player.seat,
    playerName: player.name,
    scoreDelta: 0,
    swappedCount: result.swappedCount,
    words: [],
    wordDetails: [],
    isBingo: false,
    bingoBonus: 0,
    summary: `${player.name} swapped ${result.swappedCount} ${tileWord}.`,
    coords: [],
  };
  room.turnIndex = 1 - room.turnIndex;

  broadcastRoomState(room);
}

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const requestedRoomId = url.searchParams.get('room');

  joinRoom(ws, requestedRoomId);

  ws.on('message', (rawMessage) => {
    let message;
    try {
      message = JSON.parse(rawMessage.toString());
    } catch {
      return;
    }

    if (message.type === 'join_room' && typeof message.roomId === 'string') {
      joinRoom(ws, message.roomId.trim());
    } else if (message.type === 'submit_move') {
      handleSubmitMove(ws, message);
    } else if (message.type === 'pass_turn') {
      handlePassTurn(ws);
    } else if (message.type === 'swap_tiles') {
      handleSwapTiles(ws, message);
    } else if (message.type === 'ping') {
      sendJson(ws, { type: 'pong', timestamp: Date.now() });
    }
  });

  ws.on('close', () => {
    removePlayerFromRoom(ws);
  });

  ws.on('error', () => {
    removePlayerFromRoom(ws);
  });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(
      `Loaded dictionary: ${dictionaryInfo.baseCount.toLocaleString()} base words + ${dictionaryInfo.customCount.toLocaleString()} custom words (${dictionaryInfo.totalCount.toLocaleString()} unique words)`
    );
    console.log(`Scrapple server listening at http://localhost:${PORT}`);
  });
}

module.exports = {
  TILE_DISTRIBUTION,
  BONUS_COORDS,
  MIN_BAG_FOR_SWAP,
  VOWEL_LETTERS,
  bonusGrid,
  loadDictionary,
  dictionary,
  dictionaryInfo,
  isValidWord,
  isVowelTile,
  countVowels,
  scoreWord,
  traceWord,
  formatPlaySummary,
  createEmptyBoard,
  createTileBag,
  drawTiles,
  validateAndScoreMove,
  validateAndExecuteSwap,
  rooms,
  server,
};
