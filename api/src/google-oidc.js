import * as oidc from 'openid-client';

export const GOOGLE_ISSUER = 'https://accounts.google.com';
export const CALLBACK = '/auth/google/callback';

export function authConfig(env) {
  const keys = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'WHISPR_API_ORIGIN', 'WHISPR_WEB_ORIGIN'];
  if (!keys.some(key => env[key])) return null;
  if (!keys.every(key => env[key]?.trim())) throw new Error('Incomplete Google login configuration');
  function origin(key) {
    const url = new URL(env[key]);
    if (url.origin !== env[key] || !['https:', 'http:'].includes(url.protocol) ||
        (url.protocol !== 'https:' && (env.NODE_ENV === 'production' ||
          !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
      throw new Error('Invalid auth origin');
    }
    return url.origin;
  }
  const apiOrigin = origin('WHISPR_API_ORIGIN');
  const webOrigin = origin('WHISPR_WEB_ORIGIN');
  const secure = apiOrigin.startsWith('https:');
  if (secure !== webOrigin.startsWith('https:')) throw new Error('Auth origins must use the same scheme');
  // Local development and E2E tests may point at a mock issuer; production always uses Google.
  let issuer = GOOGLE_ISSUER;
  if (env.OIDC_ISSUER) {
    if (env.NODE_ENV === 'production') throw new Error('OIDC_ISSUER override is not allowed in production');
    issuer = origin('OIDC_ISSUER');
  }
  return { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET,
    webOrigin, apiOrigin, secure, issuer, redirectUri: new URL(CALLBACK, apiOrigin).href };
}

export function googleOidc(settings, { issuer = GOOGLE_ISSUER, allowHttp = false } = {}) {
  let configuration;
  function configure() {
    configuration ??= oidc.discovery(new URL(issuer), settings.clientId, {
      client_secret: settings.clientSecret,
      redirect_uris: [settings.redirectUri],
      response_types: ['code'],
      id_token_signed_response_alg: 'RS256',
    }, oidc.ClientSecretPost(settings.clientSecret), {
      timeout: 5,
      ...(allowHttp ? { execute: [oidc.allowInsecureRequests] } : {}),
    }).then(config => {
      oidc.enableNonRepudiationChecks(config);
      config.timeout = 5;
      return config;
    }).catch(error => {
      configuration = undefined;
      throw error;
    });
    return configuration;
  }
  return {
    async authorize() {
      const config = await configure();
      const state = oidc.randomState();
      const nonce = oidc.randomNonce();
      const verifier = oidc.randomPKCECodeVerifier();
      const url = oidc.buildAuthorizationUrl(config, {
        response_type: 'code', scope: 'openid', redirect_uri: settings.redirectUri,
        state, nonce, code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
        code_challenge_method: 'S256',
      });
      return { url: url.href, state, nonce, verifier };
    },
    async redeem(search, flow) {
      const callback = new URL(settings.redirectUri);
      callback.search = search;
      const config = await configure();
      const tokens = await oidc.authorizationCodeGrant(config, callback, {
        expectedState: flow.state, expectedNonce: flow.nonce,
        pkceCodeVerifier: flow.verifier, idTokenExpected: true,
      });
      const identity = tokens.claims();
      if (!identity?.sub || identity.iss !== config.serverMetadata().issuer) throw new Error('Invalid Google identity');
      return { issuer: identity.iss, subject: identity.sub };
    },
  };
}
