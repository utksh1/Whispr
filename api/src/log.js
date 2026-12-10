// One JSON line per event on stdout/stderr. Callers pass only allowlisted, non-secret fields:
// never bodies, cookies, tokens, envelopes or identity-provider claims.
export function logger({ write = line => process.stdout.write(line + '\n'), quietRequests = false } = {}) {
  const emit = (level, event, fields) =>
    write(JSON.stringify({ time: new Date().toISOString(), level, event, ...fields }));
  return {
    info: (event, fields = {}) => emit('info', event, fields),
    warn: (event, fields = {}) => emit('warn', event, fields),
    error: (event, fields = {}) => emit('error', event, fields),
    request: fields => { if (!quietRequests) emit('info', 'request', fields); },
  };
}
