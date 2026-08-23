import { VectorClock, HybridLogicalClock } from '../core/VectorClock';
import { SyncEngine } from '../core/SyncEngine';
import { DemoApp } from '../demo/DemoApp';
import path from 'path';
import fs from 'fs';

async function runTests() {
  console.log('🧪 Running Offline-First Sync Engine Integration Tests...\n');

  const testDir = path.join(__dirname, '../../test_data');
  if (fs.existsSync(testDir)) {
    fs.rmSync(testDir, { recursive: true, force: true });
  }
  fs.mkdirSync(testDir, { recursive: true });

  // Test 1: Vector Clock Causality
  console.log('1️⃣ Testing Vector Clock Causality Rules...');
  const vcA = new VectorClock({ nodeA: 1, nodeB: 0 });
  const vcB = new VectorClock({ nodeA: 0, nodeB: 2 });
  const relation = VectorClock.compare(vcA.clock, vcB.clock);
  console.log(`   vcA: ${JSON.stringify(vcA.clock)}, vcB: ${JSON.stringify(vcB.clock)} => Relation: ${relation}`);
  if (relation !== 'CONCURRENT') {
    throw new Error(`Expected CONCURRENT but got ${relation}`);
  }
  console.log('   ✅ Vector Clock test passed!');

  // Test 2: Dual Device Offline Mutations & Handshake Sync
  console.log('\n2️⃣ Testing Dual Device (Laptop & Phone) Offline Mutations & Reconciliation...');
  const laptopDb = path.join(testDir, 'laptop.db');
  const phoneDb = path.join(testDir, 'phone.db');
  const serverDb = path.join(testDir, 'server.db');

  const laptopEngine = new SyncEngine('laptop-node', laptopDb);
  const phoneEngine = new SyncEngine('phone-node', phoneDb);
  const serverEngine = new SyncEngine('server-cloud', serverDb);

  const laptopApp = new DemoApp(laptopEngine);
  const phoneApp = new DemoApp(phoneEngine);

  // Both devices start offline, create same initial item
  laptopApp.createTask('task-100', 'Distributed Engine Design', 'Initial description', 'backlog');
  
  // Handshake sync initial task to phone & server
  const hReq1 = laptopEngine.createHandshakeRequest();
  const sAck1 = serverEngine.handleHandshakeRequest(hReq1.vectorClock, hReq1.senderNodeId);
  serverEngine.applyBatch(hReq1.vectorClock ? laptopEngine.storage.getAllOperations() : []);
  phoneEngine.applyBatch(laptopEngine.storage.getAllOperations());

  console.log('   Initial synced item created across all nodes.');

  // DISCONNECT INTERNET (Offline Mode)
  console.log('   📡 Disconnecting Laptop & Phone (Internet Unavailable)...');

  // Laptop modifies task offline
  laptopApp.updateTaskTitle('task-100', 'Laptop: High-Performance Engine');
  laptopApp.updateTaskStatus('task-100', 'in_progress');
  laptopApp.votePriority('task-100', 10);
  laptopApp.addTag('task-100', 'crdt-laptop');

  // Phone modifies task offline concurrently
  phoneApp.updateTaskDescription('task-100', 'Phone: SQLite Vector Clock Journal');
  phoneApp.votePriority('task-100', 5);
  phoneApp.addTag('task-100', 'sqlite-phone');
  phoneApp.addAssignee('task-100', 'Charlie');

  const laptopTaskOffline = laptopApp.readTask('task-100');
  const phoneTaskOffline = phoneApp.readTask('task-100');

  console.log('   Laptop offline state title:', laptopTaskOffline.title, '| Priority:', laptopTaskOffline.priorityScore);
  console.log('   Phone offline state desc:', phoneTaskOffline.description, '| Priority:', phoneTaskOffline.priorityScore);

  // RECONNECT INTERNET (Reconnection & Handshake)
  console.log('\n   🌐 Reconnecting Internet & Executing Sync Negotiation...');

  // Laptop -> Server handshake
  const laptopAck = serverEngine.handleHandshakeRequest(laptopEngine.vectorClock.toJSON(), 'laptop-node');
  laptopEngine.applyBatch(laptopAck.operations || []);
  const laptopOutbox = laptopEngine.getPendingOutbox();
  serverEngine.applyBatch(laptopOutbox);

  // Phone -> Server handshake
  const phoneAck = serverEngine.handleHandshakeRequest(phoneEngine.vectorClock.toJSON(), 'phone-node');
  phoneEngine.applyBatch(phoneAck.operations || []);
  const phoneOutbox = phoneEngine.getPendingOutbox();
  serverEngine.applyBatch(phoneOutbox);

  // Re-broadcast all server ops back to Laptop & Phone
  const finalServerOps = serverEngine.storage.getAllOperations();
  laptopEngine.applyBatch(finalServerOps);
  phoneEngine.applyBatch(finalServerOps);

  const laptopFinal = laptopApp.readTask('task-100');
  const phoneFinal = phoneApp.readTask('task-100');

  console.log('\n   Merged Laptop Task:', JSON.stringify(laptopFinal));
  console.log('   Merged Phone Task :', JSON.stringify(phoneFinal));

  if (JSON.stringify(laptopFinal) !== JSON.stringify(phoneFinal)) {
    throw new Error('State convergence failed! Laptop and Phone states do not match.');
  }

  if (laptopFinal.priorityScore !== 15) {
    throw new Error(`Expected priorityScore 15 (10 + 5) but got ${laptopFinal.priorityScore}`);
  }

  console.log('\n✅ ALL INTEGRATION TESTS PASSED PERFECTLY!');

  // Cleanup test files
  laptopEngine.storage.close();
  phoneEngine.storage.close();
  serverEngine.storage.close();
  fs.rmSync(testDir, { recursive: true, force: true });
}

runTests().catch(err => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
