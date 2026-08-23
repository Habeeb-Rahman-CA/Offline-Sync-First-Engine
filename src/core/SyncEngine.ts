import { VectorClock, VectorClockMap, HybridLogicalClock, HybridLogicalTimestamp } from './VectorClock';
import { OperationPayload, LWWRegister, ORSet, PNCounter } from './CRDT';
import { SQLiteStorage } from './Storage';

export interface SyncMessage {
  type: 'HANDSHAKE_REQ' | 'HANDSHAKE_ACK' | 'SYNC_DELTA' | 'LIVE_OP' | 'PING' | 'PONG';
  senderNodeId: string;
  vectorClock: VectorClockMap;
  operations?: OperationPayload[];
  targetNodeId?: string;
}

export type StateChangeListener = (entityId: string, entityType: string) => void;

export class SyncEngine {
  public vectorClock: VectorClock;
  public hlc: HybridLogicalClock;
  public storage: SQLiteStorage;
  private changeListeners: StateChangeListener[] = [];

  constructor(public readonly nodeId: string, dbPath: string) {
    this.storage = new SQLiteStorage(dbPath);
    this.vectorClock = new VectorClock(this.storage.getVectorClock());
    this.hlc = new HybridLogicalClock(nodeId);
    
    // Make sure local node clock is initialized
    if (!this.vectorClock.get(nodeId)) {
      this.vectorClock.set(nodeId, 0);
      this.saveVectorClock();
    }
  }

  public subscribe(listener: StateChangeListener): () => void {
    this.changeListeners.push(listener);
    return () => {
      this.changeListeners = this.changeListeners.filter(l => l !== listener);
    };
  }

  private notify(entityId: string, entityType: string): void {
    this.changeListeners.forEach(listener => listener(entityId, entityType));
  }

  public saveVectorClock(): void {
    this.storage.saveVectorClock(this.vectorClock.toJSON());
  }

  // Generate unique operation ID
  private generateOpId(): string {
    return `${this.nodeId}-${Date.now()}-${Math.random().toString(36).substr(2, 6)}`;
  }

  // --- Local Mutation Methods ---

  public setRegister(entityType: string, entityId: string, field: string, val: any): OperationPayload {
    this.vectorClock.increment(this.nodeId);
    this.saveVectorClock();

    const timestamp = this.hlc.now();
    const op: OperationPayload = {
      opId: this.generateOpId(),
      entityType,
      entityId,
      opType: 'SET_REGISTER',
      field,
      val,
      hlc: timestamp,
      vectorClock: this.vectorClock.toJSON(),
    };

    this.applyOperation(op, true);
    return op;
  }

  public addSetElement(entityType: string, entityId: string, field: string, val: any): OperationPayload {
    this.vectorClock.increment(this.nodeId);
    this.saveVectorClock();

    const timestamp = this.hlc.now();
    const tag = `${this.nodeId}-${timestamp.millis}-${timestamp.counter}-${Math.random().toString(36).substring(2, 6)}`;

    const op: OperationPayload = {
      opId: this.generateOpId(),
      entityType,
      entityId,
      opType: 'ADD_SET',
      field,
      val,
      tag,
      hlc: timestamp,
      vectorClock: this.vectorClock.toJSON(),
    };

    this.applyOperation(op, true);
    return op;
  }

  public removeSetTag(entityType: string, entityId: string, field: string, tag: string): OperationPayload {
    this.vectorClock.increment(this.nodeId);
    this.saveVectorClock();

    const timestamp = this.hlc.now();

    const op: OperationPayload = {
      opId: this.generateOpId(),
      entityType,
      entityId,
      opType: 'REMOVE_SET',
      field,
      tag,
      hlc: timestamp,
      vectorClock: this.vectorClock.toJSON(),
    };

    this.applyOperation(op, true);
    return op;
  }

  public incrementCounter(entityType: string, entityId: string, field: string, amount: number = 1): OperationPayload {
    this.vectorClock.increment(this.nodeId);
    this.saveVectorClock();

    const timestamp = this.hlc.now();

    const op: OperationPayload = {
      opId: this.generateOpId(),
      entityType,
      entityId,
      opType: 'INC_COUNTER',
      field,
      val: amount,
      hlc: timestamp,
      vectorClock: this.vectorClock.toJSON(),
    };

    this.applyOperation(op, true);
    return op;
  }

