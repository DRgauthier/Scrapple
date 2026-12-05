const test = require('node:test');
const assert = require('node:assert/strict');
const {
  TILE_DISTRIBUTION,
  dictionary,
  dictionaryInfo,
  isValidWord,
  createEmptyBoard,
  validateAndScoreMove,
  formatPlaySummary,
} = require('../server');

const POINTS_BY_LETTER = Object.fromEntries(
  TILE_DISTRIBUTION.map((entry) => [entry.letter, entry.points])
);

function makeTile(id, letter) {
  const isBlank = letter === ' ' || letter === '_';
  return {
    id,
    letter: isBlank ? ' ' : letter.toUpperCase(),
    points: isBlank ? 0 : POINTS_BY_LETTER[letter.toUpperCase()],
    isBlank,
  };
}

function makeRack(letters) {
  return letters.split('').map((ch, idx) => makeTile(`t-${idx + 1}`, ch));
}

function commitPlacements(board, placements) {
  for (const { tile, row, col } of placements) {
    board[row][col] = {
      id: tile.id,
      letter: tile.letter,
      points: tile.isBlank ? 0 : tile.points,
      isBlank: tile.isBlank,
      placedBySeat: 1,
    };
  }
}

test('Dictionary loads ~172k ENABLE1 words plus custom-words.txt into unified uppercase Set', () => {
  assert.ok(dictionary instanceof Set);
  assert.ok(dictionaryInfo.baseCount > 170000, `Expected >170k base words, got ${dictionaryInfo.baseCount}`);
  assert.ok(dictionaryInfo.customCount >= 5, `Expected >=5 custom words, got ${dictionaryInfo.customCount}`);
  assert.equal(dictionary.size, dictionaryInfo.totalCount);

  // Standard ENABLE1 words (uppercase O(1) lookup)
  assert.equal(isValidWord('TOWER'), true);
  assert.equal(isValidWord('tower'), true);
  assert.equal(isValidWord('XI'), true);
  assert.equal(isValidWord('ZYZZYVAS'), true);

  // Custom whitelisted words from custom-words.txt
  assert.equal(isValidWord('EMOJI'), true);
  assert.equal(isValidWord('YEET'), true);
  assert.equal(isValidWord('SELFIE'), true);

  // Invalid gibberish
  assert.equal(isValidWord('XYZ'), false);
  assert.equal(isValidWord('QZXWV'), false);
});

test('Rejects invalid primary word with informative message naming the offending word', () => {
  const board = createEmptyBoard();
  const rack = makeRack('XYZABCE');
  const res = validateAndScoreMove(board, rack, [
    { tileId: 't-1', row: 7, col: 6 },
    { tileId: 't-2', row: 7, col: 7 },
    { tileId: 't-3', row: 7, col: 8 },
  ]);

  assert.equal(res.ok, false);
  assert.equal(res.error, "'XYZ' is not a valid word!");
  assert.deepEqual(res.invalidWords, ['XYZ']);
});

test('Scores first word across center star (2x word) and DLS accurately', () => {
  // TOWER placed horizontally at row 7, cols 7..11:
  // (7,7)=star(2xW) T(1), (7,8) O(1), (7,9) W(4), (7,10) E(1), (7,11)=DLS(2xL) R(1*2=2)
  // Letter sum = 1 + 1 + 4 + 1 + 2 = 9, Word multiplier = 2 => 18 pts
  const board = createEmptyBoard();
  const rack = makeRack('TOWERAB');
  const res = validateAndScoreMove(board, rack, [
    { tileId: 't-1', row: 7, col: 7 },
    { tileId: 't-2', row: 7, col: 8 },
    { tileId: 't-3', row: 7, col: 9 },
    { tileId: 't-4', row: 7, col: 10 },
    { tileId: 't-5', row: 7, col: 11 },
  ]);

  assert.equal(res.ok, true);
  assert.deepEqual(res.words, ['TOWER']);
  assert.equal(res.scoreDelta, 18);
  assert.equal(res.isBingo, false);
  assert.equal(
    formatPlaySummary('Player 1', res.words, res.scoreDelta, res.isBingo),
    'Player 1 played TOWER for 18 pts!'
  );
});

test('Validates perpendicular cross-words and rejects move when any cross-word is invalid', () => {
  const board = createEmptyBoard();
  // Commit CAT at row 7, cols 6..8
  const rack1 = makeRack('CATXXXX');
  const first = validateAndScoreMove(board, rack1, [
    { tileId: 't-1', row: 7, col: 6 },
    { tileId: 't-2', row: 7, col: 7 },
    { tileId: 't-3', row: 7, col: 8 },
  ]);
  assert.equal(first.ok, true);
  commitPlacements(board, first.placements);

  // Place 'Z' at (8,6) and 'O' at (8,7) and 'O' at (8,8) -> primary word ZOO is valid,
  // but vertical cross words CZ, AO, TO -> CZ and AO are invalid!
  const rack2 = makeRack('ZOOABCD');
  const invalidCross = validateAndScoreMove(board, rack2, [
    { tileId: 't-1', row: 8, col: 6 },
    { tileId: 't-2', row: 8, col: 7 },
    { tileId: 't-3', row: 8, col: 8 },
  ]);
  assert.equal(invalidCross.ok, false);
  assert.match(invalidCross.error, /'CZ'/);
  assert.match(invalidCross.error, /'AO'/);
});

