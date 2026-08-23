import WebSocket, { WebSocketServer } from 'ws';
import { SyncEngine, SyncMessage } from '../core/SyncEngine';
import { DemoApp } from '../demo/DemoApp';
import path from 'path';

export interface DeviceNode {
  id: string;
  name: string;
  engine: SyncEngine;
  demoApp: DemoApp;
  isOnline: boolean;
  messageLog: { time: string; dir: 'IN' | 'OUT'; msg: SyncMessage }[];
}

export class RelayServer {
  public wss: WebSocketServer | null = null;
  public serverEngine: SyncEngine;
  public clients: Map<string, WebSocket> = new Map();
  public devices: Map<string, DeviceNode> = new Map();

  constructor(public readonly port: number, dataDir: string) {
    const serverDbPath = path.join(dataDir, 'server_relay.db');
    this.serverEngine = new SyncEngine('server-cloud', serverDbPath);

    // Initialize Virtual Device Nodes (Laptop & Phone)
    const laptopDb = path.join(dataDir, 'laptop_local.db');
    const laptopEngine = new SyncEngine('laptop-node', laptopDb);
    this.devices.set('laptop-node', {
      id: 'laptop-node',
      name: 'Laptop (Device A)',
      engine: laptopEngine,
      demoApp: new DemoApp(laptopEngine),
      isOnline: true,
      messageLog: [],
    });

    const phoneDb = path.join(dataDir, 'phone-node', 'phone_local.db');
    const phoneEngine = new SyncEngine('phone-node', phoneDb);
    this.devices.set('phone-node', {
      id: 'phone-node',
      name: 'Phone (Device B)',
      engine: phoneEngine,
      demoApp: new DemoApp(phoneEngine),
      isOnline: true,
      messageLog: [],
    });

    // Populate initial sample seed task if database is brand new
    this.seedInitialData();
  }

  private seedInitialData(): void {
    const laptop = this.devices.get('laptop-node')!;
    if (laptop.engine.storage.getAllOperations().length === 0) {
      laptop.demoApp.createTask(
        'task-1',
        'Architect Offline-First Engine',
        'Implement CRDT primitives, vector clocks, and SQLite persistence for seamless offline synchronization.',
        'in_progress'
      );
      laptop.demoApp.addTag('task-1', 'crdt');
      laptop.demoApp.addTag('task-1', 'sqlite');
      laptop.demoApp.addAssignee('task-1', 'Alice');
      laptop.demoApp.votePriority('task-1', 5);
      laptop.demoApp.adjustHours('task-1', 12);
    }
  }

  public start(): void {
    this.wss = new WebSocketServer({ port: this.port });

    this.wss.on('connection', (ws: WebSocket, req) => {
      let connectedNodeId = 'unknown';

      ws.on('message', (data: WebSocket.RawData) => {
        try {
          const msg: SyncMessage = JSON.parse(data.toString());
          connectedNodeId = msg.senderNodeId;
          this.clients.set(connectedNodeId, ws);
          this.handleServerIncomingMessage(msg, ws);
        } catch (err) {
          console.error('[RelayServer] Error processing message:', err);
        }
      });

      ws.on('close', () => {
        if (connectedNodeId !== 'unknown') {
          this.clients.delete(connectedNodeId);
        }
      });
    });
  }

  private handleServerIncomingMessage(msg: SyncMessage, senderWs: WebSocket): void {
    // Apply message to central server CRDT node
    if (msg.operations && msg.operations.length > 0) {
      this.serverEngine.applyBatch(msg.operations);
    }

    switch (msg.type) {
      case 'HANDSHAKE_REQ': {
        const ack = this.serverEngine.handleHandshakeRequest(msg.vectorClock, msg.senderNodeId);
        senderWs.send(JSON.stringify(ack));
        break;
      }
      case 'SYNC_DELTA':
      case 'LIVE_OP': {
        // Broadcast to all other connected peers
        for (const [nodeId, clientWs] of this.clients.entries()) {
          if (nodeId !== msg.senderNodeId && clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(JSON.stringify(msg));
          }
        }
        break;
      }
    }
  }

  // --- Direct In-Memory Sync Simulation between Laptop, Phone, and Cloud ---

  public setDeviceOnlineStatus(nodeId: string, online: boolean): void {
    const device = this.devices.get(nodeId);
    if (!device) return;
    device.isOnline = online;

    // If turned back online, trigger auto-sync negotiation!
    if (online) {
      this.syncDeviceWithServer(nodeId);
    }
  }

  public syncDeviceWithServer(nodeId: string): { syncedOpsCount: number; deltaOpsSent: number } {
    const device = this.devices.get(nodeId);
    if (!device || !device.isOnline) return { syncedOpsCount: 0, deltaOpsSent: 0 };

    const timeStr = new Date().toISOString().split('T')[1].slice(0, 8);

    // 1. Handshake Request from Device -> Server
    const reqMsg = device.engine.createHandshakeRequest();
    device.messageLog.unshift({ time: timeStr, dir: 'OUT', msg: reqMsg });

    // 2. Server computes missing ops for Device
    const serverAck = this.serverEngine.handleHandshakeRequest(device.engine.vectorClock.toJSON(), nodeId);
    let appliedCount = 0;
    if (serverAck.operations && serverAck.operations.length > 0) {
      appliedCount = device.engine.applyBatch(serverAck.operations);
      device.messageLog.unshift({ time: timeStr, dir: 'IN', msg: serverAck });
    }

    // 3. Device sends its pending outbox ops -> Server
    const deviceOutbox = device.engine.getPendingOutbox();
    let opsSentCount = 0;
    if (deviceOutbox.length > 0) {
      const deltaMsg: SyncMessage = {
        type: 'SYNC_DELTA',
        senderNodeId: nodeId,
        vectorClock: device.engine.vectorClock.toJSON(),
        operations: deviceOutbox,
      };
      this.serverEngine.applyBatch(deviceOutbox);
      const syncedIds = deviceOutbox.map(o => o.opId);
      device.engine.markSynced(syncedIds);
      device.messageLog.unshift({ time: timeStr, dir: 'OUT', msg: deltaMsg });
      opsSentCount = deviceOutbox.length;
    }

    // 4. Also sync all online devices together!
    for (const [otherId, otherDevice] of this.devices.entries()) {
      if (otherId !== nodeId && otherDevice.isOnline) {
        // Sync server ops to other online devices
        const otherAck = this.serverEngine.handleHandshakeRequest(otherDevice.engine.vectorClock.toJSON(), otherId);
        if (otherAck.operations && otherAck.operations.length > 0) {
          otherDevice.engine.applyBatch(otherAck.operations);
        }
      }
    }

    return { syncedOpsCount: appliedCount, deltaOpsSent: opsSentCount };
  }

  public syncAll(): void {
    for (const [id, dev] of this.devices.entries()) {
      if (dev.isOnline) {
        this.syncDeviceWithServer(id);
      }
    }
  }
}
