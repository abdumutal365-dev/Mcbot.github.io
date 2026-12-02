'use strict';

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');
const { BotManager } = require('./bot-manager');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, '.data'));
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const MAX_LOGS = 300;
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

function loadConfig() {
  try {
    const data = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return { username: validUsername(data.username) ? data.username : '', server: typeof data.server === 'string' ? data.server.slice(0, 255) : '', auth: data.auth === 'microsoft' ? 'microsoft' : 'offline', diagnostics: data.diagnostics !== false };
  } catch { return { username: '', server: '', auth: 'offline', diagnostics: true }; }
}
function validUsername(value) { return typeof value === 'string' && /^[A-Za-z0-9_]{1,16}$/.test(value); }
let config = loadConfig();
function saveConfig(next) {
  const temp = `${CONFIG_PATH}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(temp, CONFIG_PATH);
  try { fs.chmodSync(CONFIG_PATH, 0o600); } catch {}
}
const logs = [];
const clients = new Set();
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '8kb' }));
app.use(express.static(path.join(ROOT, 'public'), { etag: true, maxAge: '1h' }));
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8192 });
let manager;

function publish(type, data) {
  const event = { type, data, at: new Date().toISOString() };
  if (type === 'log') { logs.push(event); if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS); }
  const raw = JSON.stringify(event);
  for (const ws of clients) if (ws.readyState === WebSocket.OPEN) ws.send(raw);
}
manager = new BotManager({ emit: (type, data) => publish(type, data), getConfig: () => config });

app.get('/api/state', (_req, res) => res.json({ ...manager.snapshot(), config: { ...config, auth: config.auth }, logs }));
app.put('/api/config', (req, res) => {
  if (manager.state !== 'OFFLINE' && manager.state !== 'ERROR') return res.status(409).json({ error: 'Сначала остановите бота, чтобы изменить настройки.' });
  const { username, server, auth, diagnostics } = req.body || {};
  if (!validUsername(username)) return res.status(400).json({ error: 'Никнейм: от 1 до 16 букв, цифр или подчёркиваний.' });
  if (typeof server !== 'string' || !server.trim() || server.length > 255) return res.status(400).json({ error: 'Укажите адрес сервера длиной до 255 символов.' });
  if (auth !== 'offline' && auth !== 'microsoft') return res.status(400).json({ error: 'Неизвестный режим авторизации.' });
  config = { username, server: server.trim(), auth, diagnostics: diagnostics !== false };
  try { saveConfig(config); } catch (error) { return res.status(500).json({ error: `Не удалось сохранить конфигурацию: ${error.message}` }); }
  publish('config', config);
  res.json({ ok: true, config });
});
app.post('/api/start', async (_req, res) => {
  try { await manager.start(); res.json({ ok: true, state: manager.snapshot() }); }
  catch (error) { res.status(400).json({ error: error.message }); }
});
app.post('/api/stop', async (_req, res) => {
  try { await manager.stop(); res.json({ ok: true, state: manager.snapshot() }); }
  catch (error) { res.status(500).json({ error: error.message }); }
});
app.get('/healthz', (_req, res) => res.json({ ok: true, status: manager.state }));

wss.on('connection', ws => {
  clients.add(ws);
  ws.send(JSON.stringify({ type: 'initial', data: { state: manager.snapshot(), logs, config } }));
  ws.on('close', () => clients.delete(ws));
  ws.on('error', () => clients.delete(ws));
});

const ticker = setInterval(() => publish('tick', manager.snapshot()), 1000);
ticker.unref?.();
const shutdown = async signal => {
  console.log(`Received ${signal}; shutting down.`);
  clearInterval(ticker);
  await manager.stop();
  for (const ws of clients) ws.close(1001, 'Server shutting down');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
};
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
server.listen(PORT, HOST, () => console.log(`AFK bot panel listening on http://${HOST}:${PORT}`));
