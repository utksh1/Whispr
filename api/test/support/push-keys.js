// Throwaway VAPID keys for tests, made by the same script operators run (npm run push:keys).
import { execFileSync } from 'node:child_process';
import { pushConfig } from '../../src/push.js';

export const SUBJECT = 'mailto:ops@whispr.test';

export function generatedKeys() {
  const out = execFileSync(process.execPath, ['scripts/vapid-keys.js'], { cwd: new URL('../../', import.meta.url) });
  return Object.fromEntries(out.toString().trim().split('\n').map(line => line.split('=')));
}

export const testPushConfig = () => pushConfig({ ...generatedKeys(), WEB_PUSH_SUBJECT: SUBJECT });
