const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const { createServer } = require("node:net");
const { once } = require("node:events");
const { resolve } = require("node:path");
const { chromium } = require("playwright");

async function port() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const portNumber = server.address().port;
  await new Promise(resolveClose => server.close(resolveClose));
  return portNumber;
}

async function launch(t, cwd, args, env, url) {
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output = (output + chunk).slice(-8000); });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  for (let i = 0; i < 100 && child.exitCode === null; i += 1) {
    if (await fetch(url).then(response => response.ok).catch(() => false)) return;
    await new Promise(resolveDelay => setTimeout(resolveDelay, 200));
  }
  throw new Error("Test service failed to start: " + url + "\n" + output);
}

test("browser enrollment, messaging, pairing, recovery and archive import", {
  skip: process.env.WHISPR_BROWSER_DB !== "1", timeout: 240000,
}, async t => {
  const client = resolve(__dirname, "..");
  const api = resolve(client, "../api");
  const [oidcPort, apiPort, webPort] = await Promise.all([port(), port(), port()]);
  const issuer = "http://127.0.0.1:" + oidcPort;
  const apiOrigin = "http://127.0.0.1:" + apiPort;
  const webOrigin = "http://127.0.0.1:" + webPort;
  execFileSync(process.execPath, ["src/migrate.js"], { cwd: api, stdio: "pipe" });
  // scripts/with-test-db.sh also starts an S3-compatible store; let this run's web origin use it.
  assert.ok(process.env.MEDIA_S3_ENDPOINT, "run through api/scripts/with-test-db.sh");
  execFileSync(process.execPath, ["src/media-setup.js"], { cwd: api, stdio: "pipe",
    env: { ...process.env, WHISPR_WEB_ORIGIN: webOrigin } });
  const credentials = { GOOGLE_CLIENT_ID: "whispr-local", GOOGLE_CLIENT_SECRET: "disposable-test-secret" };
  await launch(t, api, ["dev/mock-oidc.js"], { ...credentials, NODE_ENV: "development", MOCK_OIDC_PORT: oidcPort }, issuer + "/jwks");
  await launch(t, api, ["src/server.js"], { ...credentials, NODE_ENV: "development", HOST: "127.0.0.1",
    PORT: apiPort, WHISPR_API_ORIGIN: apiOrigin, WHISPR_WEB_ORIGIN: webOrigin, OIDC_ISSUER: issuer }, apiOrigin + "/readyz");
  await launch(t, client, ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", webPort],
    { NODE_ENV: "development", NEXT_PUBLIC_WHISPR_API_ORIGIN: apiOrigin, WHISPR_NEXT_DIST_DIR: ".next-test-" + webPort },
    webOrigin + "/app");
  const history = page => page.getByRole("log", { name: "Conversation history" });

  // Calls: Chromium's fake camera and microphone, with permission prompts accepted.
  // Local IPs stay visible (no mDNS names) so two pages on this machine can connect without a STUN server.
  const browser = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
    "--disable-features=WebRtcHideLocalIpsWithMdns"] });
  t.after(() => browser.close());
  async function signIn(subject, width = 1440, page) {
    page ??= await browser.newPage({ viewport: { width, height: 900 }, permissions: ["camera", "microphone"] });
    await page.goto(webOrigin + "/app");
    await page.getByRole("button", { name: "Continue with Google" }).click();
    await page.getByLabel("Subject").fill(subject);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL(webOrigin + "/app");
    return page;
  }
  /** A newly set-up browser shows the welcome once; finishing it opens Messages. */
  async function finishWelcome(page, heading) {
    await page.getByRole("heading", { name: heading, exact: true }).waitFor();
    await page.getByRole("button", { name: "Start messaging" }).click();
    await page.getByRole("heading", { name: "Messages", exact: true }).waitFor();
  }
  async function enroll(subject, label, width, onWelcome) {
    const page = await signIn(subject, width);
    await page.getByRole("list", { name: "Setup, step 1 of 3" }).waitFor();
    await page.getByLabel("Display name").fill(subject);
    await page.getByLabel("Handle").fill(subject);
    await page.getByRole("button", { name: "Save profile" }).click();
    await page.getByRole("list", { name: "Setup, step 2 of 3" }).waitFor();
    await page.getByLabel("Device name").fill(label);
    await page.getByRole("button", { name: "Set up device" }).click();
    await page.getByRole("list", { name: "Setup, step 3 of 3" }).waitFor();
    await onWelcome?.(page);
    await finishWelcome(page, `Welcome to Whispr, ${subject}.`);
    return page;
  }

  const alice = await enroll("alice", "Alice primary", 1440, async page => {
    // The welcome offers the recovery file a brand-new identity needs, and marks the step done once saved.
    await page.getByRole("button", { name: "Create recovery file" }).click();
    assert.match(await page.getByLabel("Recovery key").inputValue(), /^[A-Za-z0-9_-]{43}$/);
    const saved = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download recovery file" }).click();
    assert.equal((await saved).suggestedFilename(), "whispr-recovery.json");
    await page.getByRole("heading", { name: "Save your recovery file (done)" }).waitFor();
  });
  // The welcome shows once per browser.
  await alice.reload();
  await alice.getByRole("heading", { name: "Messages", exact: true }).waitFor();
  const bob = await enroll("bob", "Bob primary", 390);
  await alice.getByRole("link", { name: "Find a contact" }).click();
  await alice.getByLabel("Search by handle").fill("bob");
  await alice.getByRole("link", { name: "Message bob" }).click();
  await alice.getByText("Verify contact identity").click();
  await alice.getByRole("button", { name: "Numbers match" }).click();
  await alice.getByText("Identity verified").waitFor();
  await alice.context().setOffline(true);
  await alice.getByRole("textbox", { name: "Message" }).fill("Encrypted hello");
  await alice.getByRole("button", { name: "Send message" }).click();
  await alice.getByText(/· Queued$/).waitFor();
  await alice.context().setOffline(false);
  const bobInbox = bob.getByRole("navigation", { name: "Conversations" });
  await bobInbox.getByText("1 unread").waitFor();
  await bobInbox.getByRole("link", { name: "alice" }).click();
  await history(bob).getByText("Encrypted hello", { exact: true }).waitFor();
  await bobInbox.getByText("1 unread").waitFor({ state: "detached" });
  await alice.getByText(/· Delivered$/).waitFor();
  await bob.reload();
  await history(bob).getByText("Encrypted hello", { exact: true }).waitFor();
  for (const width of [360, 390, 768, 1024, 1440, 1920]) {
    await bob.setViewportSize({ width, height: 900 });
    assert.equal(await bob.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }

  const pair = await signIn("alice", 390);
  await pair.getByLabel("Device name").fill("Alice second");
  await pair.getByRole("button", { name: "Set up device" }).click();
  const code = pair.getByLabel("Pairing code", { exact: true });
  await code.waitFor();
  await alice.goto(webOrigin + "/app/notifications");
  await alice.getByText("“Alice second” is waiting for approval").waitFor();
  await alice.getByRole("link", { name: "Review device" }).click();
  await alice.waitForURL(webOrigin + "/app/security");
  await alice.getByLabel("Pairing code for Alice second").fill("0000 0000 0000 0000");
  await alice.getByRole("button", { name: "Approve device" }).click();
  await alice.getByRole("alert").filter({ hasText: "The pairing code does not match." }).waitFor();
  await alice.getByLabel("Pairing code for Alice second").fill(await code.innerText());
  await alice.getByRole("button", { name: "Approve device" }).click();
  await pair.getByRole("button", { name: "Check approval" }).click();
  await finishWelcome(pair, "You’re all set, alice.");
  // History copy is on by default: the conversation from before pairing reaches the new device.
  await alice.getByText("History sent to Alice second.", { exact: false }).waitFor();
  await pair.getByRole("navigation", { name: "Conversations" }).getByRole("link", { name: "bob" }).click();
  await history(pair).getByText("Encrypted hello", { exact: true }).waitFor();
  await pair.goto(webOrigin + "/app");

  await alice.getByRole("button", { name: "Create recovery file" }).click();
  const secret = await alice.getByLabel("Copy and save this recovery key").inputValue();
  const downloadPromise = alice.waitForEvent("download");
  await alice.getByRole("button", { name: "Download encrypted file" }).click();
  const path = await (await downloadPromise).path();
  const recovered = await signIn("alice");
  await recovered.getByLabel("Setup method").selectOption("recover");
  await recovered.getByLabel("Encrypted recovery file").setInputFiles(path);
  const recoveryKey = recovered.getByLabel("Recovery key", { exact: true });
  await recoveryKey.fill("A".repeat(43));
  await recovered.getByRole("button", { name: "Set up device" }).click();
  await recovered.getByRole("alert").filter({ hasText: "Could not complete device setup" }).waitFor();
  await recoveryKey.fill(secret);
  await recovered.getByLabel("Device name").fill("Alice recovered");
  await recovered.getByRole("button", { name: "Set up device" }).click();
  await finishWelcome(recovered, "You’re all set, alice.");

  const bobComposer = bob.getByRole("textbox", { name: "Message" });
  await bobComposer.fill("Message to all Alice devices");
  await bobComposer.press("Enter");
  await history(bob).getByText("Message to all Alice devices", { exact: true }).waitFor();
  assert.equal(await bobComposer.inputValue(), "");
  for (const device of [pair, recovered]) {
    await device.getByRole("navigation", { name: "Conversations" }).getByRole("link", { name: "bob" }).click();
    await history(device).getByText("Message to all Alice devices", { exact: true }).waitFor();
  }
  // A photo is compressed and encrypted in Bob's browser, stored as ciphertext, and decrypted on Alice's device.
  await bob.locator("#message-file").setInputFiles({ name: "pixel.png", mimeType: "image/png", buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64") });
  await bob.getByText("pixel.png", { exact: true }).waitFor();
  await bobComposer.fill("A photo for Alice");
  await bobComposer.press("Enter");
  await history(bob).getByText("A photo for Alice", { exact: true }).waitFor();
  const photo = history(pair).getByRole("img", { name: /^pixel\./ });
  await photo.waitFor();
  assert.ok(await photo.evaluate(image => image.complete && image.naturalWidth === 1), "the decrypted photo renders");

  // A video call rings on every Alice device; one answers, the others stop, and media flows end to end.
  await bob.getByRole("button", { name: "Video call" }).click();
  const ringing = pair.getByRole("alertdialog", { name: "Incoming video call from bob" });
  await ringing.waitFor();
  await recovered.getByRole("alertdialog", { name: "Incoming video call from bob" }).waitFor();
  await ringing.getByRole("button", { name: "Accept" }).click();
  await recovered.getByText("Answered on another device", { exact: true }).waitFor();
  await Promise.all([bob, pair].map(page => page.locator(".call-elapsed").waitFor()));
  const playing = page => page.waitForFunction(() => {
    const video = document.querySelector(".call-remote");
    return !!video && video.videoWidth > 0 && video.currentTime > 0;
  });
  await Promise.all([playing(bob), playing(pair)]);
  await bob.getByRole("button", { name: "End call" }).click();
  await pair.getByText("Call ended", { exact: true }).waitFor();

  await recovered.getByRole("button", { name: "Delete conversation" }).click();
  await recovered.getByRole("dialog", { name: "Delete your conversation with bob?" })
    .getByRole("button", { name: "Delete", exact: true }).click();
  await recovered.getByRole("heading", { name: "Open a conversation" }).waitFor();
  assert.equal(await recovered.getByRole("navigation", { name: "Conversations" }).getByRole("link", { name: "bob" }).count(), 0);
  await alice.getByRole("button", { name: "Revoke Alice second" }).click();
  await alice.getByRole("dialog", { name: "Revoke Alice second?" }).getByRole("button", { name: "Revoke device" }).click();
  // A revoked browser loses its session and returns to the sign-in screen.
  await pair.getByRole("button", { name: "Continue with Google" }).waitFor();


  await alice.getByLabel("Conversation archive", { exact: true }).setInputFiles({
    name: "legacy.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({
      format: "whispr.legacy-history.v1", conversations: [{ title: "Old conversation",
        messages: [{ direction: "out", sentAt: 1760000000, body: "Older message" }] }],
    })),
  });
  await alice.getByRole("button", { name: "Import archive" }).click();
  await alice.getByText("Archive imported.", { exact: false }).waitFor();
  await alice.goto(webOrigin + "/app");
  await alice.getByRole("button", { name: "Old conversation" }).click();
  await history(alice).getByText("Older message", { exact: true }).waitFor();

  const worker = await fetch(webOrigin + "/sw.js");
  assert.equal(worker.status, 200);
  assert.match(worker.headers.get("cache-control"), /no-store/);
  assert.match(await worker.text(), /addEventListener\("push"/);

  // Headless Chromium reports notifications as denied even when granted; stand in a browser that allows them.
  await alice.addInitScript(() => {
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
    Notification.requestPermission = async () => "granted";
  });
  await alice.goto(webOrigin + "/app/settings");
  // This API runs without VAPID keys, so alerts work only while a tab is open, and the page says so.
  // The switch settles only after the permission and push calls finish, so click and wait for the outcome.
  const alerts = alice.getByRole("switch", { name: "Message alerts" });
  await alerts.click();
  await alice.getByText("This server has not turned on alerts for when Whispr is closed", { exact: false }).waitFor();
  assert.equal(await alerts.isChecked(), true);

  // Exercise the live socket-to-notification path while the app is backgrounded. The OS alert may
  // identify the sender, but must never receive decrypted message text.
  await alice.addInitScript(() => {
    window.__whisprNotifications = [];
    window.Notification = class {
      static permission = "granted";
      static async requestPermission() { return "granted"; }
      constructor(title, options) { window.__whisprNotifications.push({ title, ...options }); }
      close() {}
    };
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  });
  await alice.goto(webOrigin + "/app");
  await alice.getByRole("navigation", { name: "Conversations" }).getByRole("link", { name: "bob" }).waitFor();
  await alice.evaluate(() => { window.__whisprNotifications.length = 0; });
  await bob.goto(webOrigin + "/app");
  await bob.getByRole("navigation", { name: "Conversations" }).getByRole("link", { name: "alice" }).click();
  // Wait for the thread to load; typing earlier is lost when the composer re-renders.
  await history(bob).getByText("Message to all Alice devices", { exact: true }).waitFor();
  const privateText = "notification privacy check";
  await bob.getByRole("textbox", { name: "Message" }).fill(privateText);
  // Click (not Enter): Playwright waits until Send is enabled, i.e. until the contact check has finished.
  await bob.getByRole("button", { name: "Send message" }).click();
  await history(bob).getByText(privateText, { exact: true }).waitFor();
  await alice.waitForFunction(() => window.__whisprNotifications.length > 0);
  const notice = await alice.evaluate(() => window.__whisprNotifications.at(-1));
  assert.equal(notice.title, "Whispr");
  assert.match(notice.body, /^New message from /);
  assert.equal(notice.body.includes(privateText), false);

  await alice.goto(webOrigin + "/app/settings");
  await alerts.click();
  await alice.getByText("Get an alert when a message arrives, even when Whispr is closed", { exact: false }).waitFor();
  assert.equal(await alerts.isChecked(), false);
  await alice.getByLabel("Display name").fill("Alice Liddell");
  await alice.getByRole("button", { name: "Save changes" }).click();
  await alice.getByText("Profile saved.").waitFor();
  await bob.goto(webOrigin + "/app/contacts");
  await bob.getByLabel("Search by handle").fill("alice");
  await bob.getByRole("link", { name: "Message Alice Liddell" }).waitFor();
});
