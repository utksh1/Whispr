// Creates the media bucket and limits browser access (CORS) to the web app's origin.
// Usage: MEDIA_S3_* and WHISPR_WEB_ORIGIN set as for the API, then `npm run media:setup`.
import { objectStorage, storageConfig } from './storage.js';

const config = storageConfig(process.env);
const origin = process.env.WHISPR_WEB_ORIGIN?.trim();
if (!config) {
  process.stderr.write('Media storage is not configured: set MEDIA_S3_ENDPOINT, MEDIA_S3_BUCKET, ' +
    'MEDIA_S3_ACCESS_KEY_ID and MEDIA_S3_SECRET_ACCESS_KEY.\n');
  process.exit(1);
}
if (!origin || !URL.canParse(origin) || new URL(origin).origin !== origin) {
  process.stderr.write('WHISPR_WEB_ORIGIN must be the web app origin, e.g. https://app.example.com\n');
  process.exit(1);
}
await objectStorage(config).setup(origin);
process.stdout.write(`Bucket ${config.bucket} is ready for ${origin}.\n`);
