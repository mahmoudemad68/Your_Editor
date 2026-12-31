// Loaded into a worker process with --import. The worker itself is the shipped entry point. Only two
// fixed places of its container move, so that a test can run it beside others: the health port, and the
// control socket of the render executor.
import http from "node:http";
import net from "node:net";

const { TEST_HEALTH_PORT, TEST_EXECUTOR_SOCKET } = process.env;
const { listen } = net.Server.prototype;
net.Server.prototype.listen = function (port, ...rest) {
  return listen.call(this, port === 3200 ? Number(TEST_HEALTH_PORT) : port, ...rest);
};
const { request } = http;
http.request = (options, ...rest) =>
  request(
    options?.socketPath === "/run/render/control.sock"
      ? { ...options, socketPath: TEST_EXECUTOR_SOCKET }
      : options,
    ...rest,
  );