test('Scores primary + perpendicular cross-words, applying bonuses only to newly placed tiles', () => {
  const board = createEmptyBoard();
  // Commit CAT at row 7, cols 6..8
  const rack1 = makeRack('CATXXXX');
  const first = validateAndScoreMove(board, rack1, [
    { tileId: 't-1', row: 7, col: 6 }, // C (3)
    { tileId: 't-2', row: 7, col: 7 }, // A (1) on star
    { tileId: 't-3', row: 7, col: 8 }, // T (1)
  ]);
  assert.equal(first.ok, true);
  assert.equal(first.scoreDelta, 10); // (3+1+1)*2 = 10
  commitPlacements(board, first.placements);

  // Now play 'AT' horizontally at row 8, cols 7..8 ->
  // Main word: AT at (8,7) A(1), (8,8)=DLS T(1*2=2) => 3 pts
  // Cross word 1: AA at (7,7) existing A(1) [NO star bonus!] + (8,7) new A(1) => 2 pts
  // Cross word 2: TT? Wait TT is invalid! Let's play 'AS' at (8,7)-(8,8):
  // Cross word 1: AA (valid!) = 1 + 1 = 2
  // Cross word 2: TS? No, let's play 'NO' at (8,6)-(8,7)? CN invalid.
  // Play 'HI' at (8,7)-(8,8)? AH (valid!) + TI (valid!) + HI (valid!)!
  // Let's verify:
  // (8,7) H(4) normal square, (8,8) I(1) on DLS (2xL -> 2)
  // Main word HI = 4 + 2 = 6
  // Cross word AH = existing A(1, NO star bonus!) + new H(4) = 5
  // Cross word TI = existing T(1) + new I(1*2=2 on DLS!) = 3
  // Total = 6 + 5 + 3 = 14 pts!
  const rack2 = makeRack('HIABCDE');
  const second = validateAndScoreMove(board, rack2, [
    { tileId: 't-1', row: 8, col: 7 },
    { tileId: 't-2', row: 8, col: 8 },
  ]);
  assert.equal(second.ok, true);
  assert.deepEqual(second.words, ['HI', 'AH', 'TI']);
  assert.equal(second.scoreDelta, 14);
});

test('Stacks multiple word multipliers (2x DWS * 2x DWS = 4x; 3x TWS * 3x TWS = 9x) and awards +50 Bingo', () => {
  const board = createEmptyBoard();
  // Seed an existing tile 'S' at (0,7) so we can bridge across row 0 from (0,0) TWS to (0,7) TWS?
  // Better: seed 'A' at (1,0) so a 7-tile word placed at (0,0)..(0,6) touches (1,0) or spans (0,0) TWS and (0,7) TWS!
  // Let's seed 'E' at (0,6) so placing 7 tiles at (0,0)..(0,5) + (0,7) forms an 8-letter word spanning BOTH (0,0) TWS and (0,7) TWS!
  // Word: 'CREATIVE' (8 letters: C R E A T I V E) -> E at (0,2)? Let's put 'V' at (0,6) -> C(0,0) R(0,1) E(0,2) A(0,3) T(0,4) I(0,5) [existing V(0,6)] E(0,7)!
  // Let's check bonus squares on row 0:
  // (0,0)=TWS, (0,3)=DLS, (0,7)=TWS!
  // C(3) at (0,0) TWS
  // R(1) at (0,1)
  // E(1) at (0,2)
  // A(1*2=2) at (0,3) DLS
  // T(1) at (0,4)
  // I(1) at (0,5)
  // V(4) at (0,6) existing
  // E(1) at (0,7) TWS
  // Letter sum = 3 + 1 + 1 + 2 + 1 + 1 + 4 + 1 = 14
  // Word multiplier = 3 * 3 = 9 (stacked TWS!)
  // Word score = 14 * 9 = 126
  // + 50 Bingo bonus (7 tiles used from rack) = 176 pts!
  board[0][6] = { id: 'seed-v', letter: 'V', points: 4, isBlank: false, placedBySeat: 2 };
  const rack = makeRack('CREATIE');
  const res = validateAndScoreMove(board, rack, [
    { tileId: 't-1', row: 0, col: 0 },
    { tileId: 't-2', row: 0, col: 1 },
    { tileId: 't-3', row: 0, col: 2 },
    { tileId: 't-4', row: 0, col: 3 },
    { tileId: 't-5', row: 0, col: 4 },
    { tileId: 't-6', row: 0, col: 5 },
    { tileId: 't-7', row: 0, col: 7 },
  ]);

  assert.equal(res.ok, true);
  assert.deepEqual(res.words, ['CREATIVE']);
  assert.equal(res.isBingo, true);
  assert.equal(res.bingoBonus, 50);
  assert.equal(res.scoreDelta, 176);
});

