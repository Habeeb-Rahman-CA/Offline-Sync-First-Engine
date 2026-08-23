// App State
let activeLogTab = 'laptop-node';

document.addEventListener('DOMContentLoaded', () => {
  initEventListeners();
  refreshDashboard();
  // Poll state every 2 seconds for high responsiveness
  setInterval(refreshDashboard, 2000);
});

function initEventListeners() {
  document.getElementById('toggle-online-laptop').addEventListener('change', (e) => {
    toggleDeviceNetwork('laptop-node', e.target.checked);
  });

  document.getElementById('toggle-online-phone').addEventListener('change', (e) => {
    toggleDeviceNetwork('phone-node', e.target.checked);
  });

  document.getElementById('btn-run-scenario').addEventListener('click', runOfflineScenario);
  document.getElementById('btn-sync-all').addEventListener('click', forceSyncAll);
  document.getElementById('btn-view-logs').addEventListener('click', openLogsModal);
}

async function refreshDashboard() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();

    const laptopNode = data.nodes.find(n => n.id === 'laptop-node');
    const phoneNode = data.nodes.find(n => n.id === 'phone-node');
    const serverNode = data.nodes.find(n => n.id === 'server-cloud');

    if (laptopNode) updateDeviceCard('laptop', laptopNode);
    if (phoneNode) updateDeviceCard('phone', phoneNode);

    if (serverNode) {
      document.getElementById('vc-server').innerText = `VC: ${JSON.stringify(serverNode.vectorClock)}`;
    }

    // Refresh task items on both cards
    refreshTasks('laptop-node', 'tasks-laptop');
    refreshTasks('phone-node', 'tasks-phone');
  } catch (err) {
    console.error('Error refreshing dashboard:', err);
  }
}

function updateDeviceCard(deviceKey, nodeData) {
  const card = document.getElementById(`card-${deviceKey}`);
  const statusText = document.getElementById(`status-text-${deviceKey}`);
  const toggle = document.getElementById(`toggle-online-${deviceKey}`);
  const line = document.getElementById(`line-${deviceKey}`);

  // Online / Offline state
  toggle.checked = nodeData.isOnline;
  if (nodeData.isOnline) {
    card.classList.remove('offline');
    statusText.innerText = 'ONLINE';
    statusText.className = 'status-label online';
    if (line) line.querySelector('.line-status').className = 'line-status online';
  } else {
    card.classList.add('offline');
    statusText.innerText = 'INTERNET UNAVAILABLE';
    statusText.className = 'status-label offline';
    if (line) line.querySelector('.line-status').className = 'line-status offline';
  }

  // Telemetry
  document.getElementById(`vc-${deviceKey}`).innerText = JSON.stringify(nodeData.vectorClock);
  document.getElementById(`outbox-${deviceKey}`).innerText = `${nodeData.pendingOutboxCount} ops`;
  document.getElementById(`totalops-${deviceKey}`).innerText = nodeData.totalOpsCount;
}

async function refreshTasks(nodeId, containerId) {
  try {
    const res = await fetch(`/api/tasks/${nodeId}`);
    const data = await res.json();
    const container = document.getElementById(containerId);

    if (!data.tasks || data.tasks.length === 0) {
      container.innerHTML = '<div class="empty-state">No local SQLite task items found.</div>';
      return;
    }

    container.innerHTML = data.tasks.map(t => renderTaskCard(nodeId, t)).join('');
  } catch (err) {
    console.error(`Error loading tasks for ${nodeId}:`, err);
  }
}

