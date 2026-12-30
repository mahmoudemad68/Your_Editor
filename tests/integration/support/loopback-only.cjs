/**
 * Preloaded into a service process of a test (`node --require`). It writes the target of every
 * connection and every name lookup to LOOPBACK_ONLY_LOG, and lets only the loopback interface pass.
 * So a test can prove that a process called nobody, and a mistake in it cannot call anybody. A server
 * of the process gets a free port of the loopback interface, so two tests can run side by side.
 */
const { appendFileSync } = require("node:fs");
const dns = require("node:dns");
const net = require("node:net");
const process = require("node:process");

const log = (line) => appendFileSync(process.env.LOOPBACK_ONLY_LOG, `${line}\n`);
const local = (host) => ["127.0.0.1", "::1", "localhost"].includes(host);

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const [options] = Array.isArray(args[0]) ? args[0] : args;
  const target = typeof options === "object" ? options : { port: args[0], host: args[1] };
  const host = target.path ?? target.host ?? "localhost";
  log(`connect ${host}:${target.port ?? ""}`);
  if (!local(host)) throw new Error("Only the loopback interface is open to this test.");
  return connect.apply(this, args);
};
for (const module of [dns, dns.promises]) {
  const lookup = module.lookup;
  module.lookup = function (name, ...rest) {
    // Not a name: a server of the process asks for the address on which it listens.
    if (name === "127.0.0.1") return lookup.call(this, name, ...rest);
    log(`lookup ${name}`);
    if (!local(name)) throw new Error("Only the loopback interface is open to this test.");
    return lookup.call(this, name, ...rest);
  };
}

const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function () {
  return listen.call(this, 0, "127.0.0.1");
};
