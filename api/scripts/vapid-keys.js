// Prints a new VAPID key pair for Web Push. Put both lines in the API's environment
// (deploy/.env) together with WEB_PUSH_SUBJECT. Changing the pair later invalidates every
// browser's push subscription; browsers re-subscribe the next time Whispr is opened.
import { generateKeyPairSync } from 'node:crypto';

const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwk = privateKey.export({ format: 'jwk' });
const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
process.stdout.write(`WEB_PUSH_PUBLIC_KEY=${point.toString('base64url')}\nWEB_PUSH_PRIVATE_KEY=${jwk.d}\n`);
