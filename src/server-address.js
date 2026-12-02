'use strict';

const dns = require('node:dns').promises;
const net = require('node:net');

const DEFAULT_PORT = 25565;

function parseServerAddress(input) {
  if (typeof input !== 'string' || !input.trim()) throw new Error('Введите адрес сервера.');
  let value = input.trim();
  if (/^[a-z]+:\/\//i.test(value)) throw new Error('Укажите только хост или хост:порт, без схемы URL.');
  if (/[\s/@?#]/.test(value)) throw new Error('Адрес содержит недопустимые символы.');
  let host;
  let port;

  if (value.startsWith('[')) {
    const match = value.match(/^\[([0-9a-f:.]+)\](?::(\d+))?$/i);
    if (!match || net.isIP(match[1]) !== 6) throw new Error('Некорректный IPv6-адрес.');
    host = match[1];
    port = match[2] ? Number(match[2]) : undefined;
  } else {
    const colons = (value.match(/:/g) || []).length;
    if (colons > 1) {
      if (net.isIP(value) !== 6) throw new Error('Для IPv6 с портом используйте формат [адрес]:порт.');
      host = value;
    } else if (colons === 1) {
      const idx = value.lastIndexOf(':');
      host = value.slice(0, idx);
      const rawPort = value.slice(idx + 1);
      if (!/^\d+$/.test(rawPort)) throw new Error('Порт должен быть числом от 1 до 65535.');
      port = Number(rawPort);
    } else host = value;
  }

  if (!host || (!net.isIP(host) && !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(host))) {
    throw new Error('Некорректное имя хоста или IP-адрес.');
  }
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Порт должен быть от 1 до 65535.');
  return { host, port };
}

async function resolveServerAddress(input, resolver = dns) {
  const parsed = parseServerAddress(input);
  if (parsed.port !== undefined || net.isIP(parsed.host)) return { ...parsed, port: parsed.port || DEFAULT_PORT, source: parsed.port ? 'explicit' : 'default' };
  try {
    const records = await resolver.resolveSrv(`_minecraft._tcp.${parsed.host}`);
    const usable = records.filter(r => Number.isInteger(r.port) && r.port > 0 && r.port <= 65535).sort((a, b) => a.priority - b.priority);
    if (usable.length) return { host: usable[0].name.replace(/\.$/, ''), port: usable[0].port, source: 'srv' };
  } catch (error) {
    if (!['ENODATA', 'ENOTFOUND', 'ESERVFAIL', 'ETIMEOUT', 'ECONNREFUSED'].includes(error.code)) {
      if (error.code === 'ECANCELLED') throw new Error('Поиск DNS SRV был отменён.');
    }
  }
  return { ...parsed, port: DEFAULT_PORT, source: 'default' };
}

module.exports = { DEFAULT_PORT, parseServerAddress, resolveServerAddress };
