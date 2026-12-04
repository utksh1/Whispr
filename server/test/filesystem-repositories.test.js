const test = require("node:test");
const assert = require("node:assert/strict");
const { FileSystemRepositories } = require("../src/repositories/filesystem-repositories");

function makeFs({ failWrite = false, beforeRead, beforeRename } = {}) {
  const files = new Map();
  const calls = [];

  return {
    calls,
    files,
    async mkdir() {},
    async open(filePath, flags, mode) {
      calls.push({ type: "open", filePath, flags, mode });
      return {
        async writeFile(content) {
          calls.push({ type: "write", filePath });
          if (failWrite) {
            throw new Error("disk_write_failed");
          }
          files.set(filePath, content);
        },
        async sync() {
          calls.push({ type: "sync", filePath });
        },
        async close() {
          calls.push({ type: "close", filePath });
        },
      };
    },
    async rename(fromPath, toPath) {
      calls.push({ type: "rename", fromPath, toPath });
      await beforeRename?.();
      files.set(toPath, files.get(fromPath));
      files.delete(fromPath);
    },
    async rm(filePath) {
      calls.push({ type: "rm", filePath });
      files.delete(filePath);
    },
    async readFile(filePath) {
      calls.push({ type: "read", filePath });
      await beforeRead?.();
      if (!files.has(filePath)) {
        const error = new Error("file_not_found");
        error.code = "ENOENT";
        throw error;
      }
      return files.get(filePath);
    },
  };
}

test("filesystem mutation rejects and rolls back memory when disk write fails", async () => {
  const fakeFs = makeFs({ failWrite: true });
  const repositories = new FileSystemRepositories("/tmp/whispr/db.json", fakeFs);

  await assert.rejects(
    repositories.users.createUser({
      username: "alice",
      passwordHash: "password-hash",
    }),
    /disk_write_failed/
  );

  assert.equal(await repositories.users.findByUsername("alice"), null);
  assert.ok(fakeFs.calls.some((call) => call.type === "rm"));
  assert.equal(fakeFs.calls.some((call) => call.type === "rename"), false);
});

test("filesystem mutation writes a private temp file and atomically renames it", async () => {
  const fakeFs = makeFs();
  const repositories = new FileSystemRepositories("/tmp/whispr/db.json", fakeFs);

  const user = await repositories.users.createUser({
    username: "alice",
    passwordHash: "password-hash",
  });

  const openCall = fakeFs.calls.find((call) => call.type === "open");
  const renameCall = fakeFs.calls.find((call) => call.type === "rename");

  assert.equal(user.username, "alice");
  assert.equal(openCall.flags, "wx");
  assert.equal(openCall.mode, 0o600);
  assert.equal(renameCall.toPath, "/tmp/whispr/db.json");
  assert.ok(fakeFs.files.get("/tmp/whispr/db.json").includes('"alice"'));
});

test("concurrent mutations are serialized and the final snapshot includes both", async () => {
  const fakeFs = makeFs();
  const repositories = new FileSystemRepositories("/tmp/whispr/db.json", fakeFs);

  await Promise.all([
    repositories.users.createUser({
      username: "alice",
      passwordHash: "hash-a",
    }),
    repositories.users.createUser({
      username: "bob",
      passwordHash: "hash-b",
    }),
  ]);

  const saved = JSON.parse(fakeFs.files.get("/tmp/whispr/db.json"));
  assert.equal(saved.users.usersById.length, 2);
  assert.deepEqual(
    saved.users.usersById.map(([, user]) => user.username).sort(),
    ["alice", "bob"]
  );
});

test("message creation rejects instead of acknowledging a failed disk write", async () => {
  const fakeFs = makeFs({ failWrite: true });
  const repositories = new FileSystemRepositories("/tmp/whispr/db.json", fakeFs);

  await assert.rejects(
    repositories.messages.createMessage({
      senderId: "alice-id",
      receiverId: "bob-id",
      senderUsername: "alice",
      receiverUsername: "bob",
      ciphertext: "encrypted-message",
      nonce: "nonce",
      salt: "salt",
      version: "v1",
    }),
    /disk_write_failed/
  );

  assert.deepEqual(
    await repositories.messages.listConversation("alice-id", "bob-id"),
    []
  );
});

