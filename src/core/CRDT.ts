import { HybridLogicalTimestamp, HybridLogicalClock, VectorClockMap } from './VectorClock';

// --- CRDT Interfaces & Operations ---

export interface OperationPayload {
  opId: string;                     // Unique GUID for the operation
  entityType: string;               // e.g., 'task', 'counter', 'list'
  entityId: string;                 // Target entity ID
  opType: 'SET_REGISTER' | 'ADD_SET' | 'REMOVE_SET' | 'INC_COUNTER' | 'DEC_COUNTER' | 'DELETE_ENTITY';
  field?: string;                   // Field name inside Map-CRDT
  val?: any;                        // New value / delta
  tag?: string;                     // Tag for OR-Set operations
  hlc: HybridLogicalTimestamp;      // Causally ordered HLC timestamp
  vectorClock: VectorClockMap;      // Vector clock state at creation time
}

// 1. Last-Write-Wins Register
export interface LWWRegisterState<T> {
  value: T;
  hlc: HybridLogicalTimestamp;
}

export class LWWRegister<T> {
  private state: LWWRegisterState<T>;

  constructor(initialValue: T, hlc: HybridLogicalTimestamp) {
    this.state = { value: initialValue, hlc };
  }

  public get value(): T {
    return this.state.value;
  }

  public get hlc(): HybridLogicalTimestamp {
    return this.state.hlc;
  }

  public set(newValue: T, hlc: HybridLogicalTimestamp): boolean {
    if (HybridLogicalClock.compare(hlc, this.state.hlc) > 0) {
      this.state = { value: newValue, hlc };
      return true;
    }
    return false;
  }

  public merge(other: LWWRegisterState<T>): boolean {
    return this.set(other.value, other.hlc);
  }

  public getState(): LWWRegisterState<T> {
    return { ...this.state };
  }
}

// 2. OR-Set (Observed-Remove Set)
export interface ORSetElement<T> {
  tag: string;                      // Unique addition identifier
  value: T;
  hlc: HybridLogicalTimestamp;
}

export class ORSet<T> {
  private adds: Map<string, ORSetElement<T>> = new Map(); // tag -> element
  private removes: Set<string> = new Set();               // set of removed tags

  constructor(adds: ORSetElement<T>[] = [], removes: string[] = []) {
    adds.forEach(el => this.adds.set(el.tag, el));
    removes.forEach(tag => this.removes.add(tag));
  }

  public add(value: T, tag: string, hlc: HybridLogicalTimestamp): void {
    this.adds.set(tag, { tag, value, hlc });
  }

  public removeByValue(value: T, tombstoneTag: string): string[] {
    const removedTags: string[] = [];
    for (const [tag, element] of this.adds.entries()) {
      if (JSON.stringify(element.value) === JSON.stringify(value)) {
        this.removes.add(tag);
        removedTags.push(tag);
      }
    }
    return removedTags;
  }

  public removeTag(tag: string): void {
    this.removes.add(tag);
  }

  public read(): T[] {
    const result: T[] = [];
    for (const [tag, element] of this.adds.entries()) {
      if (!this.removes.has(tag)) {
        result.push(element.value);
      }
    }
    return result;
  }

  public merge(otherAdds: ORSetElement<T>[], otherRemoves: string[]): boolean {
    let changed = false;

    for (const el of otherAdds) {
      if (!this.adds.has(el.tag)) {
        this.adds.set(el.tag, el);
        changed = true;
      }
    }

    for (const tag of otherRemoves) {
      if (!this.removes.has(tag)) {
        this.removes.add(tag);
        changed = true;
      }
    }

    return changed;
  }

  public getState() {
    return {
      adds: Array.from(this.adds.values()),
      removes: Array.from(this.removes.values()),
    };
  }
}

// 3. Positive-Negative Counter (P-N Counter)
export class PNCounter {
  private P: Map<string, number> = new Map();
  private N: Map<string, number> = new Map();

  constructor(pState: Record<string, number> = {}, nState: Record<string, number> = {}) {
    Object.entries(pState).forEach(([node, cnt]) => this.P.set(node, cnt));
    Object.entries(nState).forEach(([node, cnt]) => this.N.set(node, cnt));
  }

  public increment(nodeId: string, amount: number = 1): void {
    const current = this.P.get(nodeId) || 0;
    this.P.set(nodeId, current + amount);
  }

  public decrement(nodeId: string, amount: number = 1): void {
    const current = this.N.get(nodeId) || 0;
    this.N.set(nodeId, current + amount);
  }

  public value(): number {
    let sumP = 0;
    let sumN = 0;
    for (const val of this.P.values()) sumP += val;
    for (const val of this.N.values()) sumN += val;
    return sumP - sumN;
  }

  public merge(otherP: Record<string, number>, otherN: Record<string, number>): boolean {
    let changed = false;

    for (const [node, count] of Object.entries(otherP)) {
      const current = this.P.get(node) || 0;
      if (count > current) {
        this.P.set(node, count);
        changed = true;
      }
    }

    for (const [node, count] of Object.entries(otherN)) {
      const current = this.N.get(node) || 0;
      if (count > current) {
        this.N.set(node, count);
        changed = true;
      }
    }

    return changed;
  }

  public getState() {
    return {
      P: Object.fromEntries(this.P),
      N: Object.fromEntries(this.N),
    };
  }
}
