'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseServerAddress, resolveServerAddress } = require('../src/server-address');

test('parses host with and without port', () => {
  assert.deepEqual(parseServerAddress('server.aternos.me'), { host: 'server.aternos.me', port: undefined });
  assert.deepEqual(parseServerAddress('server.aternos.me:11111'), { host: 'server.aternos.me', port: 11111 });
  assert.deepEqual(parseServerAddress('192.168.1.100'), { host: '192.168.1.100', port: undefined });
  assert.deepEqual(parseServerAddress('192.168.1.100:25565'), { host: '192.168.1.100', port: 25565 });
  assert.deepEqual(parseServerAddress('[::1]:25565'), { host: '::1', port: 25565 });
});

test('rejects malformed hosts and ports', () => {
  for (const value of ['', 'https://example.net', 'host:0', 'host:65536', 'host:abc', 'a host', '256.300.1.2']) assert.throws(() => parseServerAddress(value));
});

test('explicit port and IP skip SRV; hostname uses SRV', async () => {
  const resolver = { resolveSrv: async name => { assert.equal(name, '_minecraft._tcp.example.net'); return [{ name: 'node.example.net.', port: 24454, priority: 1, weight: 5 }]; } };
  assert.deepEqual(await resolveServerAddress('example.net:25570', resolver), { host: 'example.net', port: 25570, source: 'explicit' });
  assert.deepEqual(await resolveServerAddress('127.0.0.1', resolver), { host: '127.0.0.1', port: 25565, source: 'default' });
  assert.deepEqual(await resolveServerAddress('example.net', resolver), { host: 'node.example.net', port: 24454, source: 'srv' });
});

test('missing SRV falls back to default port', async () => {
  const resolver = { resolveSrv: async () => { const error = new Error('no data'); error.code = 'ENODATA'; throw error; } };
  assert.deepEqual(await resolveServerAddress('example.net', resolver), { host: 'example.net', port: 25565, source: 'default' });
});
