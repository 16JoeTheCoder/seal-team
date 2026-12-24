import type {
  GameMode,
  NetClientMessage,
  NetServerMessage,
  OperatorProfile,
  SimCommand,
} from '../sim/types';

export interface CoopHandlers {
  onRoomState: (msg: Extract<NetServerMessage, { type: 'ROOM_STATE' }>) => void;
  onMatchStart: (msg: Extract<NetServerMessage, { type: 'MATCH_START' }>) => void;
  onTurnBatch: (tick: number, commands: SimCommand[]) => void;
  onAiTakeover: (playerId: string, active: boolean) => void;
  onStatus: (text: string) => void;
}

export class CoopNetClient {
  private ws: WebSocket | null = null;
  private roomId = '';
  private playerId = '';
  private handlers: CoopHandlers;

  constructor(handlers: CoopHandlers) {
    this.handlers = handlers;
  }

  public connect(
    roomId: string,
    playerId: string,
    roster: OperatorProfile[],
    mode: GameMode
  ): void {
    this.disconnect();
    this.roomId = roomId;
    this.playerId = playerId;

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws`;
    this.handlers.onStatus(`Connecting to room ${roomId}...`);

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.addEventListener('open', () => {
        this.handlers.onStatus(`Connected — joined room ${roomId}`);
        this.send({ type: 'JOIN_ROOM', roomId, playerId, roster, mode });
      });

      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data)) as NetServerMessage;
          if (msg.type === 'ROOM_STATE') this.handlers.onRoomState(msg);
          else if (msg.type === 'MATCH_START') this.handlers.onMatchStart(msg);
          else if (msg.type === 'TURN_BATCH') this.handlers.onTurnBatch(msg.tick, msg.commands);
          else if (msg.type === 'PLAYER_AI_TAKEOVER')
            this.handlers.onAiTakeover(msg.playerId, msg.active);
          else if (msg.type === 'ERROR') this.handlers.onStatus(`Server error: ${msg.message}`);
        } catch {
          // ignore malformed packet
        }
      });

      ws.addEventListener('close', () => {
        this.handlers.onStatus('Disconnected from co-op relay.');
      });
      ws.addEventListener('error', () => {
        this.handlers.onStatus('Co-op relay unavailable (start Bun server on :8787).');
      });
    } catch {
      this.handlers.onStatus('Co-op relay unavailable.');
    }
  }

  public isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  public sendReady(): void {
    this.send({ type: 'READY', roomId: this.roomId, playerId: this.playerId });
  }

  public sendCommand(command: SimCommand): void {
    this.send({ type: 'CMD', roomId: this.roomId, playerId: this.playerId, command });
  }

  public sendHashCheck(tick: number, hash: string): void {
    this.send({ type: 'HASH_CHECK', roomId: this.roomId, playerId: this.playerId, tick, hash });
  }

  private send(msg: NetClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  public disconnect(): void {
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }
}
