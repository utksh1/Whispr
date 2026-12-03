const test = require("node:test");
const assert = require("node:assert/strict");
const { FileSystemRepositories } = require("../src/repositories/filesystem-repositories");

function makeFs({ failWrite = false } = {}) {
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
      files.set(toPath, files.get(fromPath));
      files.delete(fromPath);
    },
    async rm(filePath) {
      calls.push({ type: "rm", filePath });
      files.delete(filePath);
    },
    async readFile(filePath) {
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
