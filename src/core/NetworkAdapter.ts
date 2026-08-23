import WebSocket from 'ws';
import { SyncEngine, SyncMessage } from './SyncEngine';

export interface NetworkConfig {
  serverUrl: string;
  autoReconnect?: boolean;
}

export type NetworkStatusListener = (online: boolean) => void;
export type MessageLogListener = (direction: 'IN' | 'OUT', msg: SyncMessage) => void;

export class NetworkAdapter {
  private ws: WebSocket | null = null;
  private isOnline: boolean = false;
  private forcedOffline: boolean = false;
  private statusListeners: NetworkStatusListener[] = [];
  private messageLogListeners: MessageLogListener[] = [];

  constructor(
    public readonly engine: SyncEngine,
    public readonly config: NetworkConfig
  ) {}

  public onStatusChange(listener: NetworkStatusListener): void {
    this.statusListeners.push(listener);
  }

  public onMessageLog(listener: MessageLogListener): void {
    this.messageLogListeners.push(listener);
  }

  private notifyStatus(online: boolean): void {
    this.isOnline = online;
    this.statusListeners.forEach(l => l(online));
  }

  private logMessage(dir: 'IN' | 'OUT', msg: SyncMessage): void {
    this.messageLogListeners.forEach(l => l(dir, msg));
  }

  public connect(): void {
    if (this.forcedOffline) return;

    try {
      this.ws = new WebSocket(this.config.serverUrl);

      this.ws.on('open', () => {
        if (this.forcedOffline) {
          this.ws?.close();
          return;
        }
        this.notifyStatus(true);
        this.sendHandshake();
      });

      this.ws.on('message', (data: WebSocket.RawData) => {
        if (this.forcedOffline) return;
        try {
          const msg: SyncMessage = JSON.parse(data.toString());
          this.logMessage('IN', msg);
          this.handleIncomingMessage(msg);
        } catch (err) {
          console.error(`[${this.engine.nodeId}] Failed to parse message:`, err);
        }
      });

      this.ws.on('close', () => {
        this.notifyStatus(false);
        if (!this.forcedOffline && this.config.autoReconnect !== false) {
          setTimeout(() => this.connect(), 2000);
        }
      });

      this.ws.on('error', (err) => {
        this.notifyStatus(false);
      });
    } catch (e) {
      this.notifyStatus(false);
    }
  }

  public setOfflineMode(offline: boolean): void {
    this.forcedOffline = offline;
    if (offline) {
      if (this.ws) {
        this.ws.close();
        this.ws = null;
      }
      this.notifyStatus(false);
    } else {
      this.connect();
    }
  }

  public getIsOnline(): boolean {
    return this.isOnline && !this.forcedOffline;
  }

  public send(msg: SyncMessage): void {
    if (!this.getIsOnline() || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    this.logMessage('OUT', msg);
    this.ws.send(JSON.stringify(msg));
  }

  public sendHandshake(): void {
    const handshakeReq = this.engine.createHandshakeRequest();
    this.send(handshakeReq);
  }

  public pushPendingOutbox(): void {
    if (!this.getIsOnline()) return;

    const pendingOps = this.engine.getPendingOutbox();
    if (pendingOps.length === 0) return;

    const syncMsg: SyncMessage = {
      type: 'SYNC_DELTA',
      senderNodeId: this.engine.nodeId,
      vectorClock: this.engine.vectorClock.toJSON(),
      operations: pendingOps,
    };

    this.send(syncMsg);
  }

  private handleIncomingMessage(msg: SyncMessage): void {
    switch (msg.type) {
      case 'HANDSHAKE_REQ': {
        // Compute delta missing for sender
        const ack = this.engine.handleHandshakeRequest(msg.vectorClock, msg.senderNodeId);
        this.send(ack);

        // Also push our pending local outbox
        this.pushPendingOutbox();
        break;
      }

      case 'HANDSHAKE_ACK':
      case 'SYNC_DELTA': {
        if (msg.operations && msg.operations.length > 0) {
          const appliedCount = this.engine.applyBatch(msg.operations);
          // Mark operations synced if sender acknowledged or provided delta
          const opIds = msg.operations.map(o => o.opId);
          this.engine.markSynced(opIds);
        }
        break;
      }

      case 'LIVE_OP': {
        if (msg.operations && msg.operations.length > 0) {
          this.engine.applyBatch(msg.operations);
        }
        break;
      }
    }
  }
}
