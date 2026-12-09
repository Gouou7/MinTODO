import { createApp } from './app.ts'
const port = Number(process.env.PORT || 8788)
const origin = new URL(process.env.APP_ORIGIN || 'http://localhost:' + port)
if (process.env.NODE_ENV === 'production' && origin.protocol !== 'https:')
  throw new Error('生产环境需要 HTTPS APP_ORIGIN')
const { app } = await createApp(
  process.env.DB_PATH || 'data/mintodo.sqlite',
  origin.origin,
)
await app.listen({ port, host: process.env.HOST || '127.0.0.1' })
console.log('MinTODO', origin.origin)
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    void app.close()
  })
