const { createServer } = require("./src/create-server");

function listenServer(server, config, callback) {
  if (config.enableDemoTools) {
    return server.listen(config.port, "127.0.0.1", callback);
  }

  return server.listen(config.port, callback);
}

if (require.main === module) {
  (async () => {
    const { server, config } = await createServer();

    listenServer(server, config, () => {
      const { address, port } = server.address();
      console.log(`Whispr server listening on ${address} port ${port}`);
    });
  })().catch((error) => {
    console.error("Failed to start Whispr server", error);
    process.exit(1);
  });
}

module.exports = { listenServer };
