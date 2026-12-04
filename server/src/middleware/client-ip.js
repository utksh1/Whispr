const { isIP } = require("node:net");
const proxyaddr = require("proxy-addr");

const trustNone = () => false;

function compileTrustedProxies(value = "") {
  const tokens = value.split(",").map((token) => token.trim()).filter(Boolean);
  if (tokens.length === 0) return trustNone;
  for (const token of tokens) {
    const [address, prefix, extra] = token.split("/");
    const version = isIP(address);
    if (!version || extra !== undefined || (prefix !== undefined &&
        (!/^\d+$/.test(prefix) || Number(prefix) < 1 || Number(prefix) > (version === 4 ? 32 : 128)))) {
      throw new Error("TRUSTED_PROXY_CIDRS must contain specific IP addresses or non-default CIDRs");
    }
  }
  return proxyaddr.compile(tokens);
}

function resolveClientIp(req, trustProxy = trustNone) {
  const direct = req?.socket?.remoteAddress;
  if (!direct || !isIP(direct)) return "unknown";
  const client = proxyaddr(req, trustProxy);
  return isIP(client) ? client : direct;
}

module.exports = { compileTrustedProxies, resolveClientIp };
