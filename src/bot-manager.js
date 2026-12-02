'use strict';

const mineflayer = require('mineflayer');
const { resolveServerAddress } = require('./server-address');

const MAX_RETRIES = 3;
const RETRY_BASE_MS = 2500;
const RETRY_MAX_MS = 30000;
const TERMINAL = /banned|ban|whitelist|not on the whitelist|not whitelisted|not authenticated|authentication|invalid session|access denied|you are not allowed|server is full|к этому серверу нет доступа|забан|белом списке/i;

class BotManager {
  constructor({ emit, getConfig }) {
    this.emit = emit;
    this.getConfig = getConfig;
    this.bot = null;
    this.state = 'OFFLINE';
    this.startedAt = null;
    this.connects = 0;
    this.disconnects = 0;
    this.retries = 0;
    this.generation = 0;
    this.retryTimer = null;
    this.intentionalStop = false;
    this.lastError = null;
    this.serverInfo = null;
  }

  snapshot() {
    return {
      status: this.state,
      nickname: this.getConfig().username,
      server: this.getConfig().server,
      startedAt: this.startedAt,
      uptimeMs: this.startedAt && this.state === 'ONLINE' ? Date.now() - this.startedAt : 0,
      connects: this.connects,
      disconnects: this.disconnects,
      retries: this.retries,
      serverInfo: this.serverInfo,
      lastError: this.lastError
    };
  }

  async start() {
    if (this.state !== 'OFFLINE' && this.state !== 'ERROR') throw new Error('Бот уже запущен или подключается.');
    const config = this.getConfig();
    if (!config.server || !config.username) throw new Error('Сначала сохраните адрес сервера и никнейм.');
    this.intentionalStop = false;
    this.retries = 0;
    this.lastError = null;
    const gen = ++this.generation;
    await this.connect(gen);
    return this.snapshot();
  }

  async connect(gen) {
    if (gen !== this.generation || this.intentionalStop) return;
    this.state = this.retries ? 'RECONNECTING' : 'RESOLVING';
    this.emit('state', this.snapshot());
    let target;
    try {
      target = await resolveServerAddress(this.getConfig().server);
      if (gen !== this.generation || this.intentionalStop) return;
      this.state = this.retries ? 'RECONNECTING' : 'CONNECTING';
      this.emit('log', { level: 'info', message: `Подключение к ${target.host}:${target.port} (${target.source})` });
      const config = this.getConfig();
      const auth = config.auth === 'microsoft' ? 'microsoft' : 'offline';
      const bot = mineflayer.createBot({
        host: target.host,
        port: target.port,
        username: config.username,
        auth,
        version: 'auto',
        hideErrors: false,
        checkTimeoutInterval: 30000,
        profilesFolder: process.env.MINECRAFT_PROFILES_DIR || '.data/profiles'
      });
      this.bot = bot;
      bot.once('login', () => {
        if (gen !== this.generation) return;
        this.emit('log', { level: 'info', message: 'Успешная авторизация протокола; ожидается появление в мире.' });
      });
      bot.once('spawn', () => {
        if (gen !== this.generation) return;
        this.state = 'ONLINE';
        this.startedAt = Date.now();
        this.connects++;
        this.serverInfo = this.readServerInfo(bot, target);
        this.emit('state', this.snapshot());
        this.emit('log', { level: 'success', message: 'Бот появился в игровом мире. Статус ONLINE.' });
      });
      bot.on('kicked', (reason, loggedIn) => {
        const detail = typeof reason === 'string' ? reason : JSON.stringify(reason);
        this.lastError = `Отключён сервером: ${detail}`;
        this.emit('log', { level: 'error', message: `${this.lastError}${loggedIn ? ' (после входа)' : ''}` });
      });
      bot.on('error', error => {
        if (gen !== this.generation) return;
        this.lastError = error.message || String(error);
        this.emit('log', { level: 'error', message: `Ошибка подключения: ${this.lastError}` });
      });
      bot.on('end', reason => {
        if (gen !== this.generation) return;
        this.bot = null;
        this.disconnects++;
        const message = String(reason || this.lastError || 'Соединение завершено');
        this.emit('log', { level: 'warn', message: `Соединение закрыто: ${message}` });
        this.onDisconnect(gen, message);
      });
      bot._client?.on('connect', () => {});
    } catch (error) {
      if (gen !== this.generation) return;
      this.lastError = error.message || String(error);
      this.emit('log', { level: 'error', message: `Не удалось начать соединение: ${this.lastError}` });
      this.onDisconnect(gen, this.lastError);
    }
  }

  readServerInfo(bot, target) {
    let protocol = null;
    try { protocol = bot._client?.version; } catch {}
    let version = null;
    try { version = bot.version || bot._client?.minecraftVersion || null; } catch {}
    return { version, protocol, host: target.host, port: target.port, addressSource: target.source };
  }

  onDisconnect(gen, reason) {
    if (this.intentionalStop || gen !== this.generation) {
      this.state = 'OFFLINE';
      this.startedAt = null;
      this.emit('state', this.snapshot());
      return;
    }
    const terminal = TERMINAL.test(reason) || TERMINAL.test(this.lastError || '');
    if (!terminal && this.retries < MAX_RETRIES) {
      const delay = Math.min(RETRY_BASE_MS * (2 ** this.retries), RETRY_MAX_MS);
      this.retries++;
      this.state = 'RECONNECTING';
      this.startedAt = null;
      this.emit('state', this.snapshot());
      this.emit('log', { level: 'warn', message: `Временная ошибка; повтор ${this.retries}/${MAX_RETRIES} через ${Math.round(delay / 1000)} с.` });
      this.retryTimer = setTimeout(() => { this.retryTimer = null; void this.connect(gen); }, delay);
      this.retryTimer.unref?.();
    } else {
      this.state = terminal ? 'ERROR' : 'OFFLINE';
      this.startedAt = null;
      if (terminal) this.emit('log', { level: 'error', message: 'Повторные подключения остановлены: похоже на запрет доступа или постоянную ошибку.' });
      else this.emit('log', { level: 'error', message: `Достигнут лимит повторов (${MAX_RETRIES}); бот остановлен.` });
      this.emit('state', this.snapshot());
    }
  }

  async stop() {
    this.intentionalStop = true;
    this.generation++;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const bot = this.bot;
    this.bot = null;
    this.state = 'STOPPING';
    this.emit('state', this.snapshot());
    if (bot) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 2000);
        timer.unref?.();
        bot.once('end', () => { clearTimeout(timer); resolve(); });
        try { bot.quit('Stopped from control panel'); } catch { try { bot._client?.end('Stopped'); } catch {} }
      });
    }
    this.startedAt = null;
    this.state = 'OFFLINE';
    this.emit('state', this.snapshot());
    this.emit('log', { level: 'info', message: 'Бот остановлен.' });
    return this.snapshot();
  }
}

module.exports = { BotManager, MAX_RETRIES };
