import {
  applyCommitPayloadToBarracks,
  createDefaultBarracks,
  createRookieOperator,
} from '../src/meta/barracks.ts';
import type {
  BarracksState,
  GameMode,
  MatchCommitPayload,
  NetClientMessage,
  NetServerMessage,
  OperatorProfile,
  Role,
  SimCommand,
} from '../src/sim/types.ts';

// ============================================================================
// SANDLINE: BLACK DUST — Lightweight Bun + SQLite Lockstep Co-op & Barracks Server
// Native Bun.serve + bun:sqlite (with automatic Node fallback for local test shims)
// ============================================================================

interface SqliteAdapter {
  exec(sql: string): void;
  get<T>(sql: string, ...params: unknown[]): T | null;
  run(sql: string, ...params: unknown[]): void;
  close(): void;
}

async function openDatabase(dbPath: string): Promise<SqliteAdapter> {
  const isBun = typeof (globalThis as unknown as { Bun?: unknown }).Bun !== 'undefined';
  if (isBun) {
    const mod = await import('bun:sqlite');
    const db = new mod.Database(dbPath, { create: true });
    return {
      exec: (sql) => db.exec(sql),
      get: <T>(sql: string, ...params: unknown[]) =>
        (db.query(sql).get(...(params as [])) as T | null) ?? null,
      run: (sql, ...params) => {
        db.query(sql).run(...(params as []));
      },
      close: () => db.close(),
    };
  } else {
    const mod = await import('node:sqlite');
    const db = new mod.DatabaseSync(dbPath);
    return {
      exec: (sql) => db.exec(sql),
      get: <T>(sql: string, ...params: unknown[]) =>
        (db.prepare(sql).get(...(params as [])) as T | undefined) ?? null,
      run: (sql, ...params) => {
        db.prepare(sql).run(...(params as []));
      },
      close: () => db.close(),
    };
  }
}

interface SocketPeer {
  send(data: string): void;
  roomId?: string;
  playerId?: string;
}

interface CoopRoom {
  id: string;
  mode: GameMode;
  seed: number;
  started: boolean;
  currentTick: number;
  players: Map<string, { peer: SocketPeer | null; ready: boolean; roster: OperatorProfile[] }>;
  pendingCmds: SimCommand[];
  turnHistory: { tick: number; commands: SimCommand[] }[];
  hashTable: Map<number, Map<string, string>>;
  tickInterval?: ReturnType<typeof setInterval>;
}

export interface RunningServer {
  port: number;
  url: string;
  wsUrl: string;
  runtime: 'bun' | 'node';
  close: () => Promise<void>;
}

