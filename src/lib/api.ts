import { AUTH_VERSION } from '../../shared/security'
import { SYNC_PROTOCOL } from '../../shared/model'

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
export async function api<T = any>(
  path: string,
  method = 'GET',
  body?: unknown,
  uid?: string,
  options?: { timeoutMs?: number; signal?: AbortSignal; response?: 'blob' },
): Promise<T> {
  const controller =
    options?.timeoutMs !== undefined || options?.signal
      ? new AbortController()
      : undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const onAbort = () => controller?.abort(options?.signal?.reason)
  if (controller && options?.signal) {
    if (options.signal.aborted) controller.abort(options.signal.reason)
    else options.signal.addEventListener('abort', onAbort, { once: true })
  }
  if (controller && options?.timeoutMs !== undefined) {
    timer = setTimeout(() => {
      controller.abort(new DOMException('Request timeout', 'TimeoutError'))
    }, options.timeoutMs)
  }
  const binary = body instanceof Blob
  try {
    const r = await fetch('/api' + path, {
      method,
      cache: 'no-store',
      signal: controller?.signal,
      headers: {
        'x-mintodo-protocol': String(SYNC_PROTOCOL),
        'x-mintodo-auth': AUTH_VERSION,
        ...(body !== undefined ? { 'content-type': binary ? body.type : 'application/json' } : {}),
        ...(uid ? { 'x-mintodo-account': uid } : {}),
      },
      body: body === undefined ? undefined : binary ? body : JSON.stringify(body),
    })
    if (r.ok && options?.response === 'blob') return await r.blob() as T
    const json = await r.json()
    if (!r.ok) {
      if (r.status === 426) {
        void navigator.serviceWorker?.getRegistration().then(reg => reg?.update()).catch(() => {})
      }
      throw new ApiError(r.status, json.error || '请求失败')
    }
    return json as T
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (options?.signal) options.signal.removeEventListener('abort', onAbort)
  }
}
