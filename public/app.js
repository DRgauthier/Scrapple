(() => {
  const BOARD_SIZE = 15;
  const SAMPLE_HAND = ['S', 'C', 'R', 'A', 'B', 'B', 'L'];

  const LETTER_POINTS = {
    A: 1, B: 3, C: 3, D: 2, E: 1, F: 4, G: 2, H: 4, I: 1,
    J: 8, K: 5, L: 1, M: 3, N: 1, O: 1, P: 3, Q: 10, R: 1,
    S: 1, T: 1, U: 1, V: 4, W: 4, X: 8, Y: 4, Z: 10, ' ': 0,
  };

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
  const statusDotEl = document.getElementById('connection-dot');
  const turnStatusEl = document.getElementById('turn-status');
  const roomIdEl = document.getElementById('room-id');
  const copyRoomBtn = document.getElementById('copy-room-btn');
  const interactionHintEl = document.getElementById('interaction-hint');
  const shuffleBtn = document.getElementById('shuffle-btn');
  const undoBtn = document.getElementById('undo-btn');
  const recallBtn = document.getElementById('recall-btn');

  // Local Game State (Phase 1)
  const state = {
    roomId: null,
    playerId: null,
    seat: null,
    rack: SAMPLE_HAND.map((letter, index) => ({
      id: `tile-${index}`,
      letter,
      points: LETTER_POINTS[letter] ?? 0,
    })),
    board: Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null)),
    placementHistory: [], // Array of { tileId, row, col }
    selected: null, // { source: 'rack' | 'board', tileId, row?, col? }
    dragPayload: null,
  };

  // --- WebSocket Connection ---
  let socket = null;
  let reconnectTimer = null;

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

    setConnectionStatus('connecting', 'Connecting to server…');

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
        state.roomId = msg.roomId;
        roomIdEl.textContent = msg.roomId;
        syncRoomUrl(msg.roomId);

        if (msg.playerCount < 2) {
          setConnectionStatus('waiting', 'Waiting for opponent');
        } else {
          setConnectionStatus('ready', `${msg.playerCount} players in room · Your turn`);
        }
      }
    });

    socket.addEventListener('close', () => {
      setConnectionStatus('offline', 'Disconnected · Reconnecting…');
      reconnectTimer = setTimeout(connectWebSocket, 2500);
    });

    socket.addEventListener('error', () => {
      setConnectionStatus('offline', 'Connection error');
    });
  }

  // --- Tile Movement Logic ---
  function findRackIndex(tileId) {
    return state.rack.findIndex((t) => t.id === tileId);
  }

  function removeFromHistory(tileId) {
    state.placementHistory = state.placementHistory.filter((entry) => entry.tileId !== tileId);
  }

  function placeTileFromRack(tileId, row, col) {
    if (state.board[row][col] !== null) return false;
    const rackIdx = findRackIndex(tileId);
    if (rackIdx === -1) return false;

    const [tile] = state.rack.splice(rackIdx, 1);
    state.board[row][col] = tile;
    removeFromHistory(tile.id);
    state.placementHistory.push({ tileId: tile.id, row, col });
    state.selected = null;
    renderAll();
    return true;
  }

  function moveTileOnBoard(fromRow, fromCol, toRow, toCol) {
    if (fromRow === toRow && fromCol === toCol) {
      state.selected = null;
      renderAll();
      return false;
    }
    if (state.board[toRow][toCol] !== null) return false;

    const tile = state.board[fromRow][fromCol];
    if (!tile) return false;

    state.board[fromRow][fromCol] = null;
    state.board[toRow][toCol] = tile;
    removeFromHistory(tile.id);
    state.placementHistory.push({ tileId: tile.id, row: toRow, col: toCol });
    state.selected = null;
    renderAll();
    return true;
  }

  function returnBoardTileToRack(row, col, targetRackIndex = null) {
    const tile = state.board[row][col];
    if (!tile) return false;

    state.board[row][col] = null;
    removeFromHistory(tile.id);

    if (targetRackIndex !== null && targetRackIndex >= 0 && targetRackIndex <= state.rack.length) {
      state.rack.splice(targetRackIndex, 0, tile);
    } else {
      state.rack.push(tile);
    }

    state.selected = null;
    renderAll();
    return true;
  }

  function reorderRackTile(draggedTileId, targetTileId) {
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
    const last = state.placementHistory.pop();
    if (!last) return;

    const tile = state.board[last.row][last.col];
    if (tile) {
      state.board[last.row][last.col] = null;
      state.rack.push(tile);
    }
    state.selected = null;
    renderAll();
  }

  function recallAllTiles() {
    if (state.placementHistory.length === 0) return;

    while (state.placementHistory.length > 0) {
      const entry = state.placementHistory.pop();
      const tile = state.board[entry.row][entry.col];
      if (tile) {
        state.board[entry.row][entry.col] = null;
        state.rack.push(tile);
      }
    }

    state.selected = null;
    renderAll();
  }

  function shuffleRack() {
    for (let i = state.rack.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [state.rack[i], state.rack[j]] = [state.rack[j], state.rack[i]];
    }
    state.selected = null;
    renderRack();
    updateControls();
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

  function createTileElement(tile, source, coords = null) {
    const el = document.createElement('div');
    el.className = 'tile';
    el.draggable = true;
    el.tabIndex = 0;
    el.dataset.tileId = tile.id;
    el.dataset.source = source;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', `Tile ${tile.letter}, ${tile.points} points`);

    if (source === 'board') {
      el.classList.add('is-staged');
    }

    if (state.selected && state.selected.tileId === tile.id) {
      el.classList.add('is-selected');
    }

    const letterSpan = document.createElement('span');
    letterSpan.className = 'tile-letter';
    letterSpan.textContent = tile.letter;

    const pointsSpan = document.createElement('span');
    pointsSpan.className = 'tile-points';
    pointsSpan.textContent = tile.points;

    el.appendChild(letterSpan);
    el.appendChild(pointsSpan);

    // Click-to-select & return logic
    el.addEventListener('click', (event) => {
      event.stopPropagation();

      if (source === 'rack') {
        if (state.selected && state.selected.tileId === tile.id) {
          state.selected = null;
        } else {
          state.selected = { source: 'rack', tileId: tile.id };
        }
        renderAll();
      } else if (source === 'board' && coords) {
        // Clicking an already-selected board tile returns it straight to the rack
        if (state.selected && state.selected.source === 'board' && state.selected.tileId === tile.id) {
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
        if (state.dragPayload && state.dragPayload.source === 'rack') {
          event.preventDefault();
        }
      });

      el.addEventListener('drop', (event) => {
        if (!state.dragPayload) return;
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

  function renderBoard() {
    boardEl.innerHTML = '';
    const fragment = document.createDocumentFragment();
    const hasSelection = state.selected !== null;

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

        const tile = state.board[r][c];
        const coordLabel = `Row ${r + 1}, Column ${c + 1}`;
        const bonusAria = bonus ? `, ${BONUS_META[bonus].aria}` : '';

        if (tile) {
          cell.setAttribute('aria-label', `${coordLabel}${bonusAria}, tile ${tile.letter}`);
          cell.appendChild(createTileElement(tile, 'board', { row: r, col: c }));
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
            if (!state.selected) return;
            if (state.selected.source === 'rack') {
              placeTileFromRack(state.selected.tileId, r, c);
            } else if (state.selected.source === 'board') {
              moveTileOnBoard(state.selected.row, state.selected.col, r, c);
            }
          });

          // Drop target for dragging onto empty board square
          cell.addEventListener('dragover', (event) => {
            if (!state.dragPayload) return;
            event.preventDefault();
            if (event.dataTransfer) {
              event.dataTransfer.dropEffect = 'move';
            }
          });

          cell.addEventListener('dragenter', (event) => {
            if (!state.dragPayload) return;
            event.preventDefault();
            cell.classList.add('drag-over');
          });

          cell.addEventListener('dragleave', () => {
            cell.classList.remove('drag-over');
          });

          cell.addEventListener('drop', (event) => {
            event.preventDefault();
            cell.classList.remove('drag-over');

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

    if (state.rack.length === 0) {
      const emptyMsg = document.createElement('span');
      emptyMsg.className = 'rack-empty-message';
      emptyMsg.textContent = 'All tiles placed — click Recall All or drag tiles back here';
      rackEl.appendChild(emptyMsg);
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const tile of state.rack) {
      fragment.appendChild(createTileElement(tile, 'rack'));
    }
    rackEl.appendChild(fragment);
  }

  function updateControls() {
    const placedCount = state.placementHistory.length;
    undoBtn.disabled = placedCount === 0;
    recallBtn.disabled = placedCount === 0;
    shuffleBtn.disabled = state.rack.length < 2;

    if (state.selected && state.selected.source === 'rack') {
      const tile = state.rack.find((t) => t.id === state.selected.tileId);
      interactionHintEl.textContent = tile
        ? `Selected "${tile.letter}" — click any open square on the board to place it`
        : 'Click any open square to place your tile';
    } else if (state.selected && state.selected.source === 'board') {
      interactionHintEl.textContent =
        'Click an open square to move this tile, or click it again to return to rack';
    } else if (placedCount > 0) {
      interactionHintEl.textContent = `${placedCount} tile${placedCount === 1 ? '' : 's'} placed on board`;
    } else {
      interactionHintEl.textContent = 'Click a tile or drag it onto any open square';
    }
  }

  function renderAll() {
    renderBoard();
    renderRack();
    updateControls();
  }

  // --- Rack Drop & Click-to-Return Handlers ---
  rackEl.addEventListener('dragover', (event) => {
    if (state.dragPayload && state.dragPayload.source === 'board') {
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
    if (state.dragPayload && state.dragPayload.source === 'board') {
      event.preventDefault();
      returnBoardTileToRack(state.dragPayload.row, state.dragPayload.col);
    }
  });

  rackEl.addEventListener('click', () => {
    if (state.selected && state.selected.source === 'board') {
      returnBoardTileToRack(state.selected.row, state.selected.col);
    }
  });

  // --- Button & Keyboard Handlers ---
  shuffleBtn.addEventListener('click', shuffleRack);
  undoBtn.addEventListener('click', undoLastPlacement);
  recallBtn.addEventListener('click', recallAllTiles);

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
      if (state.placementHistory.length > 0) {
        event.preventDefault();
        undoLastPlacement();
      }
    }
  });

  // Initialize UI & WebSocket
  renderAll();
  connectWebSocket();
})();
