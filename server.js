const http = require('http');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const BOARD_SIZE = 15;

const app = express();
app.use(express.static(path.join(__dirname, 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

/**
 * In-memory dictionary of active game rooms keyed by room ID.
 * Each room stores its players, 15x15 board state, and turn metadata.
 */
const rooms = {};

function createEmptyBoard() {
  return Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null));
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
  const normalizedId = (roomId || generateRoomId()).toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 12) || generateRoomId();
  if (!rooms[normalizedId]) {
    rooms[normalizedId] = {
      id: normalizedId,
      createdAt: Date.now(),
      status: 'waiting',
      turnIndex: 0,
      board: createEmptyBoard(),
      players: [],
    };
  }
  return rooms[normalizedId];
}

function getPublicRoomState(room) {
  return {
    type: 'room_state',
    roomId: room.id,
    status: room.players.length >= 2 ? 'ready' : 'waiting',
    playerCount: room.players.length,
    turnIndex: room.turnIndex,
    players: room.players.map((player, index) => ({
      id: player.id,
      name: player.name,
      seat: index + 1,
    })),
    board: room.board,
  };
}

function broadcastRoomState(room) {
  const payload = JSON.stringify(getPublicRoomState(room));
  for (const player of room.players) {
    if (player.ws.readyState === player.ws.OPEN) {
      player.ws.send(payload);
    }
  }
}

function removePlayerFromRoom(ws) {
  const { roomId, playerId } = ws.meta || {};
  if (!roomId || !rooms[roomId]) return;

  const room = rooms[roomId];
  room.players = room.players.filter((p) => p.id !== playerId);

  if (room.players.length === 0) {
    delete rooms[roomId];
  } else {
    room.status = room.players.length >= 2 ? 'ready' : 'waiting';
    broadcastRoomState(room);
  }
}

function joinRoom(ws, requestedRoomId) {
  removePlayerFromRoom(ws);

  const room = createRoom(requestedRoomId);
  const playerId = crypto.randomUUID();
  const seatNumber = room.players.length + 1;

  ws.meta = {
    roomId: room.id,
    playerId,
  };

  room.players.push({
    id: playerId,
    name: `Player ${seatNumber}`,
    ws,
  });

  room.status = room.players.length >= 2 ? 'ready' : 'waiting';

  ws.send(
    JSON.stringify({
      type: 'welcome',
      playerId,
      seat: seatNumber,
      roomId: room.id,
    })
  );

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
    } else if (message.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
    }
  });

  ws.on('close', () => {
    removePlayerFromRoom(ws);
  });

  ws.on('error', () => {
    removePlayerFromRoom(ws);
  });
});

server.listen(PORT, () => {
  console.log(`Scrapple server listening at http://localhost:${PORT}`);
});
