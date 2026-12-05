const test = require('node:test');
const assert = require('node:assert/strict');
const { WebSocket } = require('ws');
const {
  TILE_DISTRIBUTION,
  MIN_BAG_FOR_SWAP,
  isVowelTile,
  countVowels,
  createTileBag,
  drawTiles,
  validateAndExecuteSwap,
  rooms,
  server,
} = require('../server');

function makeTile(id, letter) {
  const isBlank = letter === ' ' || letter === '_';
  return {
    id,
    letter: isBlank ? ' ' : letter.toUpperCase(),
    points: isBlank ? 0 : 1,
    isBlank,
  };
}

function makeTiles(letters, prefix = 't') {
  return letters.split('').map((ch, idx) => makeTile(`${prefix}-${idx + 1}`, ch));
}

function connectClient(port, roomId = null) {
  return new Promise((resolve, reject) => {
    const query = roomId ? `/?room=${encodeURIComponent(roomId)}` : '/';
    const ws = new WebSocket(`ws://127.0.0.1:${port}${query}`);
    const queue = [];
    const waiters = [];

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (waiters.length > 0) {
        const next = waiters.shift();
        next(msg);
      } else {
        queue.push(msg);
      }
    });

    const nextMessage = (predicate = () => true, timeoutMs = 4000) =>
      new Promise((res, rej) => {
        const tryDequeue = () => {
          const idx = queue.findIndex(predicate);
          if (idx !== -1) {
            const [found] = queue.splice(idx, 1);
            res(found);
            return true;
          }
          return false;
        };

        if (tryDequeue()) return;

        const timer = setTimeout(() => {
          rej(new Error('Timed out waiting for WebSocket message'));
        }, timeoutMs);

        const waitStep = (msg) => {
          if (predicate(msg)) {
            clearTimeout(timer);
            res(msg);
          } else {
            queue.push(msg);
            waiters.push(waitStep);
          }
        };
        waiters.push(waitStep);
      });

    ws.once('open', () => resolve({ ws, nextMessage }));
    ws.once('error', reject);
  });
}

test('Authentic 100-tile bag distribution is preserved', () => {
  const bag = createTileBag();
  assert.equal(bag.length, 100);

  const expectedTotal = TILE_DISTRIBUTION.reduce((sum, entry) => sum + entry.count, 0);
  assert.equal(expectedTotal, 100);

  const countsByLetter = new Map();
  for (const tile of bag) {
    countsByLetter.set(tile.letter, (countsByLetter.get(tile.letter) || 0) + 1);
  }
  for (const { letter, count } of TILE_DISTRIBUTION) {
    assert.equal(countsByLetter.get(letter), count, `Unexpected tile count for '${letter}'`);
  }
});

test('isVowelTile classifies A, E, I, O, U, underscore, and blanks as vowels and all others as consonants', () => {
  for (const ch of ['A', 'E', 'I', 'O', 'U', 'a', 'e', 'i', 'o', 'u', '_', ' ']) {
    assert.equal(isVowelTile({ letter: ch, isBlank: ch === ' ' || ch === '_' }), true, `Expected '${ch}' to be vowel`);
  }
  assert.equal(isVowelTile({ letter: '_', isBlank: false }), true);
  assert.equal(isVowelTile({ letter: 'X', isBlank: true }), true);

  for (const ch of 'BCDFGHJKLMNPQRSTVWXYZ'.split('')) {
    assert.equal(isVowelTile({ letter: ch, isBlank: false }), false, `Expected '${ch}' to be consonant`);
  }
});

test('Smart Rack Smoothing keeps initial 7-tile deals within 2 to 4 vowels across 500 deals', () => {
  const histogram = new Map();

  for (let i = 0; i < 500; i += 1) {
    const bag = createTileBag();
    const rack1 = drawTiles(bag, 7, []);
    const rack2 = drawTiles(bag, 7, []);

    assert.equal(rack1.length, 7);
    assert.equal(rack2.length, 7);
    assert.equal(bag.length, 86);

    for (const rack of [rack1, rack2]) {
      const vowels = countVowels(rack);
      assert.ok(
        vowels >= 2 && vowels <= 4,
        `Expected 2..4 vowels on initial deal, got ${vowels} (${rack.map((t) => t.letter).join('')})`
      );
      histogram.set(vowels, (histogram.get(vowels) || 0) + 1);
    }
  }

  // Ensure natural variety across 2, 3, and 4 vowels (not stuck at a single constant)
  assert.ok((histogram.get(2) || 0) > 50, 'Expected substantial 2-vowel deals');
  assert.ok((histogram.get(3) || 0) > 50, 'Expected substantial 3-vowel deals');
  assert.ok((histogram.get(4) || 0) > 20, 'Expected some 4-vowel deals');
});