function renderTaskCard(nodeId, task) {
  const assigneesHtml = task.assignees.map(a => `<span class="meta-chip assignee"><i class="fi fi-rr-user"></i> ${escapeHtml(a)}</span>`).join('');
  const tagsHtml = task.tags.map(tag => `<span class="meta-chip tag"><i class="fi fi-rr-tag"></i> ${escapeHtml(tag)}</span>`).join('');

  return `
    <div class="task-item-card">
      <div class="task-top">
        <div class="task-title">${escapeHtml(task.title)}</div>
        <span class="status-badge ${task.status}">${task.status.replace('_', ' ')}</span>
      </div>

      <div class="task-desc">${escapeHtml(task.description || 'No description set.')}</div>

      <div class="task-crdt-meta">
        <span class="meta-chip counter" title="PN-Counter Score">
          <i class="fi fi-rr-angle-up"></i> Priority: <strong>${task.priorityScore}</strong>
        </span>
        <span class="meta-chip counter" title="PN-Counter Hours">
          <i class="fi fi-rr-clock"></i> Est: <strong>${task.estimatedHours}h</strong>
        </span>
        ${assigneesHtml}
        ${tagsHtml}
      </div>

      <div class="task-actions">
        <button class="action-btn" onclick="promptEditTitle('${nodeId}', '${task.id}', '${escapeHtml(task.title)}')">
          <i class="fi fi-rr-edit"></i> Title
        </button>
        <button class="action-btn" onclick="mutate('${nodeId}', 'vote_priority', '${task.id}', { delta: 1 })">
          <i class="fi fi-rr-add"></i> Priority
        </button>
        <button class="action-btn" onclick="promptAddTag('${nodeId}', '${task.id}')">
          <i class="fi fi-rr-plus-small"></i> Tag
        </button>
        <button class="action-btn" onclick="promptAddAssignee('${nodeId}', '${task.id}')">
          <i class="fi fi-rr-user-add"></i> Assignee
        </button>
        <button class="action-btn" onclick="toggleTaskStatus('${nodeId}', '${task.id}', '${task.status}')">
          <i class="fi fi-rr-arrow-right"></i> Move Status
        </button>
      </div>
    </div>
  `;
}

// Network Toggle
async function toggleDeviceNetwork(nodeId, isOnline) {
  try {
    await fetch('/api/network/toggle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId, isOnline }),
    });

    logFeed(`Network status for ${nodeId} changed to ${isOnline ? 'ONLINE' : 'OFFLINE (Airplane Mode)'}`, 'sys');
    refreshDashboard();
  } catch (err) {
    console.error('Error toggling network:', err);
  }
}

// Mutate Function
async function mutate(nodeId, action, taskId, params = {}) {
  try {
    const res = await fetch('/api/mutate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nodeId, action, taskId, params }),
    });
    const data = await res.json();
    if (data.success) {
      logFeed(`Mutation executed on [${nodeId}]: ${action} (${taskId})`, 'out');
      refreshDashboard();
    }
  } catch (err) {
    console.error('Mutation error:', err);
  }
}

// Action Prompts
function promptEditTitle(nodeId, taskId, currentTitle) {
  const newTitle = prompt('Enter new task title:', currentTitle);
  if (newTitle && newTitle !== currentTitle) {
    mutate(nodeId, 'update_title', taskId, { title: newTitle });
  }
}

function promptAddTag(nodeId, taskId) {
  const tag = prompt('Enter tag name:');
  if (tag) {
    mutate(nodeId, 'add_tag', taskId, { tag: tag.trim() });
  }
}

function promptAddAssignee(nodeId, taskId) {
  const assignee = prompt('Enter assignee name:');
  if (assignee) {
    mutate(nodeId, 'add_assignee', taskId, { assignee: assignee.trim() });
  }
}

function toggleTaskStatus(nodeId, taskId, currentStatus) {
  const nextMap = {
    backlog: 'in_progress',
    in_progress: 'done',
    done: 'backlog',
  };
  mutate(nodeId, 'update_status', taskId, { status: nextMap[currentStatus] || 'backlog' });
}

function openNewTaskModal(nodeId) {
  const title = prompt('Enter new item title:');
  if (!title) return;
  const description = prompt('Enter description (optional):') || '';

  mutate(nodeId, 'create_task', null, {
    id: `task-${Date.now().toString().slice(-4)}`,
    title: title.trim(),
    description: description.trim(),
    status: 'backlog',
  });
}

async function forceSyncAll() {
  try {
    const res = await fetch('/api/sync', { method: 'POST' });
    const data = await res.json();
    logFeed(`Manual sync triggered: ${data.message || 'Complete'}`, 'in');
    refreshDashboard();
  } catch (err) {
    console.error('Sync error:', err);
  }
}

// Scenario Trigger
async function runOfflineScenario() {
  logFeed('Executing Offline Conflict Scenario...', 'sys');
  try {
    const res = await fetch('/api/scenarios/run-offline-conflict', { method: 'POST' });
    const data = await res.json();

    renderScenarioModal(data);
    openModal('modal-scenario');
    refreshDashboard();
  } catch (err) {
    console.error('Scenario error:', err);
  }
}

