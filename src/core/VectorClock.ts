export interface VectorClockMap {
  [nodeId: string]: number;
}

export type ClockRelation = 'EQUAL' | 'BEFORE' | 'AFTER' | 'CONCURRENT';

export class VectorClock {
  public clock: VectorClockMap;

  constructor(initial: VectorClockMap = {}) {
    this.clock = { ...initial };
  }

  public get(nodeId: string): number {
    return this.clock[nodeId] || 0;
  }

  public increment(nodeId: string): number {
    const nextVal = (this.clock[nodeId] || 0) + 1;
    this.clock[nodeId] = nextVal;
    return nextVal;
  }

  public set(nodeId: string, counter: number): void {
    this.clock[nodeId] = counter;
  }

  public clone(): VectorClock {
    return new VectorClock({ ...this.clock });
  }

  public merge(otherMap: VectorClockMap): boolean {
    let updated = false;
    for (const [nodeId, counter] of Object.entries(otherMap)) {
      const current = this.clock[nodeId] || 0;
      if (counter > current) {
        this.clock[nodeId] = counter;
        updated = true;
      }
    }
    return updated;
  }

  public static compare(v1: VectorClockMap, v2: VectorClockMap): ClockRelation {
    const allKeys = new Set([...Object.keys(v1), ...Object.keys(v2)]);
    let v1HasGreater = false;
    let v2HasGreater = false;

    for (const key of allKeys) {
      const c1 = v1[key] || 0;
      const c2 = v2[key] || 0;
      if (c1 > c2) v1HasGreater = true;
      if (c2 > c1) v2HasGreater = true;
    }

    if (v1HasGreater && v2HasGreater) return 'CONCURRENT';
    if (v1HasGreater) return 'AFTER';
    if (v2HasGreater) return 'BEFORE';
    return 'EQUAL';
  }

  public toJSON(): VectorClockMap {
    return { ...this.clock };
  }
}

export interface HybridLogicalTimestamp {
  millis: number;       // Physical epoch millisecond
  counter: number;      // Logical counter for same millisecond
  nodeId: string;       // Unique node identifier
}

export class HybridLogicalClock {
  private lastMillis: number = 0;
  private lastCounter: number = 0;

  constructor(public readonly nodeId: string) {}

  public now(): HybridLogicalTimestamp {
    const systemTime = Date.now();
    if (systemTime > this.lastMillis) {
      this.lastMillis = systemTime;
      this.lastCounter = 0;
    } else {
      this.lastCounter++;
    }
    return {
      millis: this.lastMillis,
      counter: this.lastCounter,
      nodeId: this.nodeId,
    };
  }

  public update(remote: HybridLogicalTimestamp): HybridLogicalTimestamp {
    const systemTime = Date.now();
    const maxMillis = Math.max(systemTime, this.lastMillis, remote.millis);

    if (maxMillis === this.lastMillis && maxMillis === remote.millis) {
      this.lastCounter = Math.max(this.lastCounter, remote.counter) + 1;
    } else if (maxMillis === this.lastMillis) {
      this.lastCounter++;
    } else if (maxMillis === remote.millis) {
      this.lastCounter = remote.counter + 1;
    } else {
      this.lastCounter = 0;
    }
    this.lastMillis = maxMillis;

    return {
      millis: this.lastMillis,
      counter: this.lastCounter,
      nodeId: this.nodeId,
    };
  }

  public static compare(ts1: HybridLogicalTimestamp, ts2: HybridLogicalTimestamp): number {
    if (ts1.millis !== ts2.millis) return ts1.millis - ts2.millis;
    if (ts1.counter !== ts2.counter) return ts1.counter - ts2.counter;
    return ts1.nodeId.localeCompare(ts2.nodeId);
  }
}
