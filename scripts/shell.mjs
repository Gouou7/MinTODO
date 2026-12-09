import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
const files = readdirSync('dist', { recursive: true, withFileTypes: true })
  .filter((f) => f.isFile() && f.name !== 'sw.js')
  .map((f) => f.parentPath.replace(/^dist/, '') + '/' + f.name)
  .sort()
const hash = createHash('sha256')
for (const p of files) hash.update(readFileSync('dist' + p))
const sw = readFileSync('scripts/worker.js', 'utf8')
hash.update(sw)
writeFileSync(
  'dist/sw.js',
  sw
    .replace('__VERSION__', hash.digest('hex').slice(0, 16))
    .replace('__FILES__', JSON.stringify(files)),
)
