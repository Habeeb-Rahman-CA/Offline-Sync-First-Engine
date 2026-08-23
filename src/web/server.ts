import express from 'express';
import http from 'http';
import path from 'path';
import fs from 'fs';
import { RelayServer } from '../server/RelayServer';

const app = express();
const PORT = process.env.PORT || 3008;
const WS_PORT = 7007;
const DATA_DIR = path.join(__dirname, '../../data');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const relayServer = new RelayServer(WS_PORT, DATA_DIR);
relayServer.start();

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Helper to get device node
function getDevice(nodeId: string) {
  if (nodeId === 'server-cloud') {
    return {
      id: 'server-cloud',
      name: 'Cloud Relay Server',
      engine: relayServer.serverEngine,
      demoApp: new (require('../demo/DemoApp').DemoApp)(relayServer.serverEngine),
      isOnline: true,
      messageLog: [],
    };
  }
  return relayServer.devices.get(nodeId);
}

// REST APIs
app.get('/api/status', (req, res) => {
  const result: any[] = [];
  
  for (const [id, dev] of relayServer.devices.entries()) {
    result.push({
      id: dev.id,
      name: dev.name,
      isOnline: dev.isOnline,
      vectorClock: dev.engine.vectorClock.toJSON(),
      pendingOutboxCount: dev.engine.getPendingOutbox().length,
      totalOpsCount: dev.engine.storage.getAllOperations().length,
      tasksCount: dev.demoApp.getTaskIdList().length,
      recentLogs: dev.messageLog.slice(0, 10),
    });
  }

  // Cloud server node
  result.push({
    id: 'server-cloud',
    name: 'Cloud Relay (Server)',
    isOnline: true,
    vectorClock: relayServer.serverEngine.vectorClock.toJSON(),
    pendingOutboxCount: relayServer.serverEngine.getPendingOutbox().length,
    totalOpsCount: relayServer.serverEngine.storage.getAllOperations().length,
    tasksCount: new (require('../demo/DemoApp').DemoApp)(relayServer.serverEngine).getTaskIdList().length,
    recentLogs: [],
  });

  res.json({ nodes: result, wsPort: WS_PORT });
});

app.get('/api/tasks/:nodeId', (req, res) => {
  const dev = getDevice(req.params.nodeId);
  if (!dev) {
    return res.status(404).json({ error: 'Device not found' });
  }
  res.json({ nodeId: dev.id, tasks: dev.demoApp.readAllTasks() });
});

app.post('/api/mutate', (req, res) => {
  const { nodeId, action, taskId, params } = req.body;
  const dev = getDevice(nodeId);
  if (!dev) {
    return res.status(404).json({ error: 'Device not found' });
  }

  try {
    switch (action) {
      case 'create_task':
        dev.demoApp.createTask(
          params.id || `task-${Date.now().toString().slice(-4)}`,
          params.title,
          params.description || '',
          params.status || 'backlog'
        );
        break;
      case 'update_title':
        dev.demoApp.updateTaskTitle(taskId, params.title);
        break;
      case 'update_description':
        dev.demoApp.updateTaskDescription(taskId, params.description);
        break;
      case 'update_status':
        dev.demoApp.updateTaskStatus(taskId, params.status);
        break;
      case 'add_tag':
        dev.demoApp.addTag(taskId, params.tag);
        break;
      case 'add_assignee':
        dev.demoApp.addAssignee(taskId, params.assignee);
        break;
      case 'vote_priority':
        dev.demoApp.votePriority(taskId, params.delta || 1);
        break;
      case 'adjust_hours':
        dev.demoApp.adjustHours(taskId, params.delta || 1);
        break;
      default:
        return res.status(400).json({ error: 'Invalid action' });
    }

    // Auto-push outbox if device is online
    if (dev.isOnline && dev.id !== 'server-cloud') {
      relayServer.syncDeviceWithServer(dev.id);
    }

    res.json({ success: true, task: dev.demoApp.readTask(taskId || params.id) });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/network/toggle', (req, res) => {
  const { nodeId, isOnline } = req.body;
  relayServer.setDeviceOnlineStatus(nodeId, isOnline);
  res.json({ success: true, nodeId, isOnline });
});

app.post('/api/sync', (req, res) => {
  const { nodeId } = req.body;
  if (nodeId) {
    const result = relayServer.syncDeviceWithServer(nodeId);
    res.json({ success: true, ...result });
  } else {
    relayServer.syncAll();
    res.json({ success: true, message: 'All online devices synced' });
  }
});

app.get('/api/operations/:nodeId', (req, res) => {
  const dev = getDevice(req.params.nodeId);
  if (!dev) return res.status(404).json({ error: 'Node not found' });
  res.json({ nodeId: dev.id, operations: dev.engine.storage.getAllOperations() });
});

// Interactive Conflict Scenario Trigger
app.post('/api/scenarios/run-offline-conflict', (req, res) => {
  const laptop = relayServer.devices.get('laptop-node')!;
  const phone = relayServer.devices.get('phone-node')!;

  // 1. Take both devices OFFLINE (Disconnect Internet)
  relayServer.setDeviceOnlineStatus('laptop-node', false);
  relayServer.setDeviceOnlineStatus('phone-node', false);

  const targetTaskId = 'task-1';

  // 2. Laptop modifies task offline
  laptop.demoApp.updateTaskTitle(targetTaskId, 'Offline CRDT Sync Engine (Laptop Version)');
  laptop.demoApp.updateTaskStatus(targetTaskId, 'in_progress');
  laptop.demoApp.votePriority(targetTaskId, 10);
  laptop.demoApp.addTag(targetTaskId, 'laptop-crdt');

  // 3. Phone modifies same task offline concurrently!
  phone.demoApp.updateTaskDescription(targetTaskId, 'Offline edits from Mobile Phone via SQLite & HLC vector clocks.');
  phone.demoApp.votePriority(targetTaskId, 5);
  phone.demoApp.addTag(targetTaskId, 'phone-mobile');
  phone.demoApp.addAssignee(targetTaskId, 'Bob');

  const laptopTaskBeforeSync = laptop.demoApp.readTask(targetTaskId);
  const phoneTaskBeforeSync = phone.demoApp.readTask(targetTaskId);

  // 4. Re-establish Connection (Internet Available)
  relayServer.setDeviceOnlineStatus('laptop-node', true);
  relayServer.setDeviceOnlineStatus('phone-node', true);

  // 5. Trigger Sync Protocol
  relayServer.syncAll();

  const laptopTaskAfterSync = laptop.demoApp.readTask(targetTaskId);
  const phoneTaskAfterSync = phone.demoApp.readTask(targetTaskId);

  res.json({
    success: true,
    scenario: 'Offline Conflict & CRDT Merge',
    beforeSync: {
      laptop: laptopTaskBeforeSync,
      phone: phoneTaskBeforeSync,
    },
    afterSync: {
      laptop: laptopTaskAfterSync,
      phone: phoneTaskAfterSync,
      isConverged: JSON.stringify(laptopTaskAfterSync) === JSON.stringify(phoneTaskAfterSync),
    },
  });
});

const server = http.createServer(app);
server.listen(PORT, () => {
  console.log(`=======================================================`);
  console.log(`🚀 Offline-First Sync Engine running on http://localhost:${PORT}`);
  console.log(`⚡ WebSocket Sync Relay listening on port ${WS_PORT}`);
  console.log(`=======================================================`);
});
