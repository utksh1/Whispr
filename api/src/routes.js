const UUID = '[0-9a-f-]{36}';
const route = (name, method, path, auth, handler, limit) =>
  ({ name, method, path: new RegExp('^' + path + '$'), auth, handler, limit });

/** The /v1 route table (Docs/SYSTEM_DESIGN.md §7). */
export function v1Routes({ profiles, devices, mailbox }) {
  return [
    route('me', 'GET', '/v1/me', 'session', async ({ session }) => ({ body: await profiles.me(session) })),
    route('profile.save', 'PUT', '/v1/me/profile', 'session',
      async ({ session, body }) => ({ body: await profiles.saveProfile(session, body) })),
    route('device.challenge', 'POST', '/v1/devices/challenge', 'session',
      async ({ session }) => ({ body: await devices.challenge(session) }), { key: 'challenge', perMinute: 30 }),
    route('device.register', 'POST', '/v1/devices', 'session',
      ({ session, body }) => devices.register(session, body), { key: 'register', perMinute: 10 }),
    route('device.bind', 'POST', '/v1/devices/bind', 'session',
      async ({ session, body }) => ({ body: await devices.bind(session, body) }), { key: 'register', perMinute: 10 }),
    route('device.list', 'GET', '/v1/devices', 'device', async ({ session }) => ({ body: await devices.list(session) })),
    route('device.pairing', 'GET', '/v1/devices/self/pairing', 'device',
      async ({ session }) => ({ body: await devices.pairing(session) })),
    route('device.pairing.confirm', 'DELETE', '/v1/devices/self/pairing', 'device',
      async ({ session }) => { await devices.confirmPairing(session); return { status: 204 }; }),
    route('device.prekey', 'PUT', '/v1/devices/self/prekey', 'active',
      async ({ session, body }) => ({ body: await devices.rotatePrekey(session, body) })),
    route('device.approve', 'POST', `/v1/devices/(?<id>${UUID})/approve`, 'active',
      async ({ session, params, body }) => ({ body: await devices.approve(session, params.id, body) })),
    route('device.revoke', 'POST', `/v1/devices/(?<id>${UUID})/revoke`, 'active',
      async ({ session, params }) => { await devices.revoke(session, params.id); return { status: 204 }; }),
    route('directory', 'GET', '/v1/directory', 'active',
      async ({ session, query }) => ({ body: await profiles.search(session, query) }), { key: 'directory', perMinute: 60 }),
    route('keys', 'GET', `/v1/accounts/(?<id>${UUID})/keys`, 'active',
      async ({ params }) => ({ body: await profiles.keys(params.id) }), { key: 'keys', perMinute: 240 }),
    route('message.send', 'POST', '/v1/messages', 'active',
      ({ session, body }) => mailbox.enqueue(session, body), { key: 'send', perMinute: 120 }),
    route('mailbox.fetch', 'GET', '/v1/mailbox', 'active',
      async ({ session, query }) => ({ body: await mailbox.fetch(session, query) })),
    route('mailbox.ack', 'POST', '/v1/mailbox/ack', 'active',
      async ({ session, body }) => ({ body: await mailbox.ack(session, body) })),
    route('deliveries', 'POST', '/v1/deliveries/query', 'active',
      async ({ session, body }) => ({ body: await mailbox.deliveries(session, body) })),
  ];
}