function deferred() {
  let resolve;
  const promise = new Promise((complete) => { resolve = complete; });
  return { promise, resolve };
}

test("startup and requests share one hydration and wait for pending writes", async () => {
  const dbPath = "/tmp/whispr/db.json";
  const loading = deferred();
  const readStarted = deferred();
  const renameStarted = deferred();
  const renameAllowed = deferred();
  const fakeFs = makeFs({
    beforeRead() {
      readStarted.resolve();
      return loading.promise;
    },
    beforeRename() {
      renameStarted.resolve();
      return renameAllowed.promise;
    },
  });
  fakeFs.files.set(dbPath, JSON.stringify({}));
  const repositories = new FileSystemRepositories(dbPath, fakeFs);
  const startup = repositories.ready();
  assert.equal(repositories.ready(), startup);
  const mutation = repositories.users.createUser({ username: "alice", passwordHash: "hash-a" });
  const read = repositories.users.findByUsername("alice");

  await readStarted.promise;
  assert.equal(fakeFs.calls.some(({ type }) => type === "write"), false);
  loading.resolve();
  await renameStarted.promise;

  try {
    await repositories.ready();
    assert.equal(fakeFs.calls.filter(({ type }) => type === "read").length, 1);
  } finally {
    renameAllowed.resolve();
  }
  const user = await mutation;
  assert.equal((await read).id, user.id);
  assert.equal((await repositories.users.findByUsername("alice")).id, user.id);
});

test("a new repository instance reloads only the last committed snapshot", async () => {
  const dbPath = "/tmp/whispr/db.json";
  const fakeFs = makeFs();
  const original = new FileSystemRepositories(dbPath, fakeFs);
  const alice = await original.users.createUser({ username: "alice", passwordHash: "hash-a" });
  const message = await original.messages.createMessage({
    senderId: alice.id,
    receiverId: "bob-id",
    senderUsername: "alice",
    receiverUsername: "bob",
    ciphertext: "test-ciphertext",
    nonce: "nonce",
    salt: "salt",
    version: "v1",
  });

  const restarted = new FileSystemRepositories(dbPath, fakeFs);
  assert.equal((await restarted.users.findByUsername("alice")).id, alice.id);
  assert.deepEqual(await restarted.messages.listConversation(alice.id, "bob-id"), [message]);
  assert.equal(fakeFs.calls.filter(({ type }) => type === "read").length, 2);
});

test("a corrupt startup snapshot fails closed without allowing reads or writes", async () => {
  const dbPath = "/tmp/whispr/db.json";
  const fakeFs = makeFs();
  const corrupt = "{invalid JSON";
  fakeFs.files.set(dbPath, corrupt);
  const repositories = new FileSystemRepositories(dbPath, fakeFs);

  await assert.rejects(repositories.ready(), SyntaxError);
  await assert.rejects(repositories.users.findByUsername("alice"), SyntaxError);
  await assert.rejects(
    repositories.users.createUser({ username: "alice", passwordHash: "hash-a" }),
    SyntaxError
  );
  assert.equal(fakeFs.files.get(dbPath), corrupt);
  assert.equal(fakeFs.calls.filter(({ type }) => type === "read").length, 1);
  assert.equal(fakeFs.calls.some(({ type }) => type === "write"), false);
});

test("a failed snapshot rename preserves the last committed disk and memory state", async () => {
  const dbPath = "/tmp/whispr/db.json";
  let fail = false;
  const fakeFs = makeFs({ beforeRename() { if (fail) throw new Error("rename_failed"); } });
  const repositories = new FileSystemRepositories(dbPath, fakeFs);
  const alice = await repositories.users.createUser({ username: "alice", passwordHash: "hash-a" });
  fail = true;

  await assert.rejects(
    repositories.users.createUser({ username: "bob", passwordHash: "hash-b" }),
    /rename_failed/
  );
  assert.equal(await repositories.users.findByUsername("bob"), null);
  assert.ok([...fakeFs.files.keys()].every((name) => name === dbPath));
  const restarted = new FileSystemRepositories(dbPath, fakeFs);
  assert.equal((await restarted.users.findByUsername("alice")).id, alice.id);
  assert.equal(await restarted.users.findByUsername("bob"), null);
});
