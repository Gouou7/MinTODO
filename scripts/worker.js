const cacheName = 'mintodo-shell-__VERSION__'
const files = __FILES__
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') void self.skipWaiting()
})
self.addEventListener('install', (event) =>
  event.waitUntil(caches.open(cacheName).then((c) => c.addAll(files))),
)
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith('mintodo-shell-') && name !== cacheName)
          await caches.delete(name)
      await self.clients.claim()
    })(),
  ),
)
self.addEventListener('fetch', (event) => {
  const r = event.request,
    url = new URL(r.url)
  if (
    url.origin !== location.origin ||
    r.method !== 'GET' ||
    url.pathname.startsWith('/api/') ||
    url.pathname === '/mcp'
  )
    return
  if (url.pathname === '/manifest.webmanifest')
    event.respondWith(
      caches.open(cacheName).then((c) =>
        c.match('/manifest.webmanifest').then((cached) => {
          const update = fetch(r)
            .then((res) => {
              if (res.ok) void c.put('/manifest.webmanifest', res.clone())
              return res
            })
            .catch(() => cached)
          if (cached) {
            event.waitUntil(update)
            return cached
          }
          return update
        }),
      ),
    )
  else if (r.mode === 'navigate')
    event.respondWith(
      caches
        .open(cacheName)
        .then((c) => c.match('/index.html'))
        .then((res) => res || fetch(r)),
    )
  else if (files.includes(url.pathname))
    event.respondWith(
      caches
        .open(cacheName)
        .then((c) => c.match(url.pathname))
        .then((res) => res || fetch(r)),
    )
})
self.addEventListener('push', (event) =>
  event.waitUntil(
    (async () => {
      if (!event.data) return
      const payload = event.data.json()
      const isWindows = /windows/i.test(self.navigator?.userAgent || '')
      const icon = isWindows ? '/icon_circle-192.png' : '/icon-192.png'
      if (payload.type === 'test' || payload.type === 'security') {
        const isSecurity = payload.type === 'security'
        await self.registration.showNotification(
          payload.title || (isSecurity ? '新设备登录提醒' : 'MinTODO 测试通知'),
          {
            body: payload.body || (isSecurity ? '您的账号刚刚在新设备上登录。' : '推送链路正常，此设备可以接收任务提醒。'),
            icon,
            tag: (isSecurity ? 'mintodo-security-' : 'mintodo-test-') + (payload.user || 'device'),
            renotify: true,
            data: { link: '/', type: payload.type },
          },
        )
        return
      }
      const link =
        '/?account=' +
        encodeURIComponent(payload.user) +
        '&task=' +
        encodeURIComponent(payload.task)
      // Revalidate a queued delivery after a cancellation, account switch, or reschedule.
      const check = await fetch(
        '/api/push/check?task=' +
          encodeURIComponent(payload.task) +
          '&due=' +
          encodeURIComponent(payload.due),
        { headers: { 'x-mintodo-account': payload.user } },
      ).catch(() => null)
      if (check && (!check.ok || !(await check.json()).active)) return
      await self.registration.showNotification(
        check ? payload.title : 'MinTODO 提醒',
        {
          body: '点击查看事项',
          icon,
          tag: payload.user + '/' + payload.task,
          data: { link },
        },
      )
    })(),
  ),
)
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(
    (async () => {
      const url = new URL(event.notification.data?.link || '/', location.origin)
      if (url.origin !== location.origin) return
      const params = url.searchParams
      const existing = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      })
      const active = existing.find(
        (c) => new URL(c.url).origin === location.origin,
      )
      if (active) {
        await active.focus()
        if (params.get('task')) {
          active.postMessage({
            type: 'open-task',
            account: params.get('account'),
            task: params.get('task'),
          })
        }
        return
      }
      await self.clients.openWindow(url.href)
    })(),
  )
})
