import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { APP_STORE_URL, appLinkTarget, registerAppRedirect } from '../src/http/appLinks.js';

const IPHONE_IG = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0.0';
const ANDROID_IG = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36 Instagram 350.0.0.0 Android';
const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

describe('/app redirect', () => {
  it('sends iPhone and iPad to the App Store, everyone else to the site', () => {
    expect(appLinkTarget(IPHONE_IG)).toBe(APP_STORE_URL);
    expect(appLinkTarget('Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) Instagram')).toBe(APP_STORE_URL);
    expect(appLinkTarget(ANDROID_IG)).toBe('/');
    expect(appLinkTarget(DESKTOP)).toBe('/');
    expect(appLinkTarget(undefined)).toBe('/');
  });

  it('answers with an uncached 302', async () => {
    const app = Fastify();
    registerAppRedirect(app);
    const res = await app.inject({ url: '/app?src=ig', headers: { 'user-agent': IPHONE_IG } });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(APP_STORE_URL);
    expect(res.headers['cache-control']).toBe('private, no-store');
    const other = await app.inject({ url: '/app', headers: { 'user-agent': ANDROID_IG } });
    expect(other.headers.location).toBe('/');
    await app.close();
  });
});
