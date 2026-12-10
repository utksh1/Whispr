const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

let browser;
after(async () => { if (browser) await browser.close(); });

test('sign-in and profile setup render at desktop and mobile widths', async () => {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  let signedIn = false;
  await page.route('http://127.0.0.1:8080/**', async route => {
    const url = new URL(route.request().url());
    const cors = { 'access-control-allow-origin': 'http://127.0.0.1:3000', 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'content-type,x-whispr-csrf', 'access-control-allow-methods': 'GET,PUT,POST,OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (url.pathname === '/v1/me') return route.fulfill({ status: signedIn ? 200 : 401, headers: cors, json: signedIn ? { account: { id: 'account' }, profile: null, device: null } : { error: 'not_signed_in' } });
    return route.fulfill({ status: 404, headers: cors, json: { error: 'not_found' } });
  });
  await page.goto('http://127.0.0.1:3000/app');
  await page.getByRole('button', { name: 'Continue with Google' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  signedIn = true;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await page.getByRole('heading', { name: 'Make it yours.' }).waitFor();
  assert.equal(await page.getByLabel('Handle').count(), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.close();
});
