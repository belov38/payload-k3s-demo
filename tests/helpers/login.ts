import type { Browser, BrowserContext } from '@playwright/test'

export interface LoginOptions {
  browser: Browser
  user: {
    email: string
    sub: string
  }
}

/**
 * There is no login form: the app trusts oauth2-proxy identity headers.
 * Returns a browser context that sends them with every request.
 */
export async function loginContext({ browser, user }: LoginOptions): Promise<BrowserContext> {
  return browser.newContext({
    extraHTTPHeaders: {
      'X-Forwarded-User': user.sub,
      'X-Forwarded-Email': user.email,
      'X-Forwarded-Preferred-Username': user.email,
    },
  })
}
