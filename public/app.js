(() => {
  const BOARD_SIZE = 15;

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
  const passBtn = document.getElementById('pass-btn');
  const playWordBtn = document.getElementById('play-word-btn');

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
    rack: [], // Remaining unplaced tiles in player's hand
    stagedTiles: [], // Array of { tile, row, col } placed during the current turn
    selected: null, // { source: 'rack' | 'board', tileId, row?, col? }
    dragPayload: null,
    submitting: false,
    feedback: null, // { kind: 'error' | 'success', text: string }
  };

  let socket = null;
  let reconnectTimer = null;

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

  function formatTileLabel(tile) {
    if (tile.isBlank || tile.letter === ' ') {
      return 'Blank tile';
    }
    return `Tile "${tile.letter}"`;
  }

  function getStagedIndexAt(row, col) {
    return state.stagedTiles.findIndex((entry) => entry.row === row && entry.col === col);
  }

  function getBoardTileAt(row, col) {
    const locked = state.committedBoard[row][col];
    if (locked) {
      return { tile: locked, locked: true };
    }
    const stagedIdx = getStagedIndexAt(row, col);
    if (stagedIdx !== -1) {
      return { tile: state.stagedTiles[stagedIdx].tile, locked: false };
    }
    return null;
  }

  function syncRackFromServer(serverRack, moveCountChanged) {
    const incoming = Array.isArray(serverRack) ? serverRack : [];

    // Clear staged placements whenever a move/pass occurred or it's not our turn
    if (moveCountChanged || state.turnIndex !== state.seat - 1 || state.status !== 'playing') {
      state.stagedTiles = [];
      state.selected = null;
    }

    const incomingById = new Map(incoming.map((t) => [t.id, t]));

    // Keep only staged tiles that still belong to the server rack and sit on open squares
    state.stagedTiles = state.stagedTiles.filter(
      (entry) =>
        incomingById.has(entry.tile.id) && state.committedBoard[entry.row][entry.col] === null
    );
    const stagedIds = new Set(state.stagedTiles.map((entry) => entry.tile.id));

    // Preserve local rack ordering for existing tiles, then append newly drawn tiles
    const preserved = [];
    const seen = new Set();
    for (const oldTile of state.rack) {
      if (incomingById.has(oldTile.id) && !stagedIds.has(oldTile.id) && !seen.has(oldTile.id)) {
        preserved.push(incomingById.get(oldTile.id));
        seen.add(oldTile.id);
      }
    }
    for (const tile of incoming) {
      if (!stagedIds.has(tile.id) && !seen.has(tile.id)) {
        preserved.push(tile);
        seen.add(tile.id);
      }
    }

    state.rack = preserved;
  }

  function applyRoomState(msg) {
    const previousMoveCount = state.moveCount;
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
        const actor =
          state.lastMove.seat === state.seat ? 'You' : state.lastMove.playerName;
        const wordSummary =
          Array.isArray(state.lastMove.words) && state.lastMove.words.length > 0
            ? ` "${state.lastMove.words.join(', ')}"`
            : '';
        setFeedback('success', `${actor} played${wordSummary} (+${state.lastMove.scoreDelta} pts)`);
      } else if (state.lastMove.type === 'pass') {
        const actor =
          state.lastMove.seat === state.seat ? 'You' : state.lastMove.playerName;
        setFeedback('success', `${actor} passed the turn.`);
      }
    } else if (state.feedback && state.feedback.kind === 'error') {
      // Clear stale error once room transitions state
      clearFeedback();
    }

    updateBannerStatus();
    renderAll();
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
      setConnectionStatus('ready', 'Your turn · Play a word or pass');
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
        setFeedback('error', msg.message || 'Invalid move.');
        renderAll();
      } else if (msg.type === 'room_full') {
        state.status = 'full';
        state.submitting = false;
        setFeedback('error', msg.message || 'This room already has 2 players.');
        updateBannerStatus();
        renderAll();
      }
    });

    socket.addEventListener('close', () => {
      state.submitting = false;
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

  // --- Tile Movement Logic (Staged Tiles Only) ---
  function findRackIndex(tileId) {
    return state.rack.findIndex((t) => t.id === tileId);
  }

  function placeTileFromRack(tileId, row, col) {
    if (!isMyTurn()) return false;
    if (getBoardTileAt(row, col) !== null) return false;

    const rackIdx = findRackIndex(tileId);
    if (rackIdx === -1) return false;

    const [tile] = state.rack.splice(rackIdx, 1);
    state.stagedTiles.push({ tile, row, col });
    state.selected = null;
    clearFeedback();
    renderAll();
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
    state.stagedTiles.push({ tile: entry.tile, row: toRow, col: toCol });
    state.selected = null;
    clearFeedback();
    renderAll();
    return true;
  }

  function returnBoardTileToRack(row, col, targetRackIndex = null) {
    if (!isMyTurn()) return false;
    const stagedIdx = getStagedIndexAt(row, col);
    if (stagedIdx === -1) return false;

    const [entry] = state.stagedTiles.splice(stagedIdx, 1);

    if (
      targetRackIndex !== null &&
      targetRackIndex >= 0 &&
      targetRackIndex <= state.rack.length
    ) {
      state.rack.splice(targetRackIndex, 0, entry.tile);
    } else {
      state.rack.push(entry.tile);
    }

    state.selected = null;
    clearFeedback();
    renderAll();
    return true;
  }

  function reorderRackTile(draggedTileId, targetTileId) {
    if (!isMyTurn()) return;
    if (draggedTileId === targetTileId) return;
    const fromIdx = findRackIndex(draggedTileId);
    const toIdx = findRackIndex(targetTileId);
    if (fromIdx === -1 || toIdx === -1) return;

    const [moved] = state.rack.splice(fromIdx, 1);
    state.rack.splice(toIdx, 0, moved);
    state.selected = null;
    renderRack();
  }

  function undoLastPlacement() {
    if (!isMyTurn()) return;
    const last = state.stagedTiles.pop();
    if (!last) return;

    state.rack.push(last.tile);
    state.selected = null;
    clearFeedback();
    renderAll();
  }

  function recallAllTiles() {
    if (!isMyTurn() || state.stagedTiles.length === 0) return;

    while (state.stagedTiles.length > 0) {
      const entry = state.stagedTiles.pop();
      state.rack.push(entry.tile);
    }

    state.selected = null;
    clearFeedback();
    renderAll();
  }

  function shuffleRack() {
    if (!isMyTurn()) return;
    for (let i = state.rack.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [state.rack[i], state.rack[j]] = [state.rack[j], state.rack[i]];
    }
    state.selected = null;
    renderRack();
    updateControls();
  }

  function submitPlayWord() {
    if (!isMyTurn()) return;
    if (state.stagedTiles.length === 0) {
      setFeedback('error', 'Place tiles on the board before playing a word.');
      updateControls();
      return;
    }
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      setFeedback('error', 'Not connected to the server.');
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
        placements: state.stagedTiles.map(({ tile, row, col }) => ({
          tileId: tile.id,
          row,
          col,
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
    while (state.stagedTiles.length > 0) {
      const entry = state.stagedTiles.pop();
      state.rack.push(entry.tile);
    }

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

  function createTileElement(tile, source, coords = null, locked = false) {
    const canInteract = !locked && isMyTurn();
    const isBlank = Boolean(tile.isBlank || tile.letter === ' ');

    const el = document.createElement('div');
    el.className = 'tile';
    el.draggable = canInteract;
    el.tabIndex = canInteract ? 0 : -1;
    el.dataset.tileId = tile.id;
    el.dataset.source = source;
    el.setAttribute('role', locked ? 'img' : 'button');
    el.setAttribute(
      'aria-label',
      `${formatTileLabel(tile)}, ${tile.points} points${locked ? ', locked on board' : ''}`
    );

    if (isBlank) {
      el.classList.add('is-blank');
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

    if (canInteract && state.selected && state.selected.tileId === tile.id) {
      el.classList.add('is-selected');
    }

    const letterSpan = document.createElement('span');
    letterSpan.className = 'tile-letter';
    letterSpan.textContent = isBlank ? '' : tile.letter;

    const pointsSpan = document.createElement('span');
    pointsSpan.className = 'tile-points';
    pointsSpan.textContent = isBlank ? '' : String(tile.points);

    el.appendChild(letterSpan);
    el.appendChild(pointsSpan);

    if (!canInteract) {
      return el;
    }

    // Click-to-select & return logic
    el.addEventListener('click', (event) => {
      event.stopPropagation();
      if (!isMyTurn()) return;

      if (source === 'rack') {
        if (state.selected && state.selected.tileId === tile.id) {
          state.selected = null;
        } else {
          state.selected = { source: 'rack', tileId: tile.id };
        }
        renderAll();
      } else if (source === 'board' && coords) {
        if (
          state.selected &&
          state.selected.source === 'board' &&
          state.selected.tileId === tile.id
        ) {
          returnBoardTileToRack(coords.row, coords.col);
        } else {
          state.selected = {
            source: 'board',
            tileId: tile.id,
            row: coords.row,
            col: coords.col,
          };
          renderAll();
        }
      }
    });

    // Drag events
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

    // Allow reordering tiles directly on the rack via drag-and-drop
    if (source === 'rack') {
      el.addEventListener('dragover', (event) => {
        if (isMyTurn() && state.dragPayload && state.dragPayload.source === 'rack') {
          event.preventDefault();
        }
      });

      el.addEventListener('drop', (event) => {
        if (!isMyTurn() || !state.dragPayload) return;
        if (state.dragPayload.source === 'rack') {
          event.preventDefault();
          event.stopPropagation();
          reorderRackTile(state.dragPayload.tileId, tile.id);
        } else if (state.dragPayload.source === 'board') {
          event.preventDefault();
          event.stopPropagation();
          const targetIdx = findRackIndex(tile.id);
          returnBoardTileToRack(state.dragPayload.row, state.dragPayload.col, targetIdx);
        }
      });
    }

    return el;
  }

  function clearDragOverHighlights() {
    boardEl.querySelectorAll('.drag-over').forEach((node) => node.classList.remove('drag-over'));
    rackEl.classList.remove('drag-over');
  }

  function renderScoreboard() {
    const p1 = state.players[0] || { seat: 1, name: 'Player 1', score: 0, connected: false };
    const p2 = state.players[1] || { seat: 2, name: 'Player 2', score: 0, connected: false };

    const p1Role =
      state.seat === 1 ? ' (You)' : p1.connected ? ' (Opponent)' : ' (Waiting…)';
    const p2Role =
      state.seat === 2 ? ' (You)' : p2.connected ? ' (Opponent)' : ' (Waiting…)';

    player1NameEl.textContent = `Player 1${p1Role}`;
    player2NameEl.textContent = `Player 2${p2Role}`;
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

    bagCountEl.textContent = `Bag: ${state.bagCount} tile${state.bagCount === 1 ? '' : 's'} left`;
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
          const tileLabel = entry.tile.isBlank ? 'blank' : entry.tile.letter;
          cell.setAttribute(
            'aria-label',
            `${coordLabel}${bonusAria}, tile ${tileLabel}${entry.locked ? ' (locked)' : ''}`
          );
          cell.appendChild(
            createTileElement(entry.tile, 'board', { row: r, col: c }, entry.locked)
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

          // Click empty square to place selected tile
          cell.addEventListener('click', () => {
            if (!isMyTurn() || !state.selected) return;
            if (state.selected.source === 'rack') {
              placeTileFromRack(state.selected.tileId, r, c);
            } else if (state.selected.source === 'board') {
              moveTileOnBoard(state.selected.row, state.selected.col, r, c);
            }
          });

          // Drop target for dragging onto empty board square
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

    rackWrapperEl.classList.toggle('is-disabled', !myTurn);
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

    if (state.rack.length === 0) {
      const emptyMsg = document.createElement('span');
      emptyMsg.className = 'rack-empty-message';
      emptyMsg.textContent =
        state.stagedTiles.length > 0
          ? 'All tiles placed — click Play Word or Recall All'
          : 'No tiles remaining in rack';
      rackEl.appendChild(emptyMsg);
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const tile of state.rack) {
      fragment.appendChild(createTileElement(tile, 'rack', null, false));
    }
    rackEl.appendChild(fragment);
  }

  function updateControls() {
    const myTurn = isMyTurn();
    const placedCount = state.stagedTiles.length;

    shuffleBtn.disabled = !myTurn || state.rack.length < 2;
    undoBtn.disabled = !myTurn || placedCount === 0;
    recallBtn.disabled = !myTurn || placedCount === 0;
    passBtn.disabled = !myTurn;
    playWordBtn.disabled = !myTurn || placedCount === 0;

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
      const tile = state.rack.find((t) => t.id === state.selected.tileId);
      interactionHintEl.textContent = tile
        ? `Selected ${formatTileLabel(tile)} — click any open square on the board to place it`
        : 'Click any open square to place your tile';
    } else if (state.selected && state.selected.source === 'board') {
      interactionHintEl.textContent =
        'Click an open square to move this tile, or click it again to return to rack';
    } else if (placedCount > 0) {
      interactionHintEl.textContent = `${placedCount} tile${placedCount === 1 ? '' : 's'} placed — click Play Word to submit`;
    } else {
      interactionHintEl.textContent =
        'Your turn: drag or click tiles onto the board, then click Play Word';
    }
  }

  function renderAll() {
    renderScoreboard();
    renderBoard();
    renderRack();
    updateControls();
  }

  // --- Rack Drop & Click-to-Return Handlers ---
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

  rackEl.addEventListener('click', () => {
    if (isMyTurn() && state.selected && state.selected.source === 'board') {
      returnBoardTileToRack(state.selected.row, state.selected.col);
    }
  });

  // --- Button & Keyboard Handlers ---
  shuffleBtn.addEventListener('click', shuffleRack);
  undoBtn.addEventListener('click', undoLastPlacement);
  recallBtn.addEventListener('click', recallAllTiles);
  passBtn.addEventListener('click', submitPassTurn);
  playWordBtn.addEventListener('click', submitPlayWord);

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
    const original = copyRoomBtn.textContent;
    copyRoomBtn.textContent = 'Copied!';
    setTimeout(() => {
      copyRoomBtn.textContent = original;
    }, 1500);
  });

  document.addEventListener('keydown', (event) => {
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

  // Initialize UI & WebSocket
  renderAll();
  connectWebSocket();
})();
