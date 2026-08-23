# Offline-First Sync Engine (`SyncCore`)

A production-grade, highly reliable **Offline-First Synchronization Engine** built in TypeScript, Node.js, native SQLite (`node:sqlite`), and WebSockets.

Designed specifically for dual-device (and multi-node) environments where devices (e.g., **Laptop** and **Phone**) experience arbitrary network disconnects, modify data concurrently while offline, and seamlessly reconcile differences into a **100% converged state** upon reconnection.

---

## 🌟 Key Technical Features

1. **State-Based & Operation-Based CRDTs (Conflict-Free Replicated Data Types)**:
   - **LWW-Register (Last-Write-Wins Register)**: Field-level updates resolved deterministically using Hybrid Logical Clock (HLC) timestamps with physical & logical tie-breaking.
   - **OR-Set (Observed-Remove Set)**: Set additions and deletions tracked via unique tags and tombstones to allow set union merge without element loss.
   - **PN-Counter (Positive-Negative Counter)**: Concurrently increment and decrement counters across devices; total score is derived from the component-wise vector sum.
   - **Map-CRDT**: Dynamic document entity map supporting arbitrary nested fields.

2. **Vector Clocks & Hybrid Logical Clocks (HLC)**:
   - Maintains a `{ [nodeId]: counter }` vector clock per node to determine causal relationships (`EQUAL`, `BEFORE`, `AFTER`, `CONCURRENT`).
   - Hybrid Logical Clocks guarantee physical time alignment with strict monotonicity even when wall-clock drift occurs between devices.

3. **Embedded SQLite Journal & Outbox Pattern**:
   - Each device (**Laptop DB**, **Phone DB**, **Server Cloud DB**) runs an independent, isolated SQLite database.
   - All mutations are atomically recorded to a local `operation_log` table and queued in a persistent `outbox` table.
   - Offline operations remain safely stored on disk until network connectivity is restored.

4. **Delta Handshake Replication Protocol**:
   - **Handshake Negotiation**: On reconnection, devices exchange vector clocks ($V_{\text{local}}$ vs $V_{\text{remote}}$).
   - **Delta Payload Computation**: The engine analyzes missing operation ranges ($V_{\text{local}} \setminus V_{\text{remote}}$) and transmits only un-synced deltas over WebSockets.
   - **Idempotent Merge**: Applying operation deltas multiple times or out-of-order guarantees the exact same final state.

5. **AgileSync Studio Demo Application**:
   - Includes a full-featured collaborative Kanban & asset task tracker built directly on top of the sync engine (without relying on generic notes app paradigms).
   - Features real-time visual inspection of vector clocks, outbox backlogs, SQLite logs, and network partition toggling.

---

## 🏗 System Architecture

```
                       ┌─────────────────────────┐
                       │   Cloud Relay Server    │
                       │   (server_relay.db)     │
                       └───────────┬─────────────┘
                                   │
                     WebSocket Delta Handshake Sync
                                   │
              ┌────────────────────┴────────────────────┐
              │                                         │
    ┌─────────▼─────────┐                     ┌─────────▼─────────┐
    │   Laptop Device   │                     │   Phone Device    │
    │ (laptop_local.db) │                     │ (phone_local.db)  │
    └───────────────────┘                     └───────────────────┘
```

### Operation Flow

```mermaid
sequenceDiagram
    autonumber
    participant Laptop as Laptop Node (Offline)
    participant Phone as Phone Node (Offline)
    participant Server as Cloud Relay Server

    Note over Laptop,Phone: Internet Disconnected (Airplane Mode)
    Laptop->>Laptop: Edit Title ("Laptop Edits") [LWW] + Priority +10 [PN-Counter]
    Phone->>Phone: Edit Desc ("Phone Edits") [LWW] + Priority +5 [PN-Counter]

    Note over Laptop,Phone: Internet Restored
    Laptop->>Server: HANDSHAKE_REQ (Vector Clock: {laptop: 2})
    Server-->>Laptop: HANDSHAKE_ACK + Server Deltas
    Laptop->>Server: SYNC_DELTA (Laptop Operations Outbox)

    Phone->>Server: HANDSHAKE_REQ (Vector Clock: {phone: 2})
    Server-->>Phone: HANDSHAKE_ACK + Server/Laptop Deltas
    Phone->>Server: SYNC_DELTA (Phone Operations Outbox)

    Note over Laptop,Server: 100% Deterministic CRDT Converged State Reached!
```

---

## 🚀 Quick Start

### Prerequisites
- **Node.js**: v20+ or v24+
- **npm**: v10+

### Installation

```bash
# Clone and install dependencies
git clone https://github.com/habrmnc/Offline-Sync-First-Engine.git
cd Offline-Sync-First-Engine
npm install
```

### Running Integration Tests

Run the automated integration test suite to verify vector clock causality, offline mutations, delta sync negotiation, and state convergence:

```bash
npm test
```

### Starting the Interactive Studio Dashboard

Launch the Web Studio and WebSocket Relay Server:

```bash
npm start
```

Access the interactive visual dashboard at:
👉 **`http://localhost:3008`** (WebSocket Relay on `ws://localhost:7007`)

---

## 📊 Interactive Web Studio Features

- **Dual-Device Live View**: Side-by-side inspection of Laptop and Phone local states.
- **Airplane Mode Simulation**: Toggle internet availability for Laptop and Phone independently to simulate network partitions.
- **Offline Conflict Scenario Engine**: One-click trigger that takes devices offline, performs conflicting CRDT mutations, reconnects, and shows a step-by-step resolution diff.
- **SQLite Log & Handshake Audit**: Inspect raw SQLite operation logs and vector clocks for each device node.

---

## 📁 Repository Structure

```
Offline-Sync-First-Engine/
├── package.json
├── tsconfig.json
├── README.md
├── src/
│   ├── core/
│   │   ├── VectorClock.ts         # Vector Clocks & Hybrid Logical Clocks (HLC)
│   │   ├── CRDT.ts                # CRDT Primitives (LWW-Register, OR-Set, PN-Counter)
│   │   ├── Storage.ts             # Native node:sqlite storage, Outbox & Operation Journal
│   │   ├── SyncEngine.ts          # Core engine, delta handshake negotiation & conflict resolution
│   │   └── NetworkAdapter.ts      # WebSocket transport & network partition simulation
│   ├── server/
│   │   └── RelayServer.ts         # Central cloud relay server & virtual device manager
│   ├── demo/
│   │   └── DemoApp.ts             # AgileSync Task Kanban built on top of SyncEngine
│   ├── test/
│   │   └── SyncEngine.test.ts     # Automated integration test suite
│   └── web/
│       ├── server.ts              # Express web server & REST API endpoints
│       └── public/                # Glassmorphic UI Dashboard (index.html, style.css, app.js)
```

---

## 🛡 License
MIT License. Created as an exploration of advanced distributed systems and offline-first synchronization architecture.
