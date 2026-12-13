try {
  process.loadEnvFile?.()
} catch {
  // .env is optional
}
import { createApp } from './app.ts'
const port = Number(process.env.PORT || 8788)
const { app } = await createApp(process.env.DB_PATH || 'data/mintodo.sqlite')
const address = await app.listen({ port, host: process.env.HOST || '127.0.0.1' })
console.log('MinTODO', address)
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    void app.close()
  })
