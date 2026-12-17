import { useCallback, useEffect, useState } from 'react'
import { translateAppText } from './translations'

export type Locale = 'zh-CN' | 'zh-TW' | 'en'
export type LanguagePreference = 'system' | Locale

const languageKey = 'mintodo.language'
const LANGUAGE_EVENT = 'mintodo:language'

export function getLanguagePreference(): LanguagePreference {
  try {
    const v = localStorage.getItem(languageKey)
    return v === 'zh-CN' || v === 'zh-TW' || v === 'en' ? v : 'system'
  } catch {
    return 'system'
  }
}

export function detectBrowserLocale(): Locale {
  if (typeof navigator === 'undefined') return 'zh-CN'
  const candidates =
    Array.isArray(navigator.languages) && navigator.languages.length
      ? navigator.languages
      : [navigator.language]
  for (const raw of candidates) {
    const lang = String(raw || '').toLowerCase()
    if (!lang) continue
    if (
      lang.startsWith('zh-tw') ||
      lang.startsWith('zh-hk') ||
      lang.startsWith('zh-mo') ||
      lang.includes('hant')
    ) {
      return 'zh-TW'
    }
    if (lang.startsWith('zh')) return 'zh-CN'
    if (lang.startsWith('en')) return 'en'
  }
  return 'zh-CN'
}

export function resolveLocale(preference: LanguagePreference): Locale {
  return preference === 'system' ? detectBrowserLocale() : preference
}

export function applyLanguagePreference(preference: LanguagePreference) {
  try {
    if (preference === 'system') localStorage.removeItem(languageKey)
    else localStorage.setItem(languageKey, preference)
  } catch {
    // ignore storage errors
  }
  const resolved = resolveLocale(preference)
  if (typeof document !== 'undefined') {
    document.documentElement.lang = resolved
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(LANGUAGE_EVENT, { detail: preference }))
  }
}

export function useLanguage() {
  const [preference, setPreferenceState] = useState<LanguagePreference>(() =>
    getLanguagePreference(),
  )
  const [browserLocale, setBrowserLocale] = useState<Locale>(() =>
    detectBrowserLocale(),
  )

  useEffect(() => {
    const onBrowserLang = () => setBrowserLocale(detectBrowserLocale())
    const onPrefChange = () => setPreferenceState(getLanguagePreference())
    window.addEventListener('languagechange', onBrowserLang)
    window.addEventListener(LANGUAGE_EVENT, onPrefChange)
    return () => {
      window.removeEventListener('languagechange', onBrowserLang)
      window.removeEventListener(LANGUAGE_EVENT, onPrefChange)
    }
  }, [])

  const locale: Locale =
    preference === 'system' ? browserLocale : preference

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  const setPreference = useCallback((next: LanguagePreference) => {
    setPreferenceState(next)
    applyLanguagePreference(next)
  }, [])

  const t = useCallback(
    (zhCN: string, values?: Record<string, string | number>) =>
      translateAppText(locale, zhCN, values),
    [locale],
  )

  return { preference, locale, setPreference, t }
}

export function useT() {
  return useLanguage().t
}

