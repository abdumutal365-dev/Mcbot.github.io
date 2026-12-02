'use strict'

const mineflayer = require('mineflayer')
const http = require('node:http')

// Render supplies PORT. Minecraft connection settings are configured in
// Render -> Environment, not hard-coded into this file.
const HOST = process.env.MC_HOST
const MC_PORT = Number.parseInt(process.env.MC_PORT || '25565', 10)
const MC_VERSION = process.env.MC_VERSION || '26.2'
const USERNAME = process.env.MC_USERNAME || 'AFK_Bot'
const WEB_PORT = Number.parseInt(process.env.PORT || '3000', 10)

let status = 'starting'
let lastError = null
let lastDisconnect = null
let reconnectAttempt = 0
let reconnectTimer = null
let currentBot = null
let stopping = false

function publicStatus() {
  return {
    service: 'mc-afk-bot',
    status,
    minecraft: {
      host: HOST || null,
      port: Number.isFinite(MC_PORT) ? MC_PORT : null,
      version: MC_VERSION,
      username: USERNAME
    },
    lastError,
    lastDisconnect,
    reconnectAttempt
  }
}

// Small health/status page for Render and manual checks.
const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/') {
    const body = JSON.stringify(publicStatus(), null, 2)
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    })
    return res.end(body)
  }

  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
  res.end('Not found')
})

server.listen(WEB_PORT, '0.0.0.0', () => {
  console.log(`Status page listening on port ${WEB_PORT}`)
})

server.on('error', (error) => {
  console.error('HTTP server error:', error.message)
})

function scheduleReconnect(reason) {
  if (stopping || reconnectTimer) return

  status = 'reconnecting'
  lastDisconnect = String(reason || 'connection ended')

  reconnectAttempt += 1
  // Gradual backoff: 30s, 60s, 90s ... capped at 5 minutes.
  const baseDelay = Math.min(30_000 * reconnectAttempt, 300_000)
  const jitter = Math.floor(Math.random() * 5_000)
  const delay = baseDelay + jitter

  console.log(`Disconnected: ${lastDisconnect}`)
  console.log(`Next connection attempt in ${Math.round(delay / 1000)} seconds`)

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    connect()
  }, delay)
}

function connect() {
  if (stopping) return

  if (!HOST) {
    status = 'configuration_error'
    lastError = 'MC_HOST is missing. Set it in Render Environment.'
    console.error(lastError)
    return
  }

  if (!Number.isInteger(MC_PORT) || MC_PORT < 1 || MC_PORT > 65535) {
    status = 'configuration_error'
    lastError = 'MC_PORT must be a valid port from 1 to 65535.'
    console.error(lastError)
    return
  }

  status = 'connecting'
  lastError = null
  console.log(`Connecting to ${HOST}:${MC_PORT} (Minecraft ${MC_VERSION})...`)

  let bot
  let reconnectScheduled = false

  try {
    bot = mineflayer.createBot({
      host: HOST,
      port: MC_PORT,
      username: USERNAME,
      version: MC_VERSION,
      auth: 'offline'
    })
    currentBot = bot
  } catch (error) {
    lastError = error.message
    console.error('Could not create bot:', error)
    scheduleReconnect(error.message)
    return
  }

  const reconnectOnce = (reason) => {
    if (reconnectScheduled) return
    reconnectScheduled = true
    if (currentBot === bot) currentBot = null
    scheduleReconnect(reason)
  }

  bot.once('spawn', () => {
    status = 'online'
    reconnectAttempt = 0
    lastError = null
    console.log('Bot connected and spawned in the world.')
  })

  bot.on('kicked', (reason) => {
    const message = typeof reason === 'string'
      ? reason
      : JSON.stringify(reason)
    lastDisconnect = `Kicked by server: ${message}`
    console.warn(lastDisconnect)
    // Do not try to bypass server AFK rules or kick restrictions.
  })

  bot.on('error', (error) => {
    lastError = error.message
    console.error('Minecraft connection error:', error.message)
    reconnectOnce(error.message)
    try {
      bot.quit()
    } catch (_) {
      // The connection may already be closed.
    }
  })

  bot.once('end', (reason) => {
    reconnectOnce(reason || 'connection ended')
  })
}

function shutdown(signal) {
  if (stopping) return
  stopping = true
  status = 'stopping'
  console.log(`Received ${signal}; shutting down...`)

  if (reconnectTimer) clearTimeout(reconnectTimer)

  if (currentBot) {
    try {
      currentBot.quit()
    } catch (_) {
      // Ignore errors during shutdown.
    }
  }

  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 5_000).unref()
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason)
})

connect()
