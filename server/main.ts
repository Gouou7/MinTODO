export {}
// 先加载 .env，再动态导入依赖环境变量的模块（日志配置在导入时读取 LOG_LEVEL / LOG_FORMAT）
try {
  process.loadEnvFile?.()
} catch {
  // .env is optional
}
const { logger, logSettings } = await import('./log.ts')
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception')
  process.exit(1)
})
process.on('unhandledRejection', (err) => {
  logger.error({ err }, 'unhandled promise rejection')
})
const { createApp } = await import('./app.ts')
const { resolveAppVersion } = await import('./version.ts')
const port = Number(process.env.PORT || 8788)
const host = process.env.HOST || '127.0.0.1'
const dbPath = process.env.DB_PATH || 'data/mintodo.sqlite'
const { level, format } = logSettings()
logger.info(
  {
    version: resolveAppVersion(),
    node: process.version,
    env: process.env.NODE_ENV || 'development',
    db: dbPath,
    logLevel: level,
    logFormat: format,
    registration: process.env.ALLOW_REGISTRATION === 'true',
    trustProxy: process.env.TRUST_PROXY !== 'false',
  },
  'starting MinTODO',
)
try {
  const { app } = await createApp(dbPath)
  await app.listen({ port, host })
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => {
      logger.info({ signal }, 'shutting down')
      app.close().then(
        () => logger.info('shutdown complete'),
        (err) => {
          logger.error({ err }, 'shutdown failed')
          process.exitCode = 1
        },
      )
    })
} catch (err) {
  logger.fatal({ err, host, port, db: dbPath }, 'failed to start MinTODO')
  process.exit(1)
}