export async function startServer(opts?: {
  port?: number;
  dbPath?: string;
}): Promise<RunningServer> {
  const port = opts?.port ?? Number(process.env.PORT ?? 8787);
  const dbPath = opts?.dbPath ?? process.env.SANDLINE_DB ?? 'sandline.sqlite';

  const db = await openDatabase(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS barracks (
      player_id TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      opfor_memory TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS match_commits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      room_id TEXT NOT NULL,
      final_hash TEXT NOT NULL,
      outcome TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
  // Migration safety if existing DB lacked opfor_memory column
  try {
    db.exec(`ALTER TABLE barracks ADD COLUMN opfor_memory TEXT NOT NULL DEFAULT '{}'`);
  } catch {
    // column already exists
  }

  const rooms = new Map<string, CoopRoom>();
  // Pending dual-hash verified co-op commits keyed by roomId -> playerId -> payload
  const pendingCoopCommits = new Map<string, Map<string, MatchCommitPayload>>();

  function loadBarracks(playerId: string): BarracksState {
    const row = db.get<{ data: string; opfor_memory?: string }>(
      'SELECT data, opfor_memory FROM barracks WHERE player_id = ?',
      playerId
    );
    if (row) {
      const parsed = JSON.parse(row.data) as BarracksState;
      if (!parsed.opforMemory && row.opfor_memory && row.opfor_memory !== '{}') {
        parsed.opforMemory = JSON.parse(row.opfor_memory);
      }
      if (!parsed.opforMemory) {
        parsed.opforMemory = {
          doorBreachCounts: {},
          rooftopKillCount: 0,
          smokeUsageCount: 0,
          nightSilentKills: 0,
        };
      }
      return parsed;
    }
    const fresh = createDefaultBarracks(playerId);
    saveBarracks(fresh);
    return fresh;
  }

  function saveBarracks(state: BarracksState): void {
    const opforJson = JSON.stringify(
      state.opforMemory ?? {
        doorBreachCounts: {},
        rooftopKillCount: 0,
        smokeUsageCount: 0,
        nightSilentKills: 0,
      }
    );
    db.run(
      `INSERT INTO barracks (player_id, data, opfor_memory, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(player_id) DO UPDATE SET data = excluded.data, opfor_memory = excluded.opfor_memory, updated_at = excluded.updated_at`,
      state.playerId,
      JSON.stringify(state),
      opforJson,
      new Date().toISOString()
    );
  }

  function broadcastRoom(room: CoopRoom, msg: NetServerMessage): void {
    const wire = JSON.stringify(msg);
    for (const p of room.players.values()) {
      if (p.peer) {
        try {
          p.peer.send(wire);
        } catch {
          // ignore closed socket
        }
      }
    }
  }

  function startRoomLoop(room: CoopRoom): void {
    if (room.started) return;
    room.started = true;
    const rosters: Record<string, OperatorProfile[]> = {};
    for (const [pid, info] of room.players.entries()) {
      rosters[pid] = info.roster;
    }
    broadcastRoom(room, {
      type: 'MATCH_START',
      roomId: room.id,
      mode: room.mode,
      seed: room.seed,
      players: [...room.players.keys()],
      rosters,
    });

    // Lockstep command batch relay at 20 Hz (50 ms)
    room.tickInterval = setInterval(() => {
      room.currentTick++;
      const batch = room.pendingCmds.splice(0);
      room.turnHistory.push({ tick: room.currentTick, commands: batch });
      if (room.turnHistory.length > 6000) room.turnHistory.shift();
      broadcastRoom(room, {
        type: 'TURN_BATCH',
        tick: room.currentTick,
        commands: batch,
      });
    }, 50);
  }

  function handleWsMessage(peer: SocketPeer, raw: string): void {
    let msg: NetClientMessage;
    try {
      msg = JSON.parse(raw) as NetClientMessage;
    } catch {
      peer.send(JSON.stringify({ type: 'ERROR', message: 'Invalid JSON' }));
      return;
    }

    if (msg.type === 'JOIN_ROOM') {
      let room = rooms.get(msg.roomId);
      if (!room) {
        room = {
          id: msg.roomId,
          mode: msg.mode,
          seed: msg.seed ?? ((Date.now() & 0xfffffff) || 1337),
          started: false,
          currentTick: 0,
          players: new Map(),
          pendingCmds: [],
          turnHistory: [],
          hashTable: new Map(),
        };
        rooms.set(msg.roomId, room);
      }
      if (room.players.size >= 4 && !room.players.has(msg.playerId)) {
        peer.send(JSON.stringify({ type: 'ERROR', message: 'Room full' }));
        return;
      }

      peer.roomId = msg.roomId;
      peer.playerId = msg.playerId;
      room.players.set(msg.playerId, {
        peer,
        ready: false,
        roster: msg.roster.slice(0, 5),
      });

      const rosters: Record<string, OperatorProfile[]> = {};
      for (const [pid, info] of room.players.entries()) rosters[pid] = info.roster;

      broadcastRoom(room, {
        type: 'ROOM_STATE',
        roomId: room.id,
        mode: room.mode,
        seed: room.seed,
        players: [...room.players.keys()],
        started: room.started,
        rosters,
      });
    } else if (msg.type === 'READY') {
      const room = rooms.get(msg.roomId);
      if (!room) return;
      const p = room.players.get(msg.playerId);
      if (p) p.ready = true;
      const allReady =
        room.players.size >= 2 && [...room.players.values()].every((x) => x.ready);
      if (allReady) {
        startRoomLoop(room);
      }
    } else if (msg.type === 'CMD') {
      const room = rooms.get(msg.roomId);
      if (!room) return;
      room.pendingCmds.push({
        ...msg.command,
        playerId: msg.playerId,
        tick: room.currentTick + 1,
      });
    } else if (msg.type === 'HASH_CHECK') {
      const room = rooms.get(msg.roomId);
      if (!room) return;
      let perTick = room.hashTable.get(msg.tick);
      if (!perTick) {
        perTick = new Map();
        room.hashTable.set(msg.tick, perTick);
      }
      perTick.set(msg.playerId, msg.hash);
      if (perTick.size >= 2) {
        const unique = new Set(perTick.values());
        if (unique.size > 1) {
          broadcastRoom(room, {
            type: 'DESYNC_WARN',
            tick: msg.tick,
            hashes: Object.fromEntries(perTick.entries()),
          });
        }
        room.hashTable.delete(msg.tick);
      }
    } else if (msg.type === 'REJOIN') {
      const room = rooms.get(msg.roomId);
      if (!room) return;
      const p = room.players.get(msg.playerId);
      if (p) {
        p.peer = peer;
        peer.roomId = room.id;
        peer.playerId = msg.playerId;
        const missed = room.turnHistory.filter((b) => b.tick > msg.lastTick);
        peer.send(
          JSON.stringify({
            type: 'REJOIN_LOG',
            fromTick: msg.lastTick,
            batches: missed,
          } satisfies NetServerMessage)
        );
        broadcastRoom(room, {
          type: 'PLAYER_AI_TAKEOVER',
          playerId: msg.playerId,
          active: false,
        });
      }
    }
  }

  function handleWsClose(peer: SocketPeer): void {
    if (!peer.roomId || !peer.playerId) return;
    const room = rooms.get(peer.roomId);
    if (!room) return;
    const p = room.players.get(peer.playerId);
    if (p) {
      p.peer = null;
      if (room.started) {
        broadcastRoom(room, {
          type: 'PLAYER_AI_TAKEOVER',
          playerId: peer.playerId,
          active: true,
        });
      }
    }
    const anyConnected = [...room.players.values()].some((x) => x.peer !== null);
    if (!anyConnected && room.tickInterval) {
      clearInterval(room.tickInterval);
      room.tickInterval = undefined;
    }
  }

  // Unified HTTP Request Handler
  async function handleHttp(
    method: string,
    pathname: string,
    bodyText: string
  ): Promise<{ status: number; body: unknown }> {
    if (method === 'GET' && pathname === '/api/health') {
      return {
        status: 200,
        body: {
          ok: true,
          runtime:
            typeof (globalThis as unknown as { Bun?: unknown }).Bun !== 'undefined'
              ? 'bun'
              : 'node',
        },
      };
    }

    const barracksMatch = pathname.match(/^\/api\/barracks\/([^/]+)$/);
    if (method === 'GET' && barracksMatch) {
      const playerId = decodeURIComponent(barracksMatch[1]);
      return { status: 200, body: loadBarracks(playerId) };
    }

    const recruitMatch = pathname.match(/^\/api\/barracks\/([^/]+)\/recruit$/);
    if (method === 'POST' && recruitMatch) {
      const playerId = decodeURIComponent(recruitMatch[1]);
      const parsed = bodyText ? (JSON.parse(bodyText) as { role?: Role }) : {};
      const state = loadBarracks(playerId);
      if (state.roster.length < state.maxSlots) {
        state.roster.push(createRookieOperator(state, parsed.role));
        saveBarracks(state);
      }
      return { status: 200, body: state };
    }

    if (method === 'POST' && pathname === '/api/match/commit') {
      const payload = JSON.parse(bodyText) as MatchCommitPayload;
      if (!payload || !payload.playerId || !payload.finalHash) {
        return { status: 400, body: { error: 'Missing required fields' } };
      }

      // Single-player commit
      if (!payload.coop) {
        const current = loadBarracks(payload.playerId);
        const { updated } = applyCommitPayloadToBarracks(current, payload);
        saveBarracks(updated);
        db.run(
          'INSERT INTO match_commits (room_id, final_hash, outcome, created_at) VALUES (?, ?, ?, ?)',
          payload.roomId ?? 'solo',
          payload.finalHash,
          payload.outcome,
          new Date().toISOString()
        );
        return { status: 200, body: { committed: true, barracks: updated } };
      }

      // Dual-hash verified 5x2 Co-op commit
      const roomKey = `${payload.roomId}`;
      let roomMap = pendingCoopCommits.get(roomKey);
      if (!roomMap) {
        roomMap = new Map();
        pendingCoopCommits.set(roomKey, roomMap);
      }
      roomMap.set(payload.playerId, payload);

      if (roomMap.size < 2) {
        return {
          status: 202,
          body: { committed: false, waitingForPartner: true },
        };
      }

      const submissions = [...roomMap.values()];
      const hashes = new Set(submissions.map((s) => s.finalHash));
      pendingCoopCommits.delete(roomKey);

      if (hashes.size > 1) {
        return {
          status: 409,
          body: {
            committed: false,
            error: 'HASH_MISMATCH',
            hashes: Object.fromEntries(submissions.map((s) => [s.playerId, s.finalHash])),
          },
        };
      }

      // Both clients submitted identical final sim hashes -> commit both barracks atomically!
      const updatedByPlayer: Record<string, BarracksState> = {};
      for (const sub of submissions) {
        const current = loadBarracks(sub.playerId);
        const { updated } = applyCommitPayloadToBarracks(current, sub);
        saveBarracks(updated);
        updatedByPlayer[sub.playerId] = updated;
      }
      db.run(
        'INSERT INTO match_commits (room_id, final_hash, outcome, created_at) VALUES (?, ?, ?, ?)',
        roomKey,
        payload.finalHash,
        payload.outcome,
        new Date().toISOString()
      );

      return {
        status: 200,
        body: {
          committed: true,
          barracks: updatedByPlayer[payload.playerId],
          allBarracks: updatedByPlayer,
        },
      };
    }

    return { status: 404, body: { error: 'Not found' } };
  }

  const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };

  // Native Bun.serve path
  const BunGlobal = (globalThis as unknown as { Bun?: typeof Bun }).Bun;
  if (BunGlobal) {
    const peerMap = new WeakMap<object, SocketPeer>();
    const server = BunGlobal.serve({
      port,
      async fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === '/ws') {
          if (srv.upgrade(req)) return undefined;
          return new Response('WebSocket upgrade failed', { status: 400 });
        }
        if (req.method === 'OPTIONS') {
          return new Response(null, { status: 204, headers: corsHeaders });
        }
        const bodyText = req.method === 'POST' ? await req.text() : '';
        const res = await handleHttp(req.method, url.pathname, bodyText);
        return new Response(JSON.stringify(res.body), {
          status: res.status,
          headers: { 'Content-Type': 'application/json', ...corsHeaders },
        });
      },
      websocket: {
        open(ws) {
          peerMap.set(ws, { send: (data) => ws.send(data) });
        },
        message(ws, message) {
          const peer = peerMap.get(ws);
          if (peer) handleWsMessage(peer, String(message));
        },
        close(ws) {
          const peer = peerMap.get(ws);
          if (peer) handleWsClose(peer);
        },
      },
    });

    const boundPort = server.port ?? port;
    return {
      port: boundPort,
      url: `http://127.0.0.1:${boundPort}`,
      wsUrl: `ws://127.0.0.1:${boundPort}/ws`,
      runtime: 'bun',
      close: async () => {
        for (const r of rooms.values()) {
          if (r.tickInterval) clearInterval(r.tickInterval);
        }
        server.stop(true);
        db.close();
      },
    };
  }

  // Seamless Node fallback (node:http + ws + node:sqlite)
  const http = await import('node:http');
  const { WebSocketServer } = await import('ws');

  const httpServer = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      void handleHttp(req.method ?? 'GET', url.pathname, body).then((out) => {
        res.writeHead(out.status, { 'Content-Type': 'application/json', ...corsHeaders });
        res.end(JSON.stringify(out.body));
      });
    });
  });

  const wss = new WebSocketServer({ server: httpServer, path: '/ws' });
  wss.on('connection', (ws) => {
    const peer: SocketPeer = { send: (data) => ws.send(data) };
    ws.on('message', (data) => handleWsMessage(peer, String(data)));
    ws.on('close', () => handleWsClose(peer));
  });

  await new Promise<void>((resolve) => httpServer.listen(port, '127.0.0.1', () => resolve()));
  const addr = httpServer.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;

  return {
    port: boundPort,
    url: `http://127.0.0.1:${boundPort}`,
    wsUrl: `ws://127.0.0.1:${boundPort}/ws`,
    runtime: 'node',
    close: async () => {
      for (const r of rooms.values()) {
        if (r.tickInterval) clearInterval(r.tickInterval);
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      db.close();
    },
  };
}

// Start directly ONLY when executed as the server entrypoint (never when imported by tests)
const isDirectEntry =
  typeof process !== 'undefined' &&
  typeof process.argv[1] === 'string' &&
  /(?:^|[\\/])server[\\/]index\.ts$/.test(process.argv[1]);

if (isDirectEntry) {
  void startServer().then((srv) => {
    console.log(`[SANDLINE] Server listening on ${srv.url} (runtime=${srv.runtime})`);
  });
}
