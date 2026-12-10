// A scripted Whispr device that uses the real browser protocol modules (client/src/lib/whispr).
import { randomUUID } from 'node:crypto';
import {
  openEnvelope, openPairing, sealEnvelope, sealPairing, verifyDirectoryDevice,
} from '../../../client/src/lib/whispr/envelope.js';
import {
  certifyDevice, deviceProofStatement, exportPrivateJwk, exportSpki, generatePrekey, generateSigningKeyPair,
  importSigningPrivateJwk, nowSeconds, PREKEY_LIFETIME_SECONDS, signPrekeyBundle, signStatement,
} from '../../../client/src/lib/whispr/keys.js';

export class TestDevice {
  constructor(api, accountId, label) {
    this.api = api;
    this.accountId = accountId;
    this.label = label;
    this.deviceId = randomUUID();
    this.prekeys = new Map();
    this.revision = 0;
  }

  static async signIn(harness, subject, handle) {
    const api = await harness.signIn(subject);
    const me = await api.get('/v1/me');
    if (handle) {
      const saved = await api.put('/v1/me/profile', { handle, displayName: handle.toUpperCase() });
      if (saved.status !== 200) throw new Error('profile: ' + JSON.stringify(saved.body));
    }
    return new TestDevice(api, me.body.account.id, subject + '-device');
  }

  async #keys() {
    const dsk = await generateSigningKeyPair();
    this.signingPrivateKey = dsk.privateKey;
    this.signingKey = await exportSpki(dsk.publicKey);
  }

  async #proof() {
    const { body } = await this.api.post('/v1/devices/challenge');
    return signStatement(this.signingPrivateKey, deviceProofStatement({
      account: this.accountId, device: this.deviceId, challenge: body.challenge }));
  }

  async prekeyBundle() {
    const prekey = await generatePrekey(this.prekeys.size + 1);
    this.prekeys.set(prekey.prekeyId, prekey.keyPair);
    this.revision += 1;
    this.currentPrekey = { prekeyId: prekey.prekeyId, prekey: prekey.prekey };
    return signPrekeyBundle(this.signingPrivateKey, { account: this.accountId, device: this.deviceId,
      prekeyId: prekey.prekeyId, prekey: prekey.prekey, revision: this.revision,
      expiresAt: nowSeconds() + PREKEY_LIFETIME_SECONDS });
  }

  async register(mode = 'first') {
    await this.#keys();
    const body = { mode, device: { id: this.deviceId, label: this.label, signingKey: this.signingKey },
      prekey: await this.prekeyBundle(), proof: await this.#proof() };
    if (mode !== 'pair') {
      const aik = await generateSigningKeyPair(true);
      this.identityPrivateKey = aik.privateKey;
      this.identityKey = await exportSpki(aik.publicKey);
      body.identityKey = this.identityKey;
      body.certificate = await certifyDevice(aik.privateKey, { account: this.accountId, device: this.deviceId,
        signingKey: this.signingKey });
      if (mode === 'reset') body.confirm = 'reset-identity';
    }
    return this.api.post('/v1/devices', body);
  }

  /** Approves `pending` from this (active) device: certificate plus the sealed identity key. */
  async approve(pending) {
    const certificate = await certifyDevice(this.identityPrivateKey, { account: this.accountId,
      device: pending.deviceId, signingKey: pending.signingKey });
    const { prekeyId, prekey } = pending.currentPrekey;
    const transfer = await sealPairing({ account: this.accountId, device: pending.deviceId, approver: this.deviceId,
      approverSigningKey: this.signingPrivateKey, prekeyId, prekey,
      identityJwk: await exportPrivateJwk(this.identityPrivateKey) });
    return this.api.post(`/v1/devices/${pending.deviceId}/approve`, { certificate, transfer });
  }

  async completePairing() {
    const { status, body } = await this.api.get('/v1/devices/self/pairing');
    if (status !== 200) return { status, body };
    const { prekeyId } = this.currentPrekey;
    const keyPair = this.prekeys.get(prekeyId);
    const jwk = await openPairing({ account: this.accountId, device: this.deviceId, approver: body.approver.id,
      approverSigningKey: body.approver.signingKey, prekeyId, keyPair, transfer: body.transfer });
    this.identityPrivateKey = await importSigningPrivateJwk(jwk, true);
    const me = await this.api.get('/v1/me');
    this.identityKey = me.body.profile.identityKey;
    await this.api.del('/v1/devices/self/pairing');
    return { status, jwk };
  }

  async verifiedDevices(accountId, identityKey) {
    const { status, body } = await this.api.get(`/v1/accounts/${accountId}/keys`);
    if (status !== 200) throw new Error('keys: ' + status);
    const pinned = identityKey ?? body.identityKey;
    const devices = await Promise.all(body.devices.map(d => verifyDirectoryDevice(pinned, accountId, d)));
    return devices.filter(Boolean);
  }

  /** Encrypts to the peer's devices and this account's other devices, then POSTs once. */
  async send(peerAccountId, text, { messageId = randomUUID(), omit = [] } = {}) {
    const peer = await this.verifiedDevices(peerAccountId);
    const own = (await this.verifiedDevices(this.accountId)).filter(d => d.id !== this.deviceId);
    const targets = [...peer.map(d => ({ ...d, account: peerAccountId })),
      ...own.map(d => ({ ...d, account: this.accountId }))].filter(d => !omit.includes(d.id));
    const sentAt = nowSeconds();
    const envelopes = await Promise.all(targets.map(async d => ({
      recipientDeviceId: d.id,
      envelope: await sealEnvelope({
        sender: { account: this.accountId, device: this.deviceId, signingPrivateKey: this.signingPrivateKey },
        recipient: { account: d.account, device: d.id, prekeyId: d.prekeyId, prekey: d.prekey },
        peerAccount: peerAccountId, messageId, sentAt, payload: { v: 1, kind: 'text', body: text, sentAt },
      }),
    })));
    const response = await this.api.post('/v1/messages', { messageId, recipientAccountId: peerAccountId, envelopes });
    return { ...response, messageId, envelopes };
  }

  /** Fetches, verifies and decrypts everything pending; does not acknowledge. */
  async receive() {
    const { status, body } = await this.api.get('/v1/mailbox?limit=100');
    if (status !== 200) return { status, messages: [] };
    const messages = [];
    for (const item of body.envelopes) {
      const sender = (await this.verifiedDevices(item.envelope.header.senderAccount))
        .find(d => d.id === item.envelope.header.senderDevice);
      const opened = await openEnvelope({ envelope: item.envelope, senderSigningKey: sender.signingKey,
        self: { account: this.accountId, device: this.deviceId }, prekeys: this.prekeys });
      messages.push({ messageId: item.messageId, text: opened.payload.body, header: opened.header });
    }
    return { status, messages };
  }

  ack(messageIds) {
    return this.api.post('/v1/mailbox/ack', { messageIds });
  }
}