function renderScenarioModal(data) {
  const content = document.getElementById('modal-scenario-content');
  const b = data.beforeSync;
  const a = data.afterSync;

  content.innerHTML = `
    <div class="converged-banner">
      <i class="fi fi-rr-check-circle"></i>
      <span>State Converged Successfully! Converged State match: ${a.isConverged ? 'TRUE (100% Deterministic)' : 'FALSE'}</span>
    </div>

    <div class="diff-grid">
      <div class="diff-box">
        <h4><i class="fi fi-rr-laptop"></i> Laptop Offline Mutations</h4>
        <p><strong>Title:</strong> ${escapeHtml(b.laptop.title)}</p>
        <p><strong>Status:</strong> ${b.laptop.status}</p>
        <p><strong>Priority Score:</strong> ${b.laptop.priorityScore}</p>
        <p><strong>Tags:</strong> ${b.laptop.tags.join(', ')}</p>
      </div>
      <div class="diff-box">
        <h4><i class="fi fi-rr-mobile-button"></i> Phone Offline Mutations</h4>
        <p><strong>Description:</strong> ${escapeHtml(b.phone.description)}</p>
        <p><strong>Priority Score:</strong> ${b.phone.priorityScore}</p>
        <p><strong>Tags:</strong> ${b.phone.tags.join(', ')}</p>
        <p><strong>Assignees:</strong> ${b.phone.assignees.join(', ')}</p>
      </div>
    </div>

    <div class="diff-box" style="border-color: var(--accent-cyan);">
      <h4 style="color: var(--accent-cyan);"><i class="fi fi-rr-refresh"></i> Converged CRDT State (After Sync Engine Handshake)</h4>
      <p><strong>Title (LWW-Register):</strong> "${escapeHtml(a.laptop.title)}"</p>
      <p><strong>Description (LWW-Register):</strong> "${escapeHtml(a.laptop.description)}"</p>
      <p><strong>Priority Score (PN-Counter Sum):</strong> ${a.laptop.priorityScore} (Laptop +10, Phone +5 = +15 sum)</p>
      <p><strong>Union Tags (OR-Set):</strong> ${a.laptop.tags.map(t => `<span class="meta-chip tag">${escapeHtml(t)}</span>`).join(' ')}</p>
      <p><strong>Assignees (OR-Set):</strong> ${a.laptop.assignees.map(x => `<span class="meta-chip assignee">${escapeHtml(x)}</span>`).join(' ')}</p>
    </div>
  `;
}

// Log Modal
async function openLogsModal() {
  openModal('modal-logs');
  loadLogTable(activeLogTab);
}

function switchLogTab(nodeId) {
  activeLogTab = nodeId;
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.classList.toggle('active', btn.innerText.toLowerCase().includes(nodeId.split('-')[0]));
  });
  loadLogTable(nodeId);
}

async function loadLogTable(nodeId) {
  const container = document.getElementById('log-table-container');
  container.innerHTML = '<div class="empty-state">Loading SQLite operation journal...</div>';

  try {
    const res = await fetch(`/api/operations/${nodeId}`);
    const data = await res.json();

    if (!data.operations || data.operations.length === 0) {
      container.innerHTML = '<div class="empty-state">No operations in SQLite log.</div>';
      return;
    }

    const rows = data.operations.map(op => `
      <tr>
        <td><code>${op.opId.slice(-10)}</code></td>
        <td><strong>${op.opType}</strong></td>
        <td>${op.entityType}:${op.entityId} (${op.field || '-'})</td>
        <td>${op.val !== undefined ? JSON.stringify(op.val) : '-'}</td>
        <td><small>${op.hlc.millis}-${op.hlc.counter} (${op.hlc.nodeId})</small></td>
        <td><code>${JSON.stringify(op.vectorClock)}</code></td>
      </tr>
    `).join('');

    container.innerHTML = `
      <table class="log-table">
        <thead>
          <tr>
            <th>Op ID</th>
            <th>Type</th>
            <th>Entity & Field</th>
            <th>Value</th>
            <th>HLC Timestamp</th>
            <th>Vector Clock</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    `;
  } catch (err) {
    console.error('Error loading logs:', err);
  }
}

// UI Helpers
function logFeed(text, type = 'sys') {
  const feed = document.getElementById('feed-list');
  const time = new Date().toLocaleTimeString().split(' ')[0];
  const item = document.createElement('div');
  item.className = `feed-item ${type}`;
  item.innerText = `[${time}] ${text}`;
  feed.prepend(item);
}

function openModal(id) {
  document.getElementById(id).classList.add('open');
}

function closeModal(id) {
  document.getElementById(id).classList.remove('open');
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
