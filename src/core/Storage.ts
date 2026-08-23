import { DatabaseSync } from 'node:sqlite';
import { OperationPayload } from './CRDT';
import { VectorClockMap } from './VectorClock';
import path from 'path';
import fs from 'fs';

export class SQLiteStorage {
  public db: DatabaseSync;

  constructor(public readonly dbPath: string) {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initTables();
  }

  private initTables(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS vector_clock (
        node_id TEXT PRIMARY KEY,
        counter INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS operation_log (
        op_id TEXT PRIMARY KEY,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        op_type TEXT NOT NULL,
        field TEXT,
        val TEXT,
        tag TEXT,
        hlc_millis INTEGER NOT NULL,
        hlc_counter INTEGER NOT NULL,
        hlc_node TEXT NOT NULL,
        vector_clock_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS outbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        op_id TEXT UNIQUE NOT NULL,
        payload_json TEXT NOT NULL,
        status TEXT DEFAULT 'PENDING'
      );

      CREATE TABLE IF NOT EXISTS entity_registers (
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        field TEXT NOT NULL,
        val_json TEXT NOT NULL,
        hlc_millis INTEGER NOT NULL,
        hlc_counter INTEGER NOT NULL,
        hlc_node TEXT NOT NULL,
        PRIMARY KEY (entity_type, entity_id, field)
      );

      CREATE TABLE IF NOT EXISTS entity_sets (
        entity_id TEXT NOT NULL,
        field TEXT NOT NULL,
        tag TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        is_tombstone INTEGER NOT NULL DEFAULT 0,
        hlc_millis INTEGER NOT NULL,
        hlc_counter INTEGER NOT NULL,
        hlc_node TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS entity_counters (
        entity_id TEXT NOT NULL,
        field TEXT NOT NULL,
        node_id TEXT NOT NULL,
        p_val INTEGER DEFAULT 0,
        n_val INTEGER DEFAULT 0,
        PRIMARY KEY (entity_id, field, node_id)
      );
    `);
  }

  // Vector Clock SQLite helper
  public getVectorClock(): VectorClockMap {
    const stmt = this.db.prepare(`SELECT node_id, counter FROM vector_clock`);
    const rows = stmt.all() as { node_id: string; counter: number }[];
    const result: VectorClockMap = {};
    for (const r of rows) {
      result[r.node_id] = r.counter;
    }
    return result;
  }

  public saveVectorClock(clock: VectorClockMap): void {
    const stmt = this.db.prepare(`
      INSERT INTO vector_clock (node_id, counter)
      VALUES (?, ?)
      ON CONFLICT(node_id) DO UPDATE SET counter = excluded.counter
    `);
    for (const [nodeId, counter] of Object.entries(clock)) {
      stmt.run(nodeId, counter);
    }
  }

  // Operation log helpers
  public hasOperation(opId: string): boolean {
    const stmt = this.db.prepare(`SELECT 1 FROM operation_log WHERE op_id = ?`);
    const row = stmt.get(opId);
    return Boolean(row);
  }

  public recordOperation(op: OperationPayload, addToOutbox: boolean = true): void {
    const stmtLog = this.db.prepare(`
      INSERT OR IGNORE INTO operation_log (
        op_id, entity_type, entity_id, op_type, field, val, tag,
        hlc_millis, hlc_counter, hlc_node, vector_clock_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const stmtOutbox = this.db.prepare(`
      INSERT OR IGNORE INTO outbox (op_id, payload_json, status)
      VALUES (?, ?, 'PENDING')
    `);

    stmtLog.run(
      op.opId,
      op.entityType,
      op.entityId,
      op.opType,
      op.field || null,
      op.val !== undefined ? JSON.stringify(op.val) : null,
      op.tag || null,
      op.hlc.millis,
      op.hlc.counter,
      op.hlc.nodeId,
      JSON.stringify(op.vectorClock),
      Date.now()
    );

    if (addToOutbox) {
      stmtOutbox.run(op.opId, JSON.stringify(op));
    }
  }

  public getPendingOutbox(): OperationPayload[] {
    const stmt = this.db.prepare(`SELECT payload_json FROM outbox WHERE status = 'PENDING' ORDER BY seq ASC`);
    const rows = stmt.all() as { payload_json: string }[];
    return rows.map(r => JSON.parse(r.payload_json));
  }

  public markOutboxSynced(opIds: string[]): void {
    if (opIds.length === 0) return;
    const stmt = this.db.prepare(`UPDATE outbox SET status = 'SYNCED' WHERE op_id = ?`);
    for (const id of opIds) {
      stmt.run(id);
    }
  }

  public getOperationsSince(minHlcMillis: number = 0): OperationPayload[] {
    const stmt = this.db.prepare(`
      SELECT op_id, entity_type, entity_id, op_type, field, val, tag,
             hlc_millis, hlc_counter, hlc_node, vector_clock_json
      FROM operation_log
      WHERE hlc_millis >= ?
      ORDER BY hlc_millis ASC, hlc_counter ASC
    `);
    const rows = stmt.all(minHlcMillis) as any[];

    return rows.map(r => ({
      opId: r.op_id,
      entityType: r.entity_type,
      entityId: r.entity_id,
      opType: r.op_type,
      field: r.field || undefined,
      val: r.val ? JSON.parse(r.val) : undefined,
      tag: r.tag || undefined,
      hlc: {
        millis: r.hlc_millis,
        counter: r.hlc_counter,
        nodeId: r.hlc_node,
      },
      vectorClock: JSON.parse(r.vector_clock_json),
    }));
  }

  public getAllOperations(): OperationPayload[] {
    return this.getOperationsSince(0);
  }

  // --- Entity Register CRDT Storage ---
  public getRegister(entityType: string, entityId: string, field: string): { val: any; hlc: { millis: number; counter: number; nodeId: string } } | null {
    const stmt = this.db.prepare(`
      SELECT val_json, hlc_millis, hlc_counter, hlc_node
      FROM entity_registers
      WHERE entity_type = ? AND entity_id = ? AND field = ?
    `);
    const row = stmt.get(entityType, entityId, field) as any;

    if (!row) return null;
    return {
      val: JSON.parse(row.val_json),
      hlc: { millis: row.hlc_millis, counter: row.hlc_counter, nodeId: row.hlc_node },
    };
  }

  public saveRegister(entityType: string, entityId: string, field: string, val: any, hlc: { millis: number; counter: number; nodeId: string }): void {
    const stmt = this.db.prepare(`
      INSERT INTO entity_registers (entity_type, entity_id, field, val_json, hlc_millis, hlc_counter, hlc_node)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(entity_type, entity_id, field) DO UPDATE SET
        val_json = excluded.val_json,
        hlc_millis = excluded.hlc_millis,
        hlc_counter = excluded.hlc_counter,
        hlc_node = excluded.hlc_node
    `);
    stmt.run(entityType, entityId, field, JSON.stringify(val), hlc.millis, hlc.counter, hlc.nodeId);
  }

  // --- Entity Set CRDT Storage ---
  public getSetElements(entityId: string, field: string): any[] {
    const stmt = this.db.prepare(`
      SELECT value_json FROM entity_sets
      WHERE entity_id = ? AND field = ? AND is_tombstone = 0
    `);
    const rows = stmt.all(entityId, field) as { value_json: string }[];
    return rows.map(r => JSON.parse(r.value_json));
  }

  public saveSetAdd(entityId: string, field: string, tag: string, value: any, hlc: { millis: number; counter: number; nodeId: string }): void {
    const stmt = this.db.prepare(`
      INSERT INTO entity_sets (entity_id, field, tag, value_json, is_tombstone, hlc_millis, hlc_counter, hlc_node)
      VALUES (?, ?, ?, ?, 0, ?, ?, ?)
      ON CONFLICT(tag) DO UPDATE SET
        value_json = excluded.value_json
    `);
    stmt.run(entityId, field, tag, JSON.stringify(value), hlc.millis, hlc.counter, hlc.nodeId);
  }

  public saveSetRemove(tag: string): void {
    const stmt = this.db.prepare(`UPDATE entity_sets SET is_tombstone = 1 WHERE tag = ?`);
    stmt.run(tag);
  }

  // --- Entity Counter CRDT Storage ---
  public getCounterValue(entityId: string, field: string): number {
    const stmt = this.db.prepare(`
      SELECT SUM(p_val) - SUM(n_val) as total FROM entity_counters
      WHERE entity_id = ? AND field = ?
    `);
    const row = stmt.get(entityId, field) as { total: number | null };
    return row && row.total !== null ? row.total : 0;
  }

  public updateCounter(entityId: string, field: string, nodeId: string, deltaP: number, deltaN: number): void {
    const stmt = this.db.prepare(`
      INSERT INTO entity_counters (entity_id, field, node_id, p_val, n_val)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(entity_id, field, node_id) DO UPDATE SET
        p_val = p_val + excluded.p_val,
        n_val = n_val + excluded.n_val
    `);
    stmt.run(entityId, field, nodeId, deltaP, deltaN);
  }

  public close(): void {
    this.db.close();
  }
}
