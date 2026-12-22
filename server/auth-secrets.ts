import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

export const token = () => randomBytes(32).toString('base64url')
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')

function derive(s: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(s, salt, 64, (err, key) => err ? reject(err) : resolve(key))
  })
}

export async function hash(s: string) {
  const salt = randomBytes(16).toString('hex')
  return salt + ':' + (await derive(s, salt)).toString('hex')
}

export const dummyHash = '0'.repeat(32) + ':' + '0'.repeat(128)

export async function matches(s: string, h: string) {
  const [salt, key] = h.split(':')
  return timingSafeEqual(await derive(s, salt), Buffer.from(key, 'hex'))
}

export function equalHash(left: string, right: string) {
  return timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'))
}