test('Smart Rack Smoothing pulls vowels when rack has < 2 vowels and consonants when rack has >= 4 vowels', () => {
  // Rack with 0 vowels (5 consonants) -> drawing 2 tiles must pull 2 vowels
  const bag1 = createTileBag();
  const consonantRack = makeTiles('BCDFG', 'c');
  const drawnForConsonants = drawTiles(bag1, 2, consonantRack);
  assert.equal(drawnForConsonants.length, 2);
  assert.equal(countVowels(drawnForConsonants), 2);
  assert.equal(countVowels([...consonantRack, ...drawnForConsonants]), 2);

  // Rack with 4 vowels (4 vowels + 1 consonant) -> drawing 2 tiles must pull 2 consonants
  const bag2 = createTileBag();
  const vowelHeavyRack = makeTiles('AEIOB', 'v');
  const drawnForVowels = drawTiles(bag2, 2, vowelHeavyRack);
  assert.equal(drawnForVowels.length, 2);
  assert.equal(countVowels(drawnForVowels), 0);
  assert.equal(countVowels([...vowelHeavyRack, ...drawnForVowels]), 4);
});

test('Smart Rack Smoothing falls back gracefully in late game when desired category is exhausted', () => {
  // Bag has only consonants, rack has 0 vowels -> still draws consonants cleanly
  const onlyConsonantsBag = makeTiles('BCDFG', 'bagc');
  const drawn1 = drawTiles(onlyConsonantsBag, 3, makeTiles('HJKL', 'r1'));
  assert.equal(drawn1.length, 3);
  assert.equal(onlyConsonantsBag.length, 2);

  // Bag has only vowels, rack has 4 vowels -> still draws vowels cleanly
  const onlyVowelsBag = makeTiles('AEIOU', 'bagv');
  const drawn2 = drawTiles(onlyVowelsBag, 3, makeTiles('AEIO', 'r2'));
  assert.equal(drawn2.length, 3);
  assert.equal(onlyVowelsBag.length, 2);

  // Bag has fewer tiles than requested -> draws remaining tiles without crashing
  const tinyBag = makeTiles('AB', 'tiny');
  const drawn3 = drawTiles(tinyBag, 5, []);
  assert.equal(drawn3.length, 2);
  assert.equal(tinyBag.length, 0);
});

test('validateAndExecuteSwap enforces >= 7 tiles in bag, draws replacements first, and shuffles returns back', () => {
  const rack = makeTiles('BCDFGHJ', 'rk');

  // Reject when bag has 6 tiles
  const smallBag = makeTiles('AEIOUR', 'sb');
  assert.equal(smallBag.length, MIN_BAG_FOR_SWAP - 1);
  const lowBagRes = validateAndExecuteSwap(smallBag, rack, ['rk-1']);
  assert.equal(lowBagRes.ok, false);
  assert.equal(smallBag.length, 6, 'Bag must not mutate on failed swap');

  // Reject empty or invalid selections
  const normalBag = createTileBag();
  assert.equal(validateAndExecuteSwap(normalBag, rack, []).ok, false);
  assert.equal(validateAndExecuteSwap(normalBag, rack, ['not-in-rack']).ok, false);
  assert.equal(validateAndExecuteSwap(normalBag, rack, ['rk-1', 'rk-1']).ok, false);

  // Valid swap of 4 tiles from an all-consonant rack against an exact 7-tile bag
  const exactBag = makeTiles('AEIOUST', 'eb');
  const swapIds = ['rk-1', 'rk-2', 'rk-3', 'rk-4'];
  const res = validateAndExecuteSwap(exactBag, rack, swapIds);

  assert.equal(res.ok, true);
  assert.equal(res.swappedCount, 4);
  assert.equal(res.newRack.length, 7);
  assert.equal(exactBag.length, 7, 'Bag size must stay unchanged after swap');

  // None of the returned tile IDs can appear in the newly drawn tiles
  const swappedSet = new Set(swapIds);
  for (const drawn of res.drawnTiles) {
    assert.equal(swappedSet.has(drawn.id), false, 'Must not immediately redraw a returned tile');
  }

  // All returned tile IDs must now be back inside the bag
  const bagIdSet = new Set(exactBag.map((t) => t.id));
  for (const id of swapIds) {
    assert.equal(bagIdSet.has(id), true, `Returned tile ${id} must be back in the bag`);
  }

  // Smoothing applied relative to the 3 kept consonants -> at least 2 vowels in newRack
  assert.ok(countVowels(res.newRack) >= 2, 'Swapped rack should be smoothed with >= 2 vowels');
});

