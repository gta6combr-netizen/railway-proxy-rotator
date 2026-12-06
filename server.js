const http = require("http");
const net = require("net");

const upstreams = (process.env.UPSTREAM_PROXIES || "")
  .split(";").map(s => s.trim()).filter(Boolean).map(s => {
    const [host, port, username, password] = s.split(":");
    if (!host || !port || !username || !password) throw new Error("Invalid proxy format");
    return { host, port: Number(port), username, password };
  });

const user = process.env.ROTATOR_USER;
const pass = process.env.ROTATOR_PASS;
if (!upstreams.length || !user || !pass) {
  throw new Error("Set UPSTREAM_PROXIES, ROTATOR_USER and ROTATOR_PASS");
}

let cursor = 0;
function next() {
  const p = upstreams[cursor % upstreams.length];
  cursor++;
  return p;
}
function authorized(req) {
  const expected = "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
  return req.headers["proxy-authorization"] === expected;
}
function upstreamAuth(p) {
  return "Basic " + Buffer.from(`${p.username}:${p.password}`).toString("base64");
}
function unauthorized(res) {
  res.writeHead(407, { "Proxy-Authenticate": 'Basic realm="rotator"', Connection: "close" });
  res.end("Proxy authentication required");
}

const server = http.createServer((req, res) => {
  if (!authorized(req)) return unauthorized(res);
  let tries = 0;
  function attempt() {
    const p = next();
    const socket = net.connect(p.port, p.host);
    let connected = false;
    socket.setTimeout(12000);
    socket.once("connect", () => {
      connected = true;
      const headers = { ...req.headers };
      delete headers["proxy-authorization"];
      let out = `${req.method} ${req.url} HTTP/${req.httpVersion}\r\n`;
      for (const [k, v] of Object.entries(headers)) out += `${k}: ${v}\r\n`;
      out += `Proxy-Authorization: ${upstreamAuth(p)}\r\n\r\n`;
      socket.write(out);
      req.pipe(socket);
      socket.pipe(res);
    });
    socket.once("error", () => {
      if (connected || res.headersSent) return;
      socket.destroy();
      if (++tries < upstreams.length) attempt();
      else res.writeHead(502).end("All upstream proxies failed");
    });
    socket.once("timeout", () => socket.destroy());
  }
  attempt();
});

server.on("connect", (req, client, head) => {
  if (!authorized(req)) {
    client.end('HTTP/1.1 407 Proxy Authentication Required\r\nConnection: close\r\n\r\n');
    return;
  }
  let tries = 0;
  function attempt() {
    const p = next();
    const upstream = net.connect(p.port, p.host);
    let buffer = Buffer.alloc(0);
    let handled = false;
    upstream.once("connect", () => {
      upstream.write(`CONNECT ${req.url} HTTP/1.1\r\nHost: ${req.url}\r\n` +
        `Proxy-Authorization: ${upstreamAuth(p)}\r\n\r\n`);
    });
    upstream.on("data", function onResponse(chunk) {
      if (handled) return;
      buffer = Buffer.concat([buffer, chunk]);
      const boundary = buffer.indexOf("\r\n\r\n");
      if (boundary === -1) return;
      handled = true;
      upstream.removeListener("data", onResponse);
      const header = buffer.subarray(0, boundary + 4).toString();
      const remainder = buffer.subarray(boundary + 4);
      if (/^HTTP\/1\.[01] 200\b/.test(header)) {
        client.write(header);
        if (head.length) upstream.write(head);
        if (remainder.length) client.write(remainder);
        client.pipe(upstream);
        upstream.pipe(client);
      } else {
        upstream.destroy();
        if (++tries < upstreams.length) attempt();
        else client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      }
    });
    upstream.once("error", () => {
      if (handled) return;
      if (++tries < upstreams.length) attempt();
      else client.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
    });
    client.once("error", () => upstream.destroy());
  }
  attempt();
});
server.listen(Number(process.env.PORT || 8080), "0.0.0.0", () => {
  console.log(`Rotator listening; ${upstreams.length} upstream proxies configured`);
});