test('Accepts custom-words.txt whitelisted word (EMOJI) on the board', () => {
  const board = createEmptyBoard();
  const rack = makeRack('EMOJIAB');
  // Place EMOJI vertically at col 7, rows 5..9:
  // (5,7) E(1), (6,7) M(3), (7,7)=star(2xW) O(1), (8,7) J(8), (9,7) I(1)
  // Letter sum = 1 + 3 + 1 + 8 + 1 = 14, * 2 = 28 pts
  const res = validateAndScoreMove(board, rack, [
    { tileId: 't-1', row: 5, col: 7 },
    { tileId: 't-2', row: 6, col: 7 },
    { tileId: 't-3', row: 7, col: 7 },
    { tileId: 't-4', row: 8, col: 7 },
    { tileId: 't-5', row: 9, col: 7 },
  ]);

  assert.equal(res.ok, true);
  assert.deepEqual(res.words, ['EMOJI']);
  assert.equal(res.scoreDelta, 28);
});

test('Handles blank tiles (0 points, designated letter validated, still activates word multipliers)', () => {
  const board = createEmptyBoard();
  const rack = makeRack('C TABCD'); // t-2 is blank
  // Missing designatedLetter should be rejected
  const missing = validateAndScoreMove(board, rack, [
    { tileId: 't-1', row: 7, col: 6 },
    { tileId: 't-2', row: 7, col: 7 },
    { tileId: 't-3', row: 7, col: 8 },
  ]);
  assert.equal(missing.ok, false);

  // Blank designated as 'A' on center star (7,7) -> CAT
  // C(3) + blank A(0) + T(1) = 4, * 2 (star word multiplier activated by blank!) = 8 pts
  const valid = validateAndScoreMove(board, rack, [
    { tileId: 't-1', row: 7, col: 6 },
    { tileId: 't-2', row: 7, col: 7, designatedLetter: 'a' },
    { tileId: 't-3', row: 7, col: 8 },
  ]);
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.words, ['CAT']);
  assert.equal(valid.scoreDelta, 8);
});

test('Single-tile placement on TLS applies 3x letter multiplier to both horizontal and vertical words', () => {
  const board = createEmptyBoard();
  // (1,5) is TLS. Place 'A' at (1,4) and 'A' at (0,5) -> placing 'X' at (1,5) forms:
  // Horizontal: AX => A(1) + X(8*3=24) = 25
  // Vertical: AX => A(1) + X(8*3=24) = 25
  // Total = 50 pts!
  board[1][4] = { id: 'seed-a1', letter: 'A', points: 1, isBlank: false, placedBySeat: 1 };
  board[0][5] = { id: 'seed-a2', letter: 'A', points: 1, isBlank: false, placedBySeat: 1 };

  const rack = makeRack('XABCDEF');
  const res = validateAndScoreMove(board, rack, [{ tileId: 't-1', row: 1, col: 5 }]);

  assert.equal(res.ok, true);
  assert.deepEqual(res.words, ['AX', 'AX']);
  assert.equal(res.scoreDelta, 50);
});

test('Stacks two DWS squares (2x * 2x = 4x) on a single word', () => {
  const board = createEmptyBoard();
  // Row 4 has DWS at (4,4) and (4,10)!
  // Seed existing 'A' at (4,7) -> place 6 tiles to form 'STAMINA' across cols 4..10:
  // (4,4)=DWS S(1), (4,5) T(1), (4,6) A(1), (4,7) existing M(3), (4,8) I(1), (4,9) N(1), (4,10)=DWS A(1)
  // Letter sum = 1+1+1+3+1+1+1 = 9
  // Stacked word multiplier = 2 * 2 = 4 => 36 pts!
  board[4][7] = { id: 'seed-m', letter: 'M', points: 3, isBlank: false, placedBySeat: 2 };
  const rack = makeRack('STAINAZ');
  const res = validateAndScoreMove(board, rack, [
    { tileId: 't-1', row: 4, col: 4 },
    { tileId: 't-2', row: 4, col: 5 },
    { tileId: 't-3', row: 4, col: 6 },
    { tileId: 't-4', row: 4, col: 8 },
    { tileId: 't-5', row: 4, col: 9 },
    { tileId: 't-6', row: 4, col: 10 },
  ]);

  assert.equal(res.ok, true);
  assert.deepEqual(res.words, ['STAMINA']);
  assert.equal(res.scoreDelta, 36);
});

