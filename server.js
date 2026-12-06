const http = require("http");
const net = require("net");

const upstreams = (process.env.UPSTREAM_PROXIES || "")
  .split(";").map(s => s.trim()).filter(Boolean).map(s => {
    const [host, port, username, password] = s.split(":");
    if (!host || !port || !username || !password || !Number.isInteger(Number(port))) {
      throw new Error("Invalid upstream proxy format; expected host:port:username:password");
    }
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
  const value = req.headers["proxy-authorization"];
  const expected = "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
  return value === expected;
}
function proxyAuth(p) {
  return "Basic " + Buffer.from(`${p.username}:${p.password}`).toString("base64");
}
function unauthorized(res) {
  res.writeHead(407, {
    "Proxy-Authenticate": 'Basic realm="rotator"',
    "Connection": "close"
  });
  res.end("Proxy authentication required");
}

const server = http.createServer((req, res) => {
  if (!authorized(req)) return unauthorized(res);

  let attempts = 0;
  function forward() {
    const p = next();
    const headers = { ...req.headers };
    delete headers["proxy-authorization"];
    headers["proxy-authorization"] = proxyAuth(p);

    const upstreamReq = http.request({
      host: p.host,
      port: p.port,
      method: req.method,
      path: req.url,
      headers,
      timeout: 15000
    }, upstreamRes => {
      res.writeHead(upstreamRes.statusCode || 502, upstreamRes.statusMessage, upstreamRes.headers);
      upstreamRes.pipe(res);
    });

    upstreamReq.on("timeout", () => upstreamReq.destroy(new Error("Upstream timeout")));
    upstreamReq.on("error", () => {
      if (res.headersSent || res.destroyed) return;
      if (++attempts < upstreams.length) forward();
      else res.writeHead(502).end("All upstream proxies failed");
    });
    req.pipe(upstreamReq);
  }
  forward();
});

server.on("connect", (req, client, head) => {
  if (!authorized(req)) {
    client.end("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"rotator\"\r\nConnection: close\r\n\r\n");
    return;
  }

  let attempts = 0;
  function connectUpstream() {
    const p = next();
    const upstream = net.connect(p.port, p.host);
    let buffer = Buffer.alloc(0);
    let decided = false;

    upstream.setTimeout(15000);
    upstream.once("connect", () => {
      upstream.write(`CONNECT ${req.url} HTTP/1.1\r\nHost: ${req.url}\r\nProxy-Authorization: ${proxyAuth(p)}\r\n\r\n`);
    });

    function onData(chunk) {
      if (decided) return;
      buffer = Buffer.concat([buffer, chunk]);
      const boundary = buffer.indexOf("\r\n\r\n");
      if (boundary < 0) return;
      decided = true;
      upstream.removeListener("data", onData);
      const header = buffer.subarray(0, boundary + 4).toString("latin1");
      const remainder = buffer.subarray(boundary + 4);

      if (/^HTTP\/1\.[01] 200\b/.test(header)) {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        if (remainder.length) client.write(remainder);
        client.pipe(upstream);
        upstream.pipe(client);
        upstream.setTimeout(0);
      } else {
        upstream.destroy();
        if (++attempts < upstreams.length) connectUpstream();
        else client.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
      }
    }

    upstream.on("data", onData);
    upstream.once("error", () => {
      if (decided) return;
      decided = true;
      if (++attempts < upstreams.length) connectUpstream();
      else client.end("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
    });
    upstream.once("timeout", () => upstream.destroy(new Error("Upstream timeout")));
    client.once("error", () => upstream.destroy());
  }
  connectUpstream();
});

server.listen(Number(process.env.PORT || 8080), "0.0.0.0", () => {
  console.log(`Rotator listening; ${upstreams.length} upstream proxies configured`);
});