const authStrings = {
  'language.selector': {
    'zh-CN': '切换语言',
    'zh-TW': '切換語言',
    en: 'Language',
  },
  'language.system': {
    'zh-CN': '跟随系统',
    'zh-TW': '跟隨系統',
    en: 'System',
  },
  'auth.heading.chooser': {
    'zh-CN': '切换账号',
    'zh-TW': '切換帳號',
    en: 'Switch account',
  },
  'auth.heading.recover': {
    'zh-CN': '重置密码',
    'zh-TW': '重設密碼',
    en: 'Reset password',
  },
  'auth.heading.activate': {
    'zh-CN': '激活账号',
    'zh-TW': '啟用帳號',
    en: 'Activate account',
  },
  'auth.heading.bootstrap': {
    'zh-CN': '创建管理员账号',
    'zh-TW': '建立管理員帳號',
    en: 'Create admin account',
  },
  'auth.heading.register': {
    'zh-CN': '注册账号',
    'zh-TW': '註冊帳號',
    en: 'Create account',
  },
  'auth.submit.login': {
    'zh-CN': '登录',
    'zh-TW': '登入',
    en: 'Sign in',
  },
  'auth.submit.recover': {
    'zh-CN': '重置密码',
    'zh-TW': '重設密碼',
    en: 'Reset password',
  },
  'auth.submit.activate': {
    'zh-CN': '激活并创建账号',
    'zh-TW': '啟用並建立帳號',
    en: 'Activate and create',
  },
  'auth.submit.bootstrap': {
    'zh-CN': '创建管理员账号',
    'zh-TW': '建立管理員帳號',
    en: 'Create admin account',
  },
  'auth.submit.register': {
    'zh-CN': '创建账号',
    'zh-TW': '建立帳號',
    en: 'Create account',
  },
  'auth.submit.busy': {
    'zh-CN': '正在验证…',
    'zh-TW': '正在驗證…',
    en: 'Verifying…',
  },
  'auth.back': {
    'zh-CN': '返回登录',
    'zh-TW': '返回登入',
    en: 'Back to sign in',
  },
  'auth.chooser.subcopy': {
    'zh-CN': '选择此设备已记住的账号快速进入工作区',
    'zh-TW': '選擇此裝置已記住的帳號快速進入工作區',
    en: 'Choose a remembered account on this device to continue',
  },
  'auth.chooser.other': {
    'zh-CN': '登录其他账号',
    'zh-TW': '登入其他帳號',
    en: 'Sign in with another account',
  },
  'auth.role.admin': {
    'zh-CN': '管理员',
    'zh-TW': '管理員',
    en: 'Admin',
  },
  'auth.role.member': {
    'zh-CN': '个人账号',
    'zh-TW': '個人帳號',
    en: 'Member',
  },
  'auth.offlineReady': {
    'zh-CN': '离线可用',
    'zh-TW': '離線可用',
    en: 'Offline ready',
  },
  'auth.pendingCount': {
    'zh-CN': '{count} 项待同步',
    'zh-TW': '{count} 項待同步',
    en: '{count} pending sync',
  },
  'auth.guidance.bootstrap': {
    'zh-CN': '首次使用，请为这个工作区创建管理员账号。',
    'zh-TW': '首次使用，請為此工作區建立管理員帳號。',
    en: 'First run: create an administrator account for this workspace.',
  },
  'auth.guidance.activate': {
    'zh-CN': '当前未开放公开注册，请使用管理员生成的激活码。',
    'zh-TW': '目前未開放公開註冊，請使用管理員產生的啟用碼。',
    en: 'Public registration is disabled. Use an activation code from an admin.',
  },
  'auth.guidance.recover': {
    'zh-CN': '输入账号与恢复密钥以设置新密码。',
    'zh-TW': '輸入帳號與復原金鑰以設定新密碼。',
    en: 'Enter your username and recovery key to set a new password.',
  },
  'auth.field.username': {
    'zh-CN': '用户名',
    'zh-TW': '使用者名稱',
    en: 'Username',
  },
  'auth.field.displayName': {
    'zh-CN': '显示名称（可选）',
    'zh-TW': '顯示名稱（選填）',
    en: 'Display name (optional)',
  },
  'auth.field.displayNamePlaceholder': {
    'zh-CN': '用于界面展示',
    'zh-TW': '用於介面顯示',
    en: 'Shown in the workspace',
  },
  'auth.field.invite': {
    'zh-CN': '激活码',
    'zh-TW': '啟用碼',
    en: 'Activation code',
  },
  'auth.field.invitePlaceholder': {
    'zh-CN': '输入管理员提供的激活码',
    'zh-TW': '輸入管理員提供的啟用碼',
    en: 'Enter code provided by an admin',
  },
  'auth.field.recovery': {
    'zh-CN': '恢复密钥',
    'zh-TW': '復原金鑰',
    en: 'Recovery key',
  },
  'auth.field.password': {
    'zh-CN': '密码',
    'zh-TW': '密碼',
    en: 'Password',
  },
  'auth.field.newPassword': {
    'zh-CN': '新密码',
    'zh-TW': '新密碼',
    en: 'New password',
  },
  'auth.password.show': {
    'zh-CN': '显示密码',
    'zh-TW': '顯示密碼',
    en: 'Show password',
  },
  'auth.password.hide': {
    'zh-CN': '隐藏密码',
    'zh-TW': '隱藏密碼',
    en: 'Hide password',
  },
  'auth.remember': {
    'zh-CN': '记住此设备',
    'zh-TW': '記住此裝置',
    en: 'Remember this device',
  },
  'auth.offlineNote': {
    'zh-CN': '连接服务器后可登录新账号。',
    'zh-TW': '連線至伺服器後可登入新帳號。',
    en: 'Connect to the server to sign in to a new account.',
  },
  'auth.link.register': {
    'zh-CN': '注册',
    'zh-TW': '註冊',
    en: 'Sign up',
  },
  'auth.link.forgot': {
    'zh-CN': '忘记密码',
    'zh-TW': '忘記密碼',
    en: 'Forgot password',
  },
  'auth.link.useInvite': {
    'zh-CN': '使用激活码',
    'zh-TW': '使用啟用碼',
    en: 'Use activation code',
  },
  'auth.link.publicRegister': {
    'zh-CN': '普通注册',
    'zh-TW': '一般註冊',
    en: 'Standard sign up',
  },
  'auth.link.switchAccount': {
    'zh-CN': '切换账号（{count}）',
    'zh-TW': '切換帳號（{count}）',
    en: 'Switch account ({count})',
  },
} as const

export type AuthMessageKey = keyof typeof authStrings

export function authT(
  locale: Locale,
  key: AuthMessageKey,
  values?: Record<string, string | number>,
): string {
  let text: string = authStrings[key][locale]
  if (values) {
    for (const [k, v] of Object.entries(values)) {
      text = text.replace(`{${k}}`, String(v))
    }
  }
  return text
}