  public decrementCounter(entityType: string, entityId: string, field: string, amount: number = 1): OperationPayload {
    this.vectorClock.increment(this.nodeId);
    this.saveVectorClock();

    const timestamp = this.hlc.now();

    const op: OperationPayload = {
      opId: this.generateOpId(),
      entityType,
      entityId,
      opType: 'DEC_COUNTER',
      field,
      val: amount,
      hlc: timestamp,
      vectorClock: this.vectorClock.toJSON(),
    };

    this.applyOperation(op, true);
    return op;
  }

  // --- CRDT Apply Engine ---

  public applyOperation(op: OperationPayload, isLocal: boolean = false): boolean {
    if (this.storage.hasOperation(op.opId)) {
      return false; // Already applied (idempotent duplicate avoidance)
    }

    // Advance local HLC timestamp based on incoming operation HLC
    this.hlc.update(op.hlc);

    // Merge vector clocks
    this.vectorClock.merge(op.vectorClock);
    this.saveVectorClock();

    // Record in operation log & outbox
    this.storage.recordOperation(op, isLocal);

    // Apply mutation based on CRDT semantics
    switch (op.opType) {
      case 'SET_REGISTER': {
        if (op.field) {
          const current = this.storage.getRegister(op.entityType, op.entityId, op.field);
          if (!current || HybridLogicalClock.compare(op.hlc, current.hlc) > 0) {
            this.storage.saveRegister(op.entityType, op.entityId, op.field, op.val, op.hlc);
          }
        }
        break;
      }
      case 'ADD_SET': {
        if (op.field && op.tag) {
          this.storage.saveSetAdd(op.entityId, op.field, op.tag, op.val, op.hlc);
        }
        break;
      }
      case 'REMOVE_SET': {
        if (op.tag) {
          this.storage.saveSetRemove(op.tag);
        }
        break;
      }
      case 'INC_COUNTER': {
        if (op.field) {
          const amount = typeof op.val === 'number' ? op.val : 1;
          this.storage.updateCounter(op.entityId, op.field, op.hlc.nodeId, amount, 0);
        }
        break;
      }
      case 'DEC_COUNTER': {
        if (op.field) {
          const amount = typeof op.val === 'number' ? op.val : 1;
          this.storage.updateCounter(op.entityId, op.field, op.hlc.nodeId, 0, amount);
        }
        break;
      }
    }

    this.notify(op.entityId, op.entityType);
    return true;
  }

  // Batch apply operations during sync
  public applyBatch(ops: OperationPayload[]): number {
    let count = 0;
    for (const op of ops) {
      if (this.applyOperation(op, false)) {
        count++;
      }
    }
    return count;
  }

  // --- Handshake & Protocol Negotiation ---

  public createHandshakeRequest(): SyncMessage {
    return {
      type: 'HANDSHAKE_REQ',
      senderNodeId: this.nodeId,
      vectorClock: this.vectorClock.toJSON(),
    };
  }

  public handleHandshakeRequest(remoteClock: VectorClockMap, remoteNodeId: string): SyncMessage {
    // Determine which operations in our local database the remote node hasn't seen
    const allLocalOps = this.storage.getAllOperations();
    const missingForRemote: OperationPayload[] = [];

    for (const op of allLocalOps) {
      const originNode = op.hlc.nodeId;
      const remoteCounter = remoteClock[originNode] || 0;
      // If our local operation has a clock for origin node > remote node counter, send it
      const opClockForOrigin = op.vectorClock[originNode] || 0;
      if (opClockForOrigin > remoteCounter) {
        missingForRemote.push(op);
      }
    }

    return {
      type: 'HANDSHAKE_ACK',
      senderNodeId: this.nodeId,
      targetNodeId: remoteNodeId,
      vectorClock: this.vectorClock.toJSON(),
      operations: missingForRemote,
    };
  }

  // Get current pending outbox items for sync
  public getPendingOutbox(): OperationPayload[] {
    return this.storage.getPendingOutbox();
  }

  public markSynced(opIds: string[]): void {
    this.storage.markOutboxSynced(opIds);
  }

  // Read Entity helper
  public readEntityField(entityType: string, entityId: string, field: string): any {
    const reg = this.storage.getRegister(entityType, entityId, field);
    return reg ? reg.val : undefined;
  }

  public readEntitySet(entityId: string, field: string): any[] {
    return this.storage.getSetElements(entityId, field);
  }

  public readEntityCounter(entityId: string, field: string): number {
    return this.storage.getCounterValue(entityId, field);
  }
}
