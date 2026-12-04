const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { InMemoryUserRepository } = require("./in-memory-user-repository");
const { InMemoryMessageRepository } = require("./in-memory-message-repository");

class FileSystemRepositories {
  constructor(dataFilePath, fsImpl = fs) {
    this.dataFilePath = dataFilePath;
    this.fs = fsImpl;
    this.users = new InMemoryUserRepository();
    this.messages = new InMemoryMessageRepository();
    this.mutationPromise = Promise.resolve();
    this.readyPromise = null;

    this.wrapMutation(this.users, ["createUser", "setPublicKey", "setPrivateKeyBackup"]);
    this.wrapMutation(this.messages, ["createMessage", "markTampered"]);
    this.wrapReads(this.users, ["findById", "findByUsername", "searchUsers", "findPublicKeyById", "getPrivateKeyBackup"]);
    this.wrapReads(this.messages, ["findConversationByParticipants", "listConversation", "findById", "listConversations"]);
  }

  getState() {
    return {
      users: JSON.parse(JSON.stringify(this.users.toState())),
      messages: JSON.parse(JSON.stringify(this.messages.toState())),
    };
  }

  restoreState(state) {
    this.users.fromState(state.users);
    this.messages.fromState(state.messages);
  }

  wrapMutation(repository, methods) {
    for (const method of methods) {
      const original = repository[method].bind(repository);
      repository[method] = (...args) => {
        const run = async () => {
          await this.ready();
          const previousState = this.getState();

          try {
            const result = await original(...args);
            await this.persist();
            return result;
          } catch (error) {
            this.restoreState(previousState);
            throw error;
          }
        };

        const pending = this.mutationPromise.then(run, run);
        this.mutationPromise = pending.catch(() => {});
        return pending;
      };
    }
  }

  wrapReads(repository, methods) {
    for (const method of methods) {
      const original = repository[method].bind(repository);
      repository[method] = async (...args) => {
        await this.ready();
        await this.mutationPromise;
        return original(...args);
      };
    }
  }

  async persist() {
    const state = this.getState();
    const tempPath = `${this.dataFilePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    let file;

    try {
      await this.fs.mkdir(path.dirname(this.dataFilePath), { recursive: true });
      file = await this.fs.open(tempPath, "wx", 0o600);
      await file.writeFile(JSON.stringify(state, null, 2), "utf-8");
      await file.sync();
      await file.close();
      file = null;
      await this.fs.rename(tempPath, this.dataFilePath);
    } catch (error) {
      if (file) {
        await file.close().catch(() => {});
      }
      await this.fs.rm(tempPath, { force: true }).catch(() => {});
      throw error;
    }
  }

  ready() {
    // A filesystem instance owns its in-memory state after startup. Reloading
    // here could replace it with a stale snapshot during another request.
    if (!this.readyPromise) {
      this.readyPromise = this.loadSnapshot();
    }
    return this.readyPromise;
  }

  async loadSnapshot() {
    await this.fs.mkdir(path.dirname(this.dataFilePath), { recursive: true });

    let content;
    try {
      content = await this.fs.readFile(this.dataFilePath, "utf-8");
    } catch (error) {
      if (error.code === "ENOENT") {
        return;
      }
      throw error;
    }

    const state = JSON.parse(content);

    if (state.users) {
      this.users.fromState(state.users);
    }
    if (state.messages) {
      this.messages.fromState(state.messages);
    }
  }
}

function createFileSystemRepositories(config) {
  const dataFilePath = path.resolve(process.cwd(), config.storagePath || "data/db.json");
  return new FileSystemRepositories(dataFilePath);
}

module.exports = {
  FileSystemRepositories,
  createFileSystemRepositories,
};