test('WebSocket tile swap flow switches turns, updates rack, broadcasts toast summary, and enforces bag >= 7', async () => {
  const testServer = server.listen(0);
  const { port } = testServer.address();

  let p1;
  let p2;
  try {
    p1 = await connectClient(port);
    const p1Welcome = await p1.nextMessage((m) => m.type === 'welcome');
    const roomId = p1Welcome.roomId;
    await p1.nextMessage((m) => m.type === 'room_state');

    p2 = await connectClient(port, roomId);
    await p2.nextMessage((m) => m.type === 'welcome');

    const p1Start = await p1.nextMessage((m) => m.type === 'room_state' && m.started);
    const p2Start = await p2.nextMessage((m) => m.type === 'room_state' && m.started);

    assert.equal(p1Start.bagCount, 86);
    assert.equal(p1Start.turnIndex, 0);
    assert.equal(p1Start.yourRack.length, 7);
    assert.equal(p2Start.yourRack.length, 7);

    // Verify smoothed initial deals over WebSocket
    const p1Vowels = countVowels(p1Start.yourRack);
    const p2Vowels = countVowels(p2Start.yourRack);
    assert.ok(p1Vowels >= 2 && p1Vowels <= 4, `Expected P1 initial vowels 2..4, got ${p1Vowels}`);
    assert.ok(p2Vowels >= 2 && p2Vowels <= 4, `Expected P2 initial vowels 2..4, got ${p2Vowels}`);

    // Player 2 attempts swap out of turn -> rejected
    p2.ws.send(JSON.stringify({ type: 'swap_tiles', tileIds: [p2Start.yourRack[0].id] }));
    const outOfTurnErr = await p2.nextMessage((m) => m.type === 'move_error');
    assert.match(outOfTurnErr.message, /not your turn/i);

    // Player 1 swaps 3 tiles
    const toSwap = p1Start.yourRack.slice(0, 3).map((t) => t.id);
    const toKeep = p1Start.yourRack.slice(3).map((t) => t.id);
    p1.ws.send(JSON.stringify({ type: 'swap_tiles', tileIds: toSwap }));

    const p1After = await p1.nextMessage((m) => m.type === 'room_state' && m.moveCount === 1);
    const p2After = await p2.nextMessage((m) => m.type === 'room_state' && m.moveCount === 1);

    assert.equal(p1After.turnIndex, 1);
    assert.equal(p2After.turnIndex, 1);
    assert.equal(p1After.bagCount, 86);
    assert.equal(p1After.yourRack.length, 7);

    // Kept tiles remain, returned tiles cannot reappear immediately
    const newP1Ids = new Set(p1After.yourRack.map((t) => t.id));
    for (const keptId of toKeep) {
      assert.equal(newP1Ids.has(keptId), true);
    }
    for (const swappedId of toSwap) {
      assert.equal(newP1Ids.has(swappedId), false);
    }

    // Both players receive the swap announcement summary
    assert.equal(p1After.lastMove.type, 'swap');
    assert.equal(p1After.lastMove.swappedCount, 3);
    assert.equal(p1After.lastMove.summary, 'Player 1 swapped 3 tiles.');
    assert.equal(p2After.lastMove.summary, 'Player 1 swapped 3 tiles.');

    // Reduce room bag to 6 tiles and verify Player 2 cannot swap
    rooms[roomId].bag.splice(6);
    assert.equal(rooms[roomId].bag.length, 6);

    p2.ws.send(JSON.stringify({ type: 'swap_tiles', tileIds: [p2After.yourRack[0].id] }));
    const lowBagErr = await p2.nextMessage((m) => m.type === 'move_error');
    assert.match(lowBagErr.message, /fewer than 7/i);
  } finally {
    if (p1) p1.ws.close();
    if (p2) p2.ws.close();
    await new Promise((resolve) => testServer.close(resolve));
  }
});
