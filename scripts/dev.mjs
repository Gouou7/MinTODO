import { spawn } from 'node:child_process'
const processes = [
  spawn(process.execPath, ['--watch', 'server/main.ts'], {
    stdio: 'inherit',
    env: { ...process.env, APP_ORIGIN: 'http://localhost:5173' },
  }),
  spawn(
    process.execPath,
    ['node_modules/vite/bin/vite.js', '--port', '5173', '--strictPort'],
    { stdio: 'inherit' },
  ),
]
function stop() {
  for (const p of processes) if (p.exitCode === null) p.kill('SIGTERM')
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
for (const p of processes)
  p.once('exit', (code) => {
    if (code) process.exitCode = code
    stop()
  })
