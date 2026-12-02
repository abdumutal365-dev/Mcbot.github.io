'use strict';
const $ = id => document.getElementById(id);
const form = $('settings-form');
const logBox = $('logs');
const MAX_VISIBLE_LOGS = 300;
let state = {};
let currentLogs = [];

function formatUptime(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
}
function notify(message, error = false) {
  const el = $('notice'); el.textContent = message || ''; el.classList.toggle('is-error', error); el.classList.toggle('is-success', !!message && !error);
}
function addLog(entry) {
  currentLogs.push(entry); if (currentLogs.length > MAX_VISIBLE_LOGS) currentLogs.shift(); renderLogs();
}
function renderLogs() {
  logBox.replaceChildren();
  if (!currentLogs.length) { const empty = document.createElement('div'); empty.className = 'empty'; empty.textContent = 'Логи появятся после запуска.'; logBox.append(empty); return; }
  for (const event of [...currentLogs].reverse()) {
    const row = document.createElement('div'); row.className = `log-row level-${event.data?.level || 'info'}`;
    const time = document.createElement('time'); time.textContent = new Date(event.at).toLocaleTimeString();
    const level = document.createElement('span'); level.className = 'log-level'; level.textContent = (event.data?.level || 'info').toUpperCase();
    const msg = document.createElement('span'); msg.className = 'log-message'; msg.textContent = event.data?.message || '';
    row.append(time, level, msg); logBox.append(row);
  }
}
function render(s) {
  state = s;
  const status = $('status'); const label = status.querySelector('span');
  label.textContent = s.status || 'OFFLINE'; status.className = `status-pill status-${(s.status || 'OFFLINE').toLowerCase()}`;
  $('metric-name').textContent = s.nickname || '—'; $('metric-server').textContent = s.server || '—';
  $('metric-version').textContent = s.serverInfo?.version || (s.status === 'ONLINE' ? 'Не определена библиотекой' : 'Ожидание');
  $('metric-protocol').textContent = s.serverInfo?.protocol ?? '—';
  $('metric-uptime').textContent = formatUptime(s.uptimeMs || 0);
  $('metric-connects').textContent = s.connects ?? 0; $('metric-disconnects').textContent = s.disconnects ?? 0;
  $('start').disabled = !['OFFLINE', 'ERROR'].includes(s.status); $('stop').disabled = ['OFFLINE', 'STOPPING'].includes(s.status);
  for (const input of form.elements) if (input.name) input.disabled = !['OFFLINE', 'ERROR'].includes(s.status);
  const error = $('error-box'); error.classList.toggle('hidden', !s.lastError); error.textContent = s.lastError ? `Последняя ошибка: ${s.lastError}` : '';
}
async function api(url, method = 'GET', body) {
  const response = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => ({})); if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`); return data;
}
form.addEventListener('submit', async event => {
  event.preventDefault(); notify('');
  try {
    const result = await api('/api/config', 'PUT', { server: $('server').value, username: $('username').value, auth: $('auth').value });
    $('metric-server').textContent = result.config.server; $('metric-name').textContent = result.config.username; notify('Настройки сохранены.');
  } catch (error) { notify(error.message, true); }
});
$('start').addEventListener('click', async () => { notify(''); try { await api('/api/start', 'POST', {}); notify('Запрос на подключение отправлен.'); } catch (e) { notify(e.message, true); } });
$('stop').addEventListener('click', async () => { notify(''); try { await api('/api/stop', 'POST', {}); notify('Бот остановлен.'); } catch (e) { notify(e.message, true); } });
$('clear-logs').addEventListener('click', () => { currentLogs = []; renderLogs(); });
function connect() {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${scheme}//${location.host}/ws`);
  ws.addEventListener('open', () => { $('socket').classList.add('connected'); $('socket').lastChild.textContent = ' Панель подключена'; });
  ws.addEventListener('close', () => { $('socket').classList.remove('connected'); $('socket').lastChild.textContent = ' Переподключение…'; setTimeout(connect, 2000); });
  ws.addEventListener('error', () => ws.close());
  ws.addEventListener('message', event => {
    try {
      const packet = JSON.parse(event.data);
      if (packet.type === 'initial') {
        render(packet.data.state); currentLogs = packet.data.logs || []; renderLogs();
        $('server').value = packet.data.config.server || ''; $('username').value = packet.data.config.username || ''; $('auth').value = packet.data.config.auth || 'offline';
      } else if (packet.type === 'state' || packet.type === 'tick') render(packet.data);
      else if (packet.type === 'log') addLog(packet);
      else if (packet.type === 'config') { $('server').value = packet.data.server; $('username').value = packet.data.username; $('auth').value = packet.data.auth; }
    } catch {}
  });
}
api('/api/state').then(data => { render(data); $('server').value = data.config.server || ''; $('username').value = data.config.username || ''; $('auth').value = data.config.auth || 'offline'; currentLogs = data.logs || []; renderLogs(); }).catch(e => notify(e.message, true));
connect();
setInterval(() => { if (state.status === 'ONLINE' && state.startedAt) $('metric-uptime').textContent = formatUptime(Date.now() - state.startedAt); }, 1000);
