(() => {
  const BOARD_SIZE = 15;
  const RACK_SIZE = 7;
  const MIN_BAG_FOR_SWAP = 7;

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

  const BONUS_META = {
    tws: { full: ['TRIPLE', 'WORD'], short: 'TW', aria: 'Triple Word Score' },
    dws: { full: ['DOUBLE', 'WORD'], short: 'DW', aria: 'Double Word Score' },
    tls: { full: ['TRIPLE', 'LETTER'], short: 'TL', aria: 'Triple Letter Score' },
    dls: { full: ['DOUBLE', 'LETTER'], short: 'DL', aria: 'Double Letter Score' },
    star: { full: null, short: '★', aria: 'Center Star (Double Word Score)' },
  };

  const bonusGrid = Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null));
  for (const [type, coords] of Object.entries(BONUS_COORDS)) {
    for (const [r, c] of coords) {
      bonusGrid[r][c] = type;
    }
  }

  // DOM References
  const boardEl = document.getElementById('scrabble-board');
  const rackEl = document.getElementById('tile-rack');
  const rackWrapperEl = document.getElementById('wooden-rack-wrapper');
  const statusDotEl = document.getElementById('connection-dot');
  const turnStatusEl = document.getElementById('turn-status');
  const roomIdEl = document.getElementById('room-id');
  const copyRoomBtn = document.getElementById('copy-room-btn');
  const interactionHintEl = document.getElementById('interaction-hint');

  const player1CardEl = document.getElementById('player-1-card');
  const player1NameEl = document.getElementById('player-1-name');
  const player1ScoreEl = document.getElementById('player-1-score');
  const player1TurnBadgeEl = document.getElementById('player-1-turn-badge');

  const player2CardEl = document.getElementById('player-2-card');
  const player2NameEl = document.getElementById('player-2-name');
  const player2ScoreEl = document.getElementById('player-2-score');
  const player2TurnBadgeEl = document.getElementById('player-2-turn-badge');

  const bagCountEl = document.getElementById('bag-count');

  const shuffleBtn = document.getElementById('shuffle-btn');
  const undoBtn = document.getElementById('undo-btn');
  const recallBtn = document.getElementById('recall-btn');
  const swapBtn = document.getElementById('swap-btn');
  const swapBtnWrap = document.getElementById('swap-btn-wrap');
  const passBtn = document.getElementById('pass-btn');
  const playWordBtn = document.getElementById('play-word-btn');

  const toastBannerEl = document.getElementById('toast-banner');
  const toastIconEl = document.getElementById('toast-icon');
  const toastMessageEl = document.getElementById('toast-message');
  const toastDetailEl = document.getElementById('toast-detail');
  const toastCloseBtn = document.getElementById('toast-close-btn');

  const blankModalEl = document.getElementById('blank-letter-modal');
  const blankLetterGridEl = document.getElementById('blank-letter-grid');
  const blankModalCancelBtn = document.getElementById('blank-modal-cancel');

  const swapModalEl = document.getElementById('swap-tiles-modal');
  const swapTileGridEl = document.getElementById('swap-tile-grid');
  const swapSelectionSummaryEl = document.getElementById('swap-selection-summary');
  const swapSelectAllBtn = document.getElementById('swap-select-all-btn');
  const swapModalCancelBtn = document.getElementById('swap-modal-cancel');
  const swapModalConfirmBtn = document.getElementById('swap-modal-confirm');

  // Client Game State (synced with server)
  const state = {
    roomId: null,
    playerId: null,
    seat: null,
    status: 'connecting', // 'connecting' | 'waiting' | 'playing' | 'offline' | 'full'
    started: false,
    turnIndex: 0,
    bagCount: 100,
    moveCount: 0,
    players: [
      { id: null, name: 'Player 1', seat: 1, score: 0, tileCount: 0, connected: false },
      { id: null, name: 'Player 2', seat: 2, score: 0, tileCount: 0, connected: false },
    ],
    lastMove: null,
    committedBoard: Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null)),
    rackSlots: Array(RACK_SIZE).fill(null), // Fixed 7-slot rack (tile | null) for stable tap/drag reordering
    stagedTiles: [], // Array of { tile, row, col, designatedLetter?, originSlot? } placed during current turn
    selected: null, // { source: 'rack', tileId, slotIndex }
    dragPayload: null,
    submitting: false,
    feedback: null, // { kind: 'error' | 'success', text: string }
    pendingBlankTileId: null,
    swapModalOpen: false,
    swapSelectedIds: new Set(),
  };

  let socket = null;
  let reconnectTimer = null;
  let toastHideTimer = null;
  let toastRemoveTimer = null;

  function isMyTurn() {
    return (
      state.status === 'playing' &&
      state.started &&
      state.seat !== null &&
      state.turnIndex === state.seat - 1 &&
      !state.submitting
    );
  }

  function clearFeedback() {
    state.feedback = null;
  }

  function setFeedback(kind, text) {
    state.feedback = { kind, text };
  }

  function hideToast() {
    if (toastHideTimer) {
      clearTimeout(toastHideTimer);
      toastHideTimer = null;
    }
    if (toastRemoveTimer) {
      clearTimeout(toastRemoveTimer);
      toastRemoveTimer = null;
    }
    if (!toastBannerEl) return;
    toastBannerEl.classList.remove('is-visible');
    toastRemoveTimer = setTimeout(() => {
      toastBannerEl.hidden = true;
    }, 220);
  }

  function showToast(kind, message, detail = '', durationMs = 5000) {
    if (!toastBannerEl) return;

    if (toastHideTimer) {
      clearTimeout(toastHideTimer);
      toastHideTimer = null;
    }
    if (toastRemoveTimer) {
      clearTimeout(toastRemoveTimer);
      toastRemoveTimer = null;
    }

    const variant = kind === 'error' ? 'error' : kind === 'info' ? 'info' : 'success';
    toastBannerEl.className = `toast-banner toast-${variant}`;
    toastIconEl.textContent = variant === 'error' ? '!' : variant === 'info' ? 'i' : '✓';
    toastMessageEl.textContent = message;

    if (detail) {
      toastDetailEl.textContent = detail;
      toastDetailEl.hidden = false;
    } else {
      toastDetailEl.textContent = '';
      toastDetailEl.hidden = true;
    }

    toastBannerEl.hidden = false;
    // Trigger reflow so repeat error shakes / fade-ins re-animate cleanly
    void toastBannerEl.offsetWidth;
    toastBannerEl.classList.add('is-visible');

    if (durationMs > 0) {
      toastHideTimer = setTimeout(() => {
        hideToast();
      }, durationMs);
    }
  }

  function closeBlankModal(cancelPlacement = false) {
    const pendingId = state.pendingBlankTileId;
    state.pendingBlankTileId = null;
    if (blankModalEl) {
      blankModalEl.hidden = true;
    }

    if (cancelPlacement && pendingId) {
      const idx = state.stagedTiles.findIndex((entry) => entry.tile.id === pendingId);
      if (idx !== -1) {
        const [entry] = state.stagedTiles.splice(idx, 1);
        insertTileIntoRack(entry.tile, entry.originSlot);
      }
      renderAll();
    }
  }

  function openBlankModal(tileId) {
    if (!blankModalEl) return;
    state.pendingBlankTileId = tileId;
    blankModalEl.hidden = false;
  }

  function chooseBlankLetter(letter) {
    const pendingId = state.pendingBlankTileId;
    if (!pendingId) return;
    const entry = state.stagedTiles.find((item) => item.tile.id === pendingId);
    if (entry) {
      entry.designatedLetter = letter.toUpperCase();
    }
    closeBlankModal(false);
    renderAll();
  }

  function initBlankLetterGrid() {
    if (!blankLetterGridEl) return;
    const fragment = document.createDocumentFragment();
    for (let code = 65; code <= 90; code += 1) {
      const letter = String.fromCharCode(code);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'blank-letter-choice';
      btn.textContent = letter;
      btn.setAttribute('aria-label', `Assign blank tile as ${letter}`);
      btn.addEventListener('click', () => chooseBlankLetter(letter));
      fragment.appendChild(btn);
    }
    blankLetterGridEl.appendChild(fragment);
  }

  function closeSwapModal() {
    state.swapModalOpen = false;
    state.swapSelectedIds.clear();
    if (swapModalEl) {
      swapModalEl.hidden = true;
    }
  }

  function toggleSwapTileSelection(tileId) {
    if (!state.swapModalOpen) return;
    if (state.swapSelectedIds.has(tileId)) {
      state.swapSelectedIds.delete(tileId);
    } else {
      state.swapSelectedIds.add(tileId);
    }
    renderSwapModal();
  }

  function toggleSelectAllSwapTiles() {
    if (!state.swapModalOpen) return;
    const rackTiles = getRackTiles();
    if (rackTiles.length === 0) return;

    if (state.swapSelectedIds.size === rackTiles.length) {
      state.swapSelectedIds.clear();
    } else {
      state.swapSelectedIds.clear();
      for (const tile of rackTiles) {
        state.swapSelectedIds.add(tile.id);
      }
    }
    renderSwapModal();
  }

  function renderSwapModal() {
    if (!state.swapModalOpen || !swapModalEl || !swapTileGridEl) return;

    const rackTiles = getRackTiles();
    const validIds = new Set(rackTiles.map((tile) => tile.id));
    for (const id of Array.from(state.swapSelectedIds)) {
      if (!validIds.has(id)) {
        state.swapSelectedIds.delete(id);
      }
    }

    swapTileGridEl.innerHTML = '';
    const fragment = document.createDocumentFragment();

    for (const tile of rackTiles) {
      const isBlank = Boolean(tile.isBlank || tile.letter === ' ');
      const isSelected = state.swapSelectedIds.has(tile.id);

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swap-tile-choice';
      if (isBlank) btn.classList.add('is-blank');
      if (isSelected) btn.classList.add('is-selected');
      btn.dataset.tileId = tile.id;
      btn.setAttribute('role', 'checkbox');
      btn.setAttribute('aria-checked', String(isSelected));
      btn.setAttribute(
        'aria-label',
        `${formatTileLabel(tile)}, ${isBlank ? 0 : tile.points} points${
          isSelected ? ', selected to swap' : ', tap to select for swap'
        }`
      );

      const checkEl = document.createElement('span');
      checkEl.className = 'swap-tile-check';
      checkEl.setAttribute('aria-hidden', 'true');
      checkEl.textContent = '✓';

      const letterEl = document.createElement('span');
      letterEl.className = 'swap-tile-letter';
      letterEl.textContent = isBlank ? 'BLANK' : tile.letter;

      const pointsEl = document.createElement('span');
      pointsEl.className = 'swap-tile-points';
      pointsEl.textContent = isBlank ? '0' : String(tile.points);

      btn.appendChild(checkEl);
      btn.appendChild(letterEl);
      btn.appendChild(pointsEl);
      btn.addEventListener('click', () => toggleSwapTileSelection(tile.id));
      fragment.appendChild(btn);
    }

    swapTileGridEl.appendChild(fragment);

    const selectedCount = state.swapSelectedIds.size;
    const tileWord = selectedCount === 1 ? 'tile' : 'tiles';

    if (swapSelectionSummaryEl) {
      swapSelectionSummaryEl.textContent = `${selectedCount} ${tileWord} selected`;
    }

    if (swapSelectAllBtn) {
      swapSelectAllBtn.textContent =
        rackTiles.length > 0 && selectedCount === rackTiles.length ? 'Clear' : 'Select All';
      swapSelectAllBtn.disabled = rackTiles.length === 0;
    }

    if (swapModalConfirmBtn) {
      swapModalConfirmBtn.textContent = `Confirm Swap (${selectedCount} ${tileWord})`;
      swapModalConfirmBtn.disabled =
        selectedCount === 0 ||
        !isMyTurn() ||
        state.bagCount < MIN_BAG_FOR_SWAP ||
        state.stagedTiles.length > 0;
    }
  }

  function openSwapModal() {
    if (!isMyTurn()) return;

    if (state.bagCount < MIN_BAG_FOR_SWAP) {
      const msg = 'Bag has fewer than 7 tiles';
      setFeedback('error', msg);
      showToast('error', msg, '', 4000);
      updateControls();
      return;
    }

    if (state.stagedTiles.length > 0) {
      const msg = 'Recall tiles to your rack before swapping';
      setFeedback('error', msg);
      showToast('error', msg, '', 4000);
      updateControls();
      return;
    }

    if (getRackTiles().length === 0) return;

    state.selected = null;
    state.swapSelectedIds.clear();
    state.swapModalOpen = true;
    clearFeedback();
    if (swapModalEl) {
      swapModalEl.hidden = false;
    }
    renderAll();
  }

  function submitSwapTiles() {
    if (!isMyTurn()) return;

    if (state.bagCount < MIN_BAG_FOR_SWAP) {
      closeSwapModal();
      const msg = 'Bag has fewer than 7 tiles';
      setFeedback('error', msg);
      showToast('error', msg, '', 4000);
      updateControls();
      return;
    }

    if (state.stagedTiles.length > 0) {
      closeSwapModal();
      const msg = 'Recall tiles to your rack before swapping';
      setFeedback('error', msg);
      showToast('error', msg, '', 4000);
      updateControls();
      return;
    }

    const tileIds = Array.from(state.swapSelectedIds);
    if (tileIds.length === 0) return;

    if (!socket || socket.readyState !== WebSocket.OPEN) {
      const msg = 'Not connected to the server.';
      setFeedback('error', msg);
      showToast('error', msg, '', 4000);
      updateControls();
      return;
    }

    closeSwapModal();
    state.submitting = true;
    state.selected = null;
    clearFeedback();
    renderAll();

    socket.send(
      JSON.stringify({
        type: 'swap_tiles',
        tileIds,
      })
    );
  }

  function setConnectionStatus(dotState, text) {
    statusDotEl.className = `status-dot ${dotState}`;
    turnStatusEl.textContent = text;
  }

  function syncRoomUrl(roomId) {
    if (!roomId) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('room') !== roomId) {
      url.searchParams.set('room', roomId);
      window.history.replaceState({}, '', url.toString());
    }
  }

  function formatTileLabel(tile, designatedLetter = null) {
    if (tile.isBlank || tile.letter === ' ') {
      const assigned =
        designatedLetter || (tile.letter && tile.letter !== ' ' ? tile.letter : null);
      return assigned ? `Blank tile as "${assigned}"` : 'Blank tile';
    }
    return `Tile "${tile.letter}"`;
  }

  function getStagedIndexAt(row, col) {
    return state.stagedTiles.findIndex((entry) => entry.row === row && entry.col === col);
  }

  function getBoardTileAt(row, col) {
    const locked = state.committedBoard[row][col];
    if (locked) {
      return { tile: locked, locked: true, designatedLetter: null };
    }
    const stagedIdx = getStagedIndexAt(row, col);
    if (stagedIdx !== -1) {
      const staged = state.stagedTiles[stagedIdx];
      return {
        tile: staged.tile,
        locked: false,
        designatedLetter: staged.designatedLetter || null,
      };
    }
    return null;
  }

  function getRackTiles() {
    return state.rackSlots.filter(Boolean);
  }

  function findRackSlotIndex(tileId) {
    return state.rackSlots.findIndex((t) => t !== null && t.id === tileId);
  }

  function insertTileIntoRack(tile, preferredSlotIndex = null) {
    if (
      typeof preferredSlotIndex === 'number' &&
      preferredSlotIndex >= 0 &&
      preferredSlotIndex < RACK_SIZE
    ) {
      if (state.rackSlots[preferredSlotIndex] === null) {
        state.rackSlots[preferredSlotIndex] = tile;
        return;
      }

      // Shift neighboring tiles toward nearest empty slot so tile inserts at preferredSlotIndex
      let emptyIdx = -1;
      for (let dist = 1; dist < RACK_SIZE; dist += 1) {
        if (preferredSlotIndex + dist < RACK_SIZE && state.rackSlots[preferredSlotIndex + dist] === null) {
          emptyIdx = preferredSlotIndex + dist;
          break;
        }
        if (preferredSlotIndex - dist >= 0 && state.rackSlots[preferredSlotIndex - dist] === null) {
          emptyIdx = preferredSlotIndex - dist;
          break;
        }
      }

      if (emptyIdx !== -1) {
        if (emptyIdx > preferredSlotIndex) {
          for (let i = emptyIdx; i > preferredSlotIndex; i -= 1) {
            state.rackSlots[i] = state.rackSlots[i - 1];
          }
        } else {
          for (let i = emptyIdx; i < preferredSlotIndex; i += 1) {
            state.rackSlots[i] = state.rackSlots[i + 1];
          }
        }
        state.rackSlots[preferredSlotIndex] = tile;
        return;
      }
    }

    const firstEmpty = state.rackSlots.findIndex((slot) => slot === null);
    if (firstEmpty !== -1) {
      state.rackSlots[firstEmpty] = tile;
    }
  }

  function returnStagedTilesToRack() {
    closeBlankModal(false);
    while (state.stagedTiles.length > 0) {
      const entry = state.stagedTiles.pop();
      insertTileIntoRack(entry.tile, entry.originSlot);
    }
    state.selected = null;
  }

  function pulseScoreElement(el) {
    if (!el) return;
    el.classList.remove('is-bumping');
    void el.offsetWidth;
    el.classList.add('is-bumping');
  }

  function syncRackFromServer(serverRack, moveCountChanged) {
    const incoming = Array.isArray(serverRack) ? serverRack : [];

    // Clear staged placements and modals whenever a move/pass/swap occurred or it's not our turn
    if (moveCountChanged || state.turnIndex !== state.seat - 1 || state.status !== 'playing') {
      closeBlankModal(false);
      closeSwapModal();
      state.stagedTiles = [];
      state.selected = null;
    } else if (state.bagCount < MIN_BAG_FOR_SWAP) {
      closeSwapModal();
    }

    const incomingById = new Map(incoming.map((t) => [t.id, t]));

    // Keep only staged tiles that still belong to the server rack and sit on open squares
    state.stagedTiles = state.stagedTiles.filter(
      (entry) =>
        incomingById.has(entry.tile.id) && state.committedBoard[entry.row][entry.col] === null
    );
    const stagedIds = new Set(state.stagedTiles.map((entry) => entry.tile.id));

    // Preserve local rack slot ordering for existing tiles, then fill open slots with newly drawn tiles
    const nextSlots = Array(RACK_SIZE).fill(null);
    const seen = new Set();

    for (let i = 0; i < RACK_SIZE; i += 1) {
      const oldTile = state.rackSlots[i];
      if (oldTile && incomingById.has(oldTile.id) && !stagedIds.has(oldTile.id) && !seen.has(oldTile.id)) {
        nextSlots[i] = incomingById.get(oldTile.id);
        seen.add(oldTile.id);
      }
    }

    for (const tile of incoming) {
      if (!stagedIds.has(tile.id) && !seen.has(tile.id)) {
        const emptyIdx = nextSlots.findIndex((slot) => slot === null);
        if (emptyIdx !== -1) {
          nextSlots[emptyIdx] = tile;
          seen.add(tile.id);
        }
      }
    }

    state.rackSlots = nextSlots;

    // Clear selection if the selected tile is no longer in the rack
    if (state.selected && findRackSlotIndex(state.selected.tileId) === -1) {
      state.selected = null;
    }
  }

  function applyRoomState(msg) {
    const previousMoveCount = state.moveCount;
    const prevP1Score = state.players[0] ? state.players[0].score || 0 : 0;
    const prevP2Score = state.players[1] ? state.players[1].score || 0 : 0;
    const moveCountChanged = typeof msg.moveCount === 'number' && msg.moveCount !== previousMoveCount;

    state.roomId = msg.roomId;
    state.status = msg.status;
    state.started = Boolean(msg.started);
    state.turnIndex = msg.turnIndex;
    state.bagCount = typeof msg.bagCount === 'number' ? msg.bagCount : 100;
    state.moveCount = typeof msg.moveCount === 'number' ? msg.moveCount : 0;
    state.players = Array.isArray(msg.players) ? msg.players : state.players;
    state.lastMove = msg.lastMove || null;
    state.committedBoard = Array.isArray(msg.board)
      ? msg.board
      : Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null));
    state.submitting = false;

    if (typeof msg.yourSeat === 'number') {
      state.seat = msg.yourSeat;
    }
    if (msg.yourPlayerId) {
      state.playerId = msg.yourPlayerId;
    }

    roomIdEl.textContent = msg.roomId;
    syncRoomUrl(msg.roomId);

    syncRackFromServer(msg.yourRack, moveCountChanged);

    if (moveCountChanged && state.lastMove) {
      if (state.lastMove.type === 'play') {
        const ptsLabel = state.lastMove.scoreDelta === 1 ? 'pt' : 'pts';
        const fallbackWords =
          Array.isArray(state.lastMove.words) && state.lastMove.words.length > 0
            ? state.lastMove.words.join(', ')
            : 'a word';
        const summary =
          state.lastMove.summary ||
          `${state.lastMove.playerName} played ${fallbackWords} for ${state.lastMove.scoreDelta} ${ptsLabel}!`;

        const detailParts = [];
        if (Array.isArray(state.lastMove.wordDetails) && state.lastMove.wordDetails.length > 1) {
          detailParts.push(
            state.lastMove.wordDetails.map((d) => `${d.word} (${d.score})`).join(' + ')
          );
        }
        if (state.lastMove.isBingo) {
          detailParts.push('All 7 tiles used: +50 Bingo bonus!');
        }

        setFeedback('success', summary);
        showToast('success', summary, detailParts.join(' · '), 5500);
      } else if (state.lastMove.type === 'swap') {
        const count = Number(state.lastMove.swappedCount) || 0;
        const tileWord = count === 1 ? 'tile' : 'tiles';
        const summary =
          state.lastMove.summary ||
          `${state.lastMove.playerName} swapped ${count} ${tileWord}.`;
        setFeedback('success', summary);
        showToast('info', summary, '', 4500);
      } else if (state.lastMove.type === 'pass') {
        const summary =
          state.lastMove.summary || `${state.lastMove.playerName} passed their turn.`;
        setFeedback('success', summary);
        showToast('info', summary, '', 4000);
      }
    } else if (state.feedback && state.feedback.kind === 'error') {
      // Clear stale error once room transitions state
      clearFeedback();
    }

    updateBannerStatus();
    renderAll();

    if (moveCountChanged) {
      const nextP1Score = state.players[0] ? state.players[0].score || 0 : 0;
      const nextP2Score = state.players[1] ? state.players[1].score || 0 : 0;
      if (nextP1Score > prevP1Score) {
        pulseScoreElement(player1ScoreEl);
      }
      if (nextP2Score > prevP2Score) {
        pulseScoreElement(player2ScoreEl);
      }
    }
  }

  function updateBannerStatus() {
    if (state.status === 'offline') {
      setConnectionStatus('offline', 'Disconnected · Reconnecting…');
      return;
    }
    if (state.status === 'full') {
      setConnectionStatus('offline', 'Room is full (2 players max)');
      return;
    }
    if (state.status === 'connecting') {
      setConnectionStatus('connecting', 'Connecting to server…');
      return;
    }
    if (!state.started) {
      setConnectionStatus('waiting', 'Waiting for opponent to join…');
      return;
    }
    if (state.status !== 'playing') {
      setConnectionStatus('waiting', 'Opponent disconnected · Waiting…');
      return;
    }

    if (state.seat !== null && state.turnIndex === state.seat - 1) {
      setConnectionStatus('ready', 'Your turn · Play, swap, or pass');
    } else {
      const activePlayer = state.players[state.turnIndex];
      const activeName = activePlayer ? activePlayer.name : 'Opponent';
      setConnectionStatus('waiting', `${activeName}'s turn · Waiting…`);
    }
  }

  // --- WebSocket Connection ---
  function connectWebSocket() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    const params = new URLSearchParams(window.location.search);
    const requestedRoom = state.roomId || params.get('room');
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsPath = requestedRoom ? `/?room=${encodeURIComponent(requestedRoom)}` : '/';
    const wsUrl = `${protocol}//${window.location.host}${wsPath}`;

    state.status = 'connecting';
    updateBannerStatus();

    socket = new WebSocket(wsUrl);

    socket.addEventListener('open', () => {
      setConnectionStatus('waiting', 'Connected · Joining room…');
    });

    socket.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'welcome') {
        state.playerId = msg.playerId;
        state.seat = msg.seat;
        state.roomId = msg.roomId;
        roomIdEl.textContent = msg.roomId;
        syncRoomUrl(msg.roomId);
      } else if (msg.type === 'room_state') {
        applyRoomState(msg);
      } else if (msg.type === 'move_error') {
        state.submitting = false;
        closeSwapModal();
        const hadStaged = state.stagedTiles.length > 0;
        if (hadStaged) {
          returnStagedTilesToRack();
        }
        const errMessage = msg.message || 'Invalid move.';
        setFeedback('error', errMessage);
        showToast(
          'error',
          errMessage,
          hadStaged ? 'Your tiles have been kept on your rack.' : '',
          5500
        );
        renderAll();
      } else if (msg.type === 'room_full') {
        state.status = 'full';
        state.submitting = false;
        closeSwapModal();
        const fullMessage = msg.message || 'This room already has 2 players.';
        setFeedback('error', fullMessage);
        showToast('error', fullMessage, '', 6000);
        updateBannerStatus();
        renderAll();
      }
    });

    socket.addEventListener('close', () => {
      state.submitting = false;
      closeSwapModal();
      if (state.status !== 'full') {
        state.status = 'offline';
        updateBannerStatus();
        renderAll();
        reconnectTimer = setTimeout(connectWebSocket, 2500);
      }
    });

    socket.addEventListener('error', () => {
      state.submitting = false;
      setConnectionStatus('offline', 'Connection error');
    });
  }

  // --- Tile Movement Logic (Staged Tiles & 7-Slot Rack) ---
  function placeTileFromRack(tileId, row, col) {
    if (!isMyTurn()) return false;
    if (getBoardTileAt(row, col) !== null) return false;

    const slotIdx = findRackSlotIndex(tileId);
    if (slotIdx === -1) return false;

    const tile = state.rackSlots[slotIdx];
    state.rackSlots[slotIdx] = null;
    const isBlank = Boolean(tile.isBlank || tile.letter === ' ');
    state.stagedTiles.push({
      tile,
      row,
      col,
      designatedLetter: null,
      originSlot: slotIdx,
    });
    state.selected = null;
    clearFeedback();
    renderAll();

    if (isBlank) {
      openBlankModal(tile.id);
    }

    return true;
  }

  function moveTileOnBoard(fromRow, fromCol, toRow, toCol) {
    if (!isMyTurn()) return false;
    if (fromRow === toRow && fromCol === toCol) {
      state.selected = null;
      renderAll();
      return false;
    }
    if (getBoardTileAt(toRow, toCol) !== null) return false;

    const stagedIdx = getStagedIndexAt(fromRow, fromCol);
    if (stagedIdx === -1) return false;

    const [entry] = state.stagedTiles.splice(stagedIdx, 1);
    state.stagedTiles.push({
      tile: entry.tile,
      row: toRow,
      col: toCol,
      designatedLetter: entry.designatedLetter || null,
      originSlot: entry.originSlot,
    });
    state.selected = null;
    clearFeedback();
    renderAll();
    return true;
  }

  function returnBoardTileToRack(row, col, targetSlotIndex = null) {
    if (!isMyTurn()) return false;
    const stagedIdx = getStagedIndexAt(row, col);
    if (stagedIdx === -1) return false;

    const [entry] = state.stagedTiles.splice(stagedIdx, 1);
    const preferredSlot =
      typeof targetSlotIndex === 'number' ? targetSlotIndex : entry.originSlot;
    insertTileIntoRack(entry.tile, preferredSlot);

    state.selected = null;
    clearFeedback();
    renderAll();
    return true;
  }

  function moveRackTileToSlot(tileId, targetSlotIndex) {
    if (!isMyTurn()) return false;
    if (targetSlotIndex < 0 || targetSlotIndex >= RACK_SIZE) return false;
    const fromIdx = findRackSlotIndex(tileId);
    if (fromIdx === -1 || fromIdx === targetSlotIndex) return false;

    const temp = state.rackSlots[targetSlotIndex];
    state.rackSlots[targetSlotIndex] = state.rackSlots[fromIdx];
    state.rackSlots[fromIdx] = temp;
    state.selected = null;
    renderAll();
    return true;
  }

  function reorderRackTile(draggedTileId, targetSlotIndex) {
    if (!isMyTurn()) return;
    if (targetSlotIndex < 0 || targetSlotIndex >= RACK_SIZE) return;
    const fromIdx = findRackSlotIndex(draggedTileId);
    if (fromIdx === -1 || fromIdx === targetSlotIndex) return;

    const moved = state.rackSlots[fromIdx];
    if (state.rackSlots[targetSlotIndex] === null) {
      state.rackSlots[targetSlotIndex] = moved;
      state.rackSlots[fromIdx] = null;
    } else if (fromIdx < targetSlotIndex) {
      for (let i = fromIdx; i < targetSlotIndex; i += 1) {
        state.rackSlots[i] = state.rackSlots[i + 1];
      }
      state.rackSlots[targetSlotIndex] = moved;
    } else {
      for (let i = fromIdx; i > targetSlotIndex; i -= 1) {
        state.rackSlots[i] = state.rackSlots[i - 1];
      }
      state.rackSlots[targetSlotIndex] = moved;
    }

    state.selected = null;
    renderAll();
  }

  function undoLastPlacement() {
    if (!isMyTurn()) return;
    const last = state.stagedTiles.pop();
    if (!last) return;

    insertTileIntoRack(last.tile, last.originSlot);
    state.selected = null;
    clearFeedback();
    renderAll();
  }

  function recallAllTiles() {
    if (!isMyTurn() || state.stagedTiles.length === 0) return;

    returnStagedTilesToRack();
    clearFeedback();
    renderAll();
  }

  function shuffleRack() {
    if (!isMyTurn()) return;
    const tiles = getRackTiles();
    if (tiles.length < 2) return;

    for (let i = tiles.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
    }

    state.rackSlots = Array(RACK_SIZE).fill(null);
    for (let i = 0; i < tiles.length; i += 1) {
      state.rackSlots[i] = tiles[i];
    }

    state.selected = null;
    renderAll();
  }

  function submitPlayWord() {
    if (!isMyTurn()) return;
    if (state.stagedTiles.length === 0) {
      const msg = 'Place tiles on the board before playing a word.';
      setFeedback('error', msg);
      showToast('error', msg, '', 4000);
      updateControls();
      return;
    }

    const unassignedBlank = state.stagedTiles.find(
      (entry) => (entry.tile.isBlank || entry.tile.letter === ' ') && !entry.designatedLetter
    );
    if (unassignedBlank) {
      openBlankModal(unassignedBlank.tile.id);
      return;
    }

    if (!socket || socket.readyState !== WebSocket.OPEN) {
      const msg = 'Not connected to the server.';
      setFeedback('error', msg);
      showToast('error', msg, '', 4000);
      updateControls();
      return;
    }

    state.submitting = true;
    state.selected = null;
    clearFeedback();
    updateControls();

    socket.send(
      JSON.stringify({
        type: 'submit_move',
        placements: state.stagedTiles.map(({ tile, row, col, designatedLetter }) => ({
          tileId: tile.id,
          row,
          col,
          ...(designatedLetter ? { designatedLetter } : {}),
        })),
      })
    );
  }

  function submitPassTurn() {
    if (!isMyTurn()) return;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      setFeedback('error', 'Not connected to the server.');
      updateControls();
      return;
    }

    // Recall any unsubmitted staged tiles back to the rack before passing
    returnStagedTilesToRack();

    state.submitting = true;
    state.selected = null;
    clearFeedback();
    renderAll();

    socket.send(JSON.stringify({ type: 'pass_turn' }));
  }

  // --- Rendering Helpers ---
  function createStarSvg() {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('star-icon');

    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute(
      'd',
      'M12 2.4l2.76 5.6 6.18.9-4.47 4.35 1.06 6.15L12 16.5l-5.53 2.9 1.06-6.15L3.06 8.9l6.18-.9L12 2.4z'
    );
    svg.appendChild(path);
    return svg;
  }

  function isLastMoveCoord(row, col) {
    if (!state.lastMove || state.lastMove.type !== 'play' || !Array.isArray(state.lastMove.coords)) {
      return false;
    }
    return state.lastMove.coords.some((c) => c.row === row && c.col === col);
  }

  function createTileElement(
    tile,
    source,
    coords = null,
    locked = false,
    designatedLetter = null,
    slotIndex = null
  ) {
    const canInteract = !locked && isMyTurn();
    const isBlank = Boolean(tile.isBlank || tile.letter === ' ');
    const displayLetter = isBlank
      ? designatedLetter || (tile.letter && tile.letter !== ' ' ? tile.letter : '')
      : tile.letter;

    const el = document.createElement('div');
    el.className = 'tile';
    el.draggable = canInteract;
    el.tabIndex = canInteract ? 0 : -1;
    el.dataset.tileId = tile.id;
    el.dataset.source = source;
    if (typeof slotIndex === 'number') {
      el.dataset.slotIndex = String(slotIndex);
    }
    el.setAttribute('role', locked ? 'img' : 'button');
    el.setAttribute(
      'aria-label',
      `${formatTileLabel(tile, designatedLetter)}, ${isBlank ? 0 : tile.points} points${
        locked ? ', locked on board' : source === 'board' ? ', tap to return to rack' : ''
      }`
    );

    if (isBlank) {
      el.classList.add('is-blank');
      if (displayLetter) {
        el.classList.add('has-designated-letter');
      }
    }

    if (source === 'board') {
      if (locked) {
        el.classList.add('is-locked');
        if (coords && isLastMoveCoord(coords.row, coords.col)) {
          el.classList.add('is-last-move');
        }
      } else {
        el.classList.add('is-staged');
      }
    }

    const isSelected = Boolean(canInteract && state.selected && state.selected.tileId === tile.id);
    if (isSelected) {
      el.classList.add('is-selected');
    }
    if (!locked) {
      el.setAttribute('aria-pressed', String(isSelected));
    }

    const letterSpan = document.createElement('span');
    letterSpan.className = 'tile-letter';
    letterSpan.textContent = displayLetter;

    const pointsSpan = document.createElement('span');
    pointsSpan.className = 'tile-points';
    pointsSpan.textContent = isBlank ? (displayLetter ? '0' : '') : String(tile.points);

    el.appendChild(letterSpan);
    el.appendChild(pointsSpan);

    if (!canInteract) {
      return el;
    }

    // Tap / Click interaction:
    // - Rack tile: select it, deselect if already selected, or switch selection when tapping another tile
    // - Staged board tile: immediately return it to the rack
    const handleTileActivate = (event) => {
      event.stopPropagation();
      if (!isMyTurn()) return;

      if (source === 'rack') {
        if (state.selected && state.selected.tileId === tile.id) {
          state.selected = null;
        } else {
          state.selected = {
            source: 'rack',
            tileId: tile.id,
            slotIndex: typeof slotIndex === 'number' ? slotIndex : findRackSlotIndex(tile.id),
          };
        }
        renderAll();
      } else if (source === 'board' && coords) {
        returnBoardTileToRack(coords.row, coords.col);
      }
    };

    el.addEventListener('click', handleTileActivate);
    el.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        handleTileActivate(event);
      }
    });

    // Desktop Drag-and-Drop events
    el.addEventListener('dragstart', (event) => {
      if (!isMyTurn()) {
        event.preventDefault();
        return;
      }
      const payload = {
        source,
        tileId: tile.id,
        row: coords ? coords.row : null,
        col: coords ? coords.col : null,
      };
      state.dragPayload = payload;
      state.selected = null;
      el.classList.add('is-dragging');

      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', JSON.stringify(payload));
      }
    });

    el.addEventListener('dragend', () => {
      state.dragPayload = null;
      el.classList.remove('is-dragging');
      clearDragOverHighlights();
    });

    return el;
  }

  function clearDragOverHighlights() {
    boardEl.querySelectorAll('.drag-over').forEach((node) => node.classList.remove('drag-over'));
    rackEl.querySelectorAll('.drag-over').forEach((node) => node.classList.remove('drag-over'));
    rackEl.classList.remove('drag-over');
  }

  function renderScoreboard() {
    const p1 = state.players[0] || { seat: 1, name: 'Player 1', score: 0, connected: false };
    const p2 = state.players[1] || { seat: 2, name: 'Player 2', score: 0, connected: false };

    const p1Role =
      state.seat === 1 ? ' (You)' : p1.connected ? ' (Opp)' : ' (…)';
    const p2Role =
      state.seat === 2 ? ' (You)' : p2.connected ? ' (Opp)' : ' (…)';
    const p1RoleFull =
      state.seat === 1 ? ' (You)' : p1.connected ? ' (Opponent)' : ' (Waiting…)';
    const p2RoleFull =
      state.seat === 2 ? ' (You)' : p2.connected ? ' (Opponent)' : ' (Waiting…)';

    player1NameEl.innerHTML =
      `<span class="btn-label-extra">Player 1${p1RoleFull}</span><span class="mobile-only-label">P1${p1Role}</span>`;
    player2NameEl.innerHTML =
      `<span class="btn-label-extra">Player 2${p2RoleFull}</span><span class="mobile-only-label">P2${p2Role}</span>`;
    player1ScoreEl.textContent = String(p1.score || 0);
    player2ScoreEl.textContent = String(p2.score || 0);

    const p1Active = state.status === 'playing' && state.started && state.turnIndex === 0;
    const p2Active = state.status === 'playing' && state.started && state.turnIndex === 1;

    player1CardEl.classList.toggle('is-active-turn', p1Active);
    player2CardEl.classList.toggle('is-active-turn', p2Active);
    player1CardEl.classList.toggle('is-waiting', !p1.connected);
    player2CardEl.classList.toggle('is-waiting', !p2.connected);

    player1TurnBadgeEl.hidden = !p1Active;
    player2TurnBadgeEl.hidden = !p2Active;
    player1TurnBadgeEl.textContent = 'Turn';
    player2TurnBadgeEl.textContent = 'Turn';

    const bagLabel = `Bag: ${state.bagCount} tile${state.bagCount === 1 ? '' : 's'} left`;
    bagCountEl.setAttribute('aria-label', bagLabel);
    bagCountEl.innerHTML =
      `<span class="bag-label-extra">Bag: </span>${state.bagCount}<span class="bag-label-extra"> tile${state.bagCount === 1 ? '' : 's'} left</span>`;
  }

  function renderBoard() {
    boardEl.innerHTML = '';
    const fragment = document.createDocumentFragment();
    const myTurn = isMyTurn();
    const hasSelection = myTurn && state.selected !== null;

    for (let r = 0; r < BOARD_SIZE; r += 1) {
      for (let c = 0; c < BOARD_SIZE; c += 1) {
        const cell = document.createElement('div');
        cell.className = 'board-cell';
        cell.dataset.row = String(r);
        cell.dataset.col = String(c);
        cell.setAttribute('role', 'gridcell');

        const bonus = bonusGrid[r][c];
        if (bonus) {
          cell.classList.add(`bonus-${bonus}`);
        }

        const entry = getBoardTileAt(r, c);
        const coordLabel = `Row ${r + 1}, Column ${c + 1}`;
        const bonusAria = bonus ? `, ${BONUS_META[bonus].aria}` : '';

        if (entry) {
          const tileLabel = entry.tile.isBlank
            ? entry.designatedLetter || (entry.tile.letter !== ' ' ? entry.tile.letter : 'blank')
            : entry.tile.letter;
          cell.setAttribute(
            'aria-label',
            `${coordLabel}${bonusAria}, tile ${tileLabel}${entry.locked ? ' (locked)' : ''}`
          );
          cell.appendChild(
            createTileElement(
              entry.tile,
              'board',
              { row: r, col: c },
              entry.locked,
              entry.designatedLetter
            )
          );
        } else {
          cell.classList.add('is-empty');
          if (hasSelection) {
            cell.classList.add('can-accept');
          }
          cell.setAttribute('aria-label', `${coordLabel}${bonusAria}, empty`);

          if (bonus === 'star') {
            cell.appendChild(createStarSvg());
          } else if (bonus) {
            const label = document.createElement('span');
            label.className = 'bonus-label';

            const fullSpan = document.createElement('span');
            fullSpan.className = 'bonus-label-full';
            fullSpan.innerHTML = BONUS_META[bonus].full.join('<br />');

            const shortSpan = document.createElement('span');
            shortSpan.className = 'bonus-label-short';
            shortSpan.textContent = BONUS_META[bonus].short;

            label.appendChild(fullSpan);
            label.appendChild(shortSpan);
            cell.appendChild(label);
          }

          // Tap / Click empty square to place selected tile
          cell.addEventListener('click', () => {
            if (!isMyTurn() || !state.selected) return;
            if (state.selected.source === 'rack') {
              placeTileFromRack(state.selected.tileId, r, c);
            }
          });

          // Desktop drop target for dragging onto empty board square
          cell.addEventListener('dragover', (event) => {
            if (!isMyTurn() || !state.dragPayload) return;
            event.preventDefault();
            if (event.dataTransfer) {
              event.dataTransfer.dropEffect = 'move';
            }
          });

          cell.addEventListener('dragenter', (event) => {
            if (!isMyTurn() || !state.dragPayload) return;
            event.preventDefault();
            cell.classList.add('drag-over');
          });

          cell.addEventListener('dragleave', () => {
            cell.classList.remove('drag-over');
          });

          cell.addEventListener('drop', (event) => {
            event.preventDefault();
            cell.classList.remove('drag-over');
            if (!isMyTurn()) return;

            let payload = state.dragPayload;
            if (!payload && event.dataTransfer) {
              try {
                payload = JSON.parse(event.dataTransfer.getData('text/plain'));
              } catch {
                return;
              }
            }
            if (!payload) return;

            if (payload.source === 'rack') {
              placeTileFromRack(payload.tileId, r, c);
            } else if (payload.source === 'board') {
              moveTileOnBoard(payload.row, payload.col, r, c);
            }
          });
        }

        fragment.appendChild(cell);
      }
    }

    boardEl.appendChild(fragment);
  }

  function renderRack() {
    rackEl.innerHTML = '';
    const myTurn = isMyTurn();
    const rackTiles = getRackTiles();
    const hasRackSelection = Boolean(
      myTurn && state.selected && state.selected.source === 'rack'
    );

    rackWrapperEl.classList.toggle('is-disabled', !myTurn);
    rackWrapperEl.classList.toggle('has-selection', hasRackSelection);
    rackEl.setAttribute('aria-disabled', String(!myTurn));

    if (!state.started) {
      const emptyMsg = document.createElement('span');
      emptyMsg.className = 'rack-empty-message';
      emptyMsg.textContent =
        state.status === 'full'
          ? 'Room is full — open a new link to start a game'
          : 'Waiting for Player 2 to join and deal tiles…';
      rackEl.appendChild(emptyMsg);
      return;
    }

    if (rackTiles.length === 0) {
      const emptyMsg = document.createElement('span');
      emptyMsg.className = 'rack-empty-message';
      emptyMsg.textContent =
        state.stagedTiles.length > 0
          ? 'All tiles placed — tap Play or Recall'
          : 'No tiles remaining in rack';
      rackEl.appendChild(emptyMsg);
      return;
    }

    const fragment = document.createDocumentFragment();
    for (let slotIndex = 0; slotIndex < RACK_SIZE; slotIndex += 1) {
      const tile = state.rackSlots[slotIndex];
      const slotEl = document.createElement('div');
      slotEl.className = 'rack-slot';
      slotEl.dataset.slotIndex = String(slotIndex);
      slotEl.setAttribute('role', 'listitem');

      if (tile) {
        slotEl.appendChild(createTileElement(tile, 'rack', null, false, null, slotIndex));

        // When another rack tile is selected, provide an explicit slot swap target on the wooden ledge
        if (hasRackSelection && state.selected.tileId !== tile.id) {
          const swapBtn = document.createElement('button');
          swapBtn.type = 'button';
          swapBtn.className = 'rack-slot-swap';
          swapBtn.textContent = '⇄';
          swapBtn.title = `Swap selected tile into slot ${slotIndex + 1}`;
          swapBtn.setAttribute(
            'aria-label',
            `Swap selected tile into slot ${slotIndex + 1}`
          );
          swapBtn.addEventListener('click', (event) => {
            event.stopPropagation();
            if (isMyTurn() && state.selected && state.selected.source === 'rack') {
              moveRackTileToSlot(state.selected.tileId, slotIndex);
            }
          });
          slotEl.appendChild(swapBtn);
        }
      } else {
        slotEl.classList.add('is-empty');
        if (hasRackSelection) {
          slotEl.classList.add('can-accept');
          slotEl.tabIndex = 0;
          slotEl.setAttribute('role', 'button');
          slotEl.setAttribute('aria-label', `Move selected tile to rack slot ${slotIndex + 1}`);
        } else {
          slotEl.setAttribute('aria-label', `Empty rack slot ${slotIndex + 1}`);
        }

        const handleEmptySlotActivate = (event) => {
          event.stopPropagation();
          if (isMyTurn() && state.selected && state.selected.source === 'rack') {
            moveRackTileToSlot(state.selected.tileId, slotIndex);
          }
        };

        slotEl.addEventListener('click', handleEmptySlotActivate);
        slotEl.addEventListener('keydown', (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            handleEmptySlotActivate(event);
          }
        });
      }

      // Desktop drag-and-drop onto any rack slot (reorders rack tiles or returns board tiles to slot)
      slotEl.addEventListener('dragover', (event) => {
        if (isMyTurn() && state.dragPayload) {
          event.preventDefault();
          slotEl.classList.add('drag-over');
        }
      });

      slotEl.addEventListener('dragleave', (event) => {
        if (!slotEl.contains(event.relatedTarget)) {
          slotEl.classList.remove('drag-over');
        }
      });

      slotEl.addEventListener('drop', (event) => {
        slotEl.classList.remove('drag-over');
        if (!isMyTurn() || !state.dragPayload) return;
        event.preventDefault();
        event.stopPropagation();

        if (state.dragPayload.source === 'rack') {
          reorderRackTile(state.dragPayload.tileId, slotIndex);
        } else if (state.dragPayload.source === 'board') {
          returnBoardTileToRack(state.dragPayload.row, state.dragPayload.col, slotIndex);
        }
      });

      fragment.appendChild(slotEl);
    }

    rackEl.appendChild(fragment);
  }

  function updateControls() {
    const myTurn = isMyTurn();
    const placedCount = state.stagedTiles.length;
    const rackCount = getRackTiles().length;
    const bagTooLowForSwap = state.bagCount < MIN_BAG_FOR_SWAP;
    const hasStagedTiles = placedCount > 0;
    const canSwapAction = myTurn && !bagTooLowForSwap && (rackCount > 0 || hasStagedTiles);

    shuffleBtn.disabled = !myTurn || rackCount < 2;
    undoBtn.disabled = !myTurn || placedCount === 0;
    recallBtn.disabled = !myTurn || placedCount === 0;
    passBtn.disabled = !myTurn;
    playWordBtn.disabled = !myTurn || placedCount === 0;

    if (swapBtn) {
      swapBtn.disabled = !canSwapAction;
      swapBtn.classList.toggle('is-blocked', canSwapAction && hasStagedTiles);

      let swapTooltip;
      if (bagTooLowForSwap) {
        swapTooltip = 'Bag has fewer than 7 tiles';
      } else if (canSwapAction && hasStagedTiles) {
        swapTooltip = 'Recall tiles to your rack before swapping';
      } else if (myTurn) {
        swapTooltip = 'Swap 1 to 7 tiles with the bag';
      } else {
        swapTooltip = 'Wait for your turn to swap tiles';
      }

      swapBtn.title = swapTooltip;
      if (swapBtnWrap) {
        swapBtnWrap.title = swapTooltip;
      }
      swapBtn.setAttribute(
        'aria-label',
        bagTooLowForSwap || (canSwapAction && hasStagedTiles)
          ? `Swap tiles — ${swapTooltip}`
          : 'Swap tiles'
      );
    }

    interactionHintEl.classList.remove('is-error', 'is-success');

    if (state.feedback) {
      interactionHintEl.textContent = state.feedback.text;
      interactionHintEl.classList.add(
        state.feedback.kind === 'error' ? 'is-error' : 'is-success'
      );
      return;
    }

    if (state.status === 'full') {
      interactionHintEl.textContent = 'This room already has 2 players.';
      interactionHintEl.classList.add('is-error');
    } else if (!state.started) {
      interactionHintEl.textContent =
        'Share the invite link so Player 2 can join and deal tiles';
    } else if (state.status !== 'playing') {
      interactionHintEl.textContent = 'Waiting for your opponent to reconnect…';
    } else if (!myTurn) {
      const activePlayer = state.players[state.turnIndex];
      const activeName = activePlayer ? activePlayer.name : 'Opponent';
      interactionHintEl.textContent = `${activeName} is taking their turn — your rack unlocks next`;
    } else if (state.selected && state.selected.source === 'rack') {
      const slotIdx = findRackSlotIndex(state.selected.tileId);
      const tile = slotIdx !== -1 ? state.rackSlots[slotIdx] : null;
      interactionHintEl.textContent = tile
        ? `Selected ${formatTileLabel(tile)} — tap a board square to place or slot to move`
        : 'Tap any open square to place your tile';
    } else if (placedCount > 0) {
      interactionHintEl.textContent = `${placedCount} tile${placedCount === 1 ? '' : 's'} placed — tap placed tiles to return, or Play`;
    } else {
      interactionHintEl.textContent =
        'Your turn: tap or drag tiles onto the board, then tap Play';
    }
  }

  function renderAll() {
    renderScoreboard();
    renderBoard();
    renderRack();
    updateControls();
    if (state.swapModalOpen) {
      renderSwapModal();
    }
  }

  // --- Rack Drop Fallback Handlers ---
  rackEl.addEventListener('dragover', (event) => {
    if (isMyTurn() && state.dragPayload && state.dragPayload.source === 'board') {
      event.preventDefault();
      rackEl.classList.add('drag-over');
    }
  });

  rackEl.addEventListener('dragleave', (event) => {
    if (!rackEl.contains(event.relatedTarget)) {
      rackEl.classList.remove('drag-over');
    }
  });

  rackEl.addEventListener('drop', (event) => {
    rackEl.classList.remove('drag-over');
    if (isMyTurn() && state.dragPayload && state.dragPayload.source === 'board') {
      event.preventDefault();
      returnBoardTileToRack(state.dragPayload.row, state.dragPayload.col);
    }
  });

  // --- Button & Keyboard Handlers ---
  shuffleBtn.addEventListener('click', shuffleRack);
  undoBtn.addEventListener('click', undoLastPlacement);
  recallBtn.addEventListener('click', recallAllTiles);
  if (swapBtn) {
    swapBtn.addEventListener('click', openSwapModal);
  }
  passBtn.addEventListener('click', submitPassTurn);
  playWordBtn.addEventListener('click', submitPlayWord);

  if (toastCloseBtn) {
    toastCloseBtn.addEventListener('click', hideToast);
  }

  if (blankModalCancelBtn) {
    blankModalCancelBtn.addEventListener('click', () => closeBlankModal(true));
  }

  if (blankModalEl) {
    blankModalEl.addEventListener('click', (event) => {
      if (event.target === blankModalEl) {
        closeBlankModal(true);
      }
    });
  }

  if (swapSelectAllBtn) {
    swapSelectAllBtn.addEventListener('click', toggleSelectAllSwapTiles);
  }

  if (swapModalCancelBtn) {
    swapModalCancelBtn.addEventListener('click', () => {
      closeSwapModal();
      renderAll();
    });
  }

  if (swapModalConfirmBtn) {
    swapModalConfirmBtn.addEventListener('click', submitSwapTiles);
  }

  if (swapModalEl) {
    swapModalEl.addEventListener('click', (event) => {
      if (event.target === swapModalEl) {
        closeSwapModal();
        renderAll();
      }
    });
  }

  copyRoomBtn.addEventListener('click', async () => {
    const inviteUrl = window.location.href;
    try {
      await navigator.clipboard.writeText(inviteUrl);
    } catch {
      const temp = document.createElement('input');
      temp.value = inviteUrl;
      document.body.appendChild(temp);
      temp.select();
      document.execCommand('copy');
      document.body.removeChild(temp);
    }
    const originalHtml = copyRoomBtn.innerHTML;
    copyRoomBtn.textContent = 'Copied!';
    setTimeout(() => {
      copyRoomBtn.innerHTML = originalHtml;
    }, 1500);
  });

  document.addEventListener('keydown', (event) => {
    if (state.pendingBlankTileId) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeBlankModal(true);
      } else if (/^[a-zA-Z]$/.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        chooseBlankLetter(event.key.toUpperCase());
      }
      return;
    }

    if (state.swapModalOpen) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeSwapModal();
        renderAll();
      }
      return;
    }

    if (event.key === 'Escape' && state.selected) {
      state.selected = null;
      renderAll();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      if (isMyTurn() && state.stagedTiles.length > 0) {
        event.preventDefault();
        undoLastPlacement();
      }
    }
  });

  // Register PWA Service Worker for instant standalone launches
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch((err) => {
        console.warn('Service worker registration failed:', err);
      });
    });
  }

  // Initialize UI & WebSocket
  initBlankLetterGrid();
  renderAll();
  connectWebSocket();
})();
