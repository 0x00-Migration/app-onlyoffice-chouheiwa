// @bun
// vendor/acdev-2.0.4/session/channel.ts
var net = process.getBuiltinModule("node:net");
var { Duplex } = process.getBuiltinModule("node:stream");
var CHANNEL_MARK = "acde-listen-channel/1";
var OPEN = 1;
var DATA = 2;
var FIN = 3;
var RST = 4;
var WINDOW = 5;
var SHUTDOWN = 6;
var HEADER = 9;
var MAX_PAYLOAD = 64 * 1024;
var CREDIT = 256 * 1024;
var GRANT_AT = 32 * 1024;
var EMPTY = Buffer.alloc(0);
function encode(type, stream, payload = EMPTY) {
  if (payload.length > MAX_PAYLOAD)
    throw new RangeError(`acdev: channel payload of ${payload.length} bytes`);
  const frame = Buffer.allocUnsafe(HEADER + payload.length);
  frame[0] = type;
  frame.writeUInt32BE(stream, 1);
  frame.writeUInt32BE(payload.length, 5);
  frame.set(payload, HEADER);
  return frame;
}
function u32(value) {
  const bytes = Buffer.allocUnsafe(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

class Decoder {
  #pending = EMPTY;
  push(chunk) {
    const bytes = this.#pending.length ? Buffer.concat([this.#pending, chunk]) : chunk;
    const frames = [];
    let at = 0;
    while (bytes.length - at >= HEADER) {
      const size = bytes.readUInt32BE(at + 5);
      if (size > MAX_PAYLOAD)
        throw new Error(`acdev: channel frame of ${size} bytes (at most ${MAX_PAYLOAD})`);
      if (bytes.length - at - HEADER < size)
        break;
      const payload = Buffer.from(bytes.subarray(at + HEADER, at + HEADER + size));
      frames.push({ type: bytes[at], stream: bytes.readUInt32BE(at + 1), payload });
      at += HEADER + size;
    }
    this.#pending = at < bytes.length ? Buffer.from(bytes.subarray(at)) : EMPTY;
    return frames;
  }
}

class Mux {
  #options;
  #decoder = new Decoder;
  #streams = new Map;
  #draining = new Set;
  #closing = false;
  constructor(options) {
    this.#options = options;
  }
  get active() {
    return this.#streams.size;
  }
  receive(chunk) {
    for (const frame of this.#decoder.push(chunk))
      this.#dispatch(frame);
  }
  send(type, stream, payload) {
    this.#options.write(encode(type, stream, payload));
  }
  close(reason) {
    for (const stream of [...this.#streams.values()])
      stream.reset(reason);
    this.#draining.clear();
  }
  forget(id, draining) {
    this.#streams.delete(id);
    if (draining)
      this.#draining.add(id);
    this.#options.changed?.();
  }
  #dispatch({ type, stream: id, payload }) {
    const stream = this.#streams.get(id);
    switch (type) {
      case OPEN:
        if (stream || this.#draining.has(id) || id === 0)
          return;
        if (this.#closing)
          this.send(RST, id, Buffer.from("the backend is shutting down"));
        else
          this.#open(id, payload);
        return;
      case DATA:
        if (stream)
          stream.received(payload);
        else
          this.#refuse(id, "no such stream");
        return;
      case FIN:
        if (stream)
          stream.ended();
        else if (!this.#draining.delete(id))
          this.#refuse(id, "no such stream");
        return;
      case RST:
        if (stream)
          stream.reset(payload.toString("utf8") || "reset by the runtime");
        else
          this.#draining.delete(id);
        return;
      case WINDOW:
        if (stream && payload.length === 4)
          stream.grant(payload.readUInt32BE(0));
        return;
      case SHUTDOWN:
        if (id !== 0 || this.#closing)
          return;
        this.#closing = true;
        this.#options.shutdown?.();
        return;
    }
  }
  #refuse(id, reason) {
    this.#draining.delete(id);
    this.send(RST, id, Buffer.from(reason));
  }
  #open(id, payload) {
    if (payload.length !== 2)
      return this.send(RST, id, Buffer.from("bad OPEN payload"));
    const port = payload.readUInt16BE(0);
    const accept = this.#options.lookup(port);
    if (!accept)
      return this.send(RST, id, Buffer.from(`no server listens on port ${port}`));
    const socket = new ChannelSocket(this, id);
    this.#streams.set(id, socket);
    this.#options.changed?.();
    accept(socket);
  }
}

class ChannelSocket extends Duplex {
  remoteAddress = undefined;
  remotePort = undefined;
  connecting = false;
  #mux;
  #id;
  #credit = CREDIT;
  #allowed = CREDIT;
  #owed = 0;
  #pending = [];
  #finish = null;
  #sentFin = false;
  #gotFin = false;
  #reset = false;
  #idle = 0;
  #timer;
  constructor(mux, id) {
    super({ allowHalfOpen: true });
    this.#mux = mux;
    this.#id = id;
  }
  get stream() {
    return this.#id;
  }
  received(data) {
    if (this.#gotFin)
      return this.#abort("DATA after FIN");
    if (data.length > this.#allowed)
      return this.#abort("DATA beyond the granted window");
    this.#allowed -= data.length;
    this.#owed += data.length;
    this.#touch();
    this.push(data);
  }
  ended() {
    if (this.#gotFin)
      return;
    this.#gotFin = true;
    this.push(null);
  }
  grant(bytes) {
    this.#credit += bytes;
    this.#flush();
  }
  reset(reason) {
    if (this.destroyed)
      return;
    this.#reset = true;
    this.destroy(Object.assign(new Error(reason), { code: "ECONNRESET" }));
  }
  setTimeout(ms, callback) {
    if (callback)
      this.once("timeout", callback);
    this.#idle = ms > 0 ? ms : 0;
    this.#touch();
    return this;
  }
  setNoDelay() {
    return this;
  }
  setKeepAlive() {
    return this;
  }
  ref() {
    return this;
  }
  unref() {
    return this;
  }
  address() {
    return {};
  }
  destroySoon() {
    if (this.writableFinished)
      this.destroy();
    else {
      this.once("finish", () => this.destroy());
      this.end();
    }
  }
  _read() {
    if (this.#owed < GRANT_AT)
      return;
    const owed = this.#owed;
    this.#owed = 0;
    this.#allowed += owed;
    this.#mux.send(WINDOW, this.#id, u32(owed));
  }
  _write(chunk, _encoding, done) {
    this.#pending.push({ data: chunk, done });
    this.#touch();
    this.#flush();
  }
  _final(done) {
    this.#finish = done;
    this.#flush();
  }
  _destroy(error, done) {
    clearTimeout(this.#timer);
    const closedBoth = this.#sentFin && this.#gotFin;
    if (this.#reset || closedBoth)
      this.#mux.forget(this.#id, false);
    else if (error) {
      this.#mux.send(RST, this.#id, Buffer.from(error.message || "closed"));
      this.#mux.forget(this.#id, false);
    } else {
      if (!this.#sentFin)
        this.#mux.send(FIN, this.#id);
      this.#sentFin = true;
      this.#mux.forget(this.#id, true);
    }
    done(error);
  }
  #abort(reason) {
    this.#mux.send(RST, this.#id, Buffer.from(reason));
    this.reset(reason);
  }
  #touch() {
    clearTimeout(this.#timer);
    if (this.#idle === 0 || this.destroyed)
      return;
    this.#timer = setTimeout(() => this.emit("timeout"), this.#idle);
    this.#timer.unref?.();
  }
  #flush() {
    while (this.#pending.length > 0 && this.#credit > 0 && !this.destroyed) {
      const item = this.#pending[0];
      const take = Math.min(this.#credit, MAX_PAYLOAD, item.data.length);
      this.#mux.send(DATA, this.#id, item.data.subarray(0, take));
      this.#credit -= take;
      item.data = item.data.subarray(take);
      if (item.data.length === 0) {
        this.#pending.shift();
        item.done();
      }
    }
    if (this.#pending.length === 0 && this.#finish && !this.destroyed) {
      const finish = this.#finish;
      this.#finish = null;
      this.#sentFin = true;
      this.#mux.send(FIN, this.#id);
      finish();
    }
  }
}
var accepts = new Map;
var channel = null;
var quitting = false;
function gone(reason) {
  channel?.mux.close(reason);
  process.stderr.write(`acdev: the backend channel closed (${reason}); exiting
`);
  process.exit(0);
}
function hold() {
  if (!channel)
    return;
  if (quitting && accepts.size === 0 && channel.mux.active === 0) {
    const { output } = channel;
    channel = null;
    output.end(() => process.exit(0));
  } else if (accepts.size > 0 || channel.mux.active > 0)
    channel.input.ref();
  else
    channel.input.unref();
}
function shutdown() {
  quitting = true;
  for (const { stop } of [...accepts.values()])
    stop();
  hold();
}
function open() {
  const input = new net.Socket({ fd: 3, readable: true, writable: false });
  const output = new net.Socket({ fd: 4, readable: false, writable: true });
  const write = (frame) => void output.write(frame);
  const mux = new Mux({ write, lookup: (port) => accepts.get(port)?.accept, changed: hold, shutdown });
  input.on("data", (chunk) => {
    try {
      mux.receive(chunk);
    } catch (error) {
      gone(error.message);
    }
  });
  input.on("end", () => gone("end of input"));
  input.on("error", (error) => gone(error.message));
  output.on("error", (error) => gone(error.message));
  return { mux, input, output };
}
function channelMode(env, bun) {
  return !bun && env["ACDE_APP_CHANNEL"] === "fd";
}
function serveChannel(port, accept, stop) {
  if (accepts.has(port))
    return false;
  accepts.set(port, { accept, stop });
  channel ??= open();
  hold();
  return true;
}
function unserveChannel(port) {
  accepts.delete(port);
  hold();
}
var stoppers = new Set;
var control = null;
var controlLost = false;
function lost(error) {
  process.stderr.write(`acdev: the control channel failed (${error.message}); not reading it
`);
  control?.close();
  control = null;
  controlLost = true;
}
function onControl() {
  const decoder = new Decoder;
  return (chunk) => {
    for (const { type, stream } of decoder.push(chunk)) {
      if (type !== SHUTDOWN || stream !== 0 || quitting)
        continue;
      quitting = true;
      const stopping = [...stoppers].map(async (stop) => await stop());
      Promise.allSettled(stopping).then(() => process.exit(0));
    }
  };
}
function readControl() {
  const receive = onControl();
  if (typeof Bun !== "undefined") {
    const reader = Bun.file(3).stream().getReader();
    (async () => {
      for (;; ) {
        const { done, value } = await reader.read();
        if (done)
          return;
        receive(Buffer.from(value));
      }
    })().catch(lost);
    return { close: () => void reader.cancel().catch(() => {
      return;
    }) };
  }
  const input = new net.Socket({ fd: 3, readable: true, writable: false });
  input.on("data", (chunk) => {
    try {
      receive(chunk);
    } catch (error) {
      lost(error);
    }
  });
  input.on("error", lost);
  return { close: () => input.destroy() };
}
function controlMode(env, bun) {
  return !channelMode(env, bun) && env["ACDE_APP_CONTROL"] === "fd";
}
function serveControl(stop) {
  stoppers.add(stop);
  if (!control && !controlLost) {
    try {
      control = readControl();
    } catch (error) {
      lost(error);
    }
  }
  return () => {
    if (!stoppers.delete(stop) || stoppers.size > 0 || quitting)
      return;
    control?.close();
    control = null;
  };
}

// vendor/acdev-2.0.4/session/sockets.ts
var path = process.getBuiltinModule("node:path");
var WINDOWS_PATH_MAX = 107;
function paths(platform) {
  return platform === "win32" ? path.win32 : path.posix;
}
function socketDir(env = process.env, platform = process.platform) {
  const set = env["ACDE_APP_SOCKETS"];
  if (set)
    return set;
  const id = env["ACDE_APP_ID"];
  if (!id || !/^[\w-]+$/.test(id)) {
    throw new Error("acdev: no ACDE_APP_SOCKETS or ACDE_APP_ID: cannot tell which unix socket directory to listen in");
  }
  const runtime = env["XDG_RUNTIME_DIR"] || (platform === "win32" ? "" : `/run/user/${process.getuid?.() ?? 0}`);
  if (!runtime) {
    throw new Error("acdev: no ACDE_APP_SOCKETS or XDG_RUNTIME_DIR: on Windows the runtime names the directory");
  }
  return paths(platform).join(runtime, "acde", "apps", id);
}
function socketPath(port, env = process.env, platform = process.platform) {
  const socket = paths(platform).join(socketDir(env, platform), `${port}.sock`);
  const bytes = Buffer.byteLength(socket);
  if (platform === "win32" && bytes > WINDOWS_PATH_MAX) {
    const message = `acdev: the socket path ${socket} is ${bytes} bytes, Windows allows ${WINDOWS_PATH_MAX}: use a shorter directory`;
    throw Object.assign(new Error(message), { code: "ENAMETOOLONG" });
  }
  return socket;
}

// vendor/acdev-2.0.4/build/listen.ts
var dgram = process.getBuiltinModule("node:dgram");
var { chmodSync, lstatSync, mkdirSync, statSync, unlinkSync } = process.getBuiltinModule("node:fs");
var http = process.getBuiltinModule("node:http");
var https = process.getBuiltinModule("node:https");
var net2 = process.getBuiltinModule("node:net");
var { dirname } = process.getBuiltinModule("node:path");
var { Readable } = process.getBuiltinModule("node:stream");
var tls = process.getBuiltinModule("node:tls");
var SEND_BUFFER = 1 << 20;
var FD_SCAN = 4096;
var SOL_SOCKET = 65535;
var SO_SNDBUF = 4097;
var AF_UNIX = 1;
var SOCKADDR_UN = 106;
var INSTALLED = Symbol.for("acde.listen");
var SERVE = Symbol.for("acde.serve");
var live = new Set;
function toPort(value) {
  if (value === undefined || value === null || value === "")
    return;
  const port = typeof value === "string" ? Number(value) : value;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError(`acdev: bad port ${String(value)}`);
  }
  return port;
}
function envPort() {
  const env = process.env;
  return toPort(env["BUN_PORT"]) ?? toPort(env["PORT"]) ?? toPort(env["NODE_PORT"]) ?? 3000;
}
function refuse(what) {
  throw Object.assign(new Error(`acdev: ${what}: an acde app listens on unix sockets only`), { code: "EACCES" });
}
function prepare(port) {
  const path = socketPath(port);
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 448 });
  if (process.platform !== "win32")
    chmodSync(dir, 448);
  if (!live.has(path)) {
    try {
      if (lstatSync(path).isSocket())
        unlinkSync(path);
    } catch (error) {
      if (error.code !== "ENOENT")
        throw error;
    }
  }
  return path;
}
var libc;
function darwinLibc() {
  if (libc !== undefined)
    return libc;
  libc = null;
  if (typeof Bun === "undefined" || process.platform !== "darwin")
    return libc;
  try {
    const ffi = process.getBuiltinModule("bun:ffi");
    libc = ffi.dlopen("/usr/lib/libSystem.B.dylib", {
      getsockname: { args: ["i32", "ptr", "ptr"], returns: "i32" },
      setsockopt: { args: ["i32", "i32", "i32", "ptr", "u32"], returns: "i32" }
    }).symbols;
  } catch {}
  return libc;
}
function widenSendBuffer(path) {
  const c = darwinLibc();
  if (!c)
    return;
  let bound;
  try {
    bound = statSync(path);
  } catch {
    return;
  }
  const address = new Uint8Array(SOCKADDR_UN);
  const length = new Uint32Array(1);
  const size = new Int32Array([SEND_BUFFER]);
  for (let fd = 0;fd < FD_SCAN; fd++) {
    length[0] = SOCKADDR_UN;
    if (c.getsockname(fd, address, length) !== 0 || address[1] !== AF_UNIX || length[0] <= 2)
      continue;
    const name = address.subarray(2, Math.min(length[0], SOCKADDR_UN));
    const end = name.indexOf(0);
    try {
      const found = statSync(Buffer.from(end < 0 ? name : name.subarray(0, end)).toString());
      if (found.dev !== bound.dev || found.ino !== bound.ino)
        continue;
    } catch {
      continue;
    }
    c.setsockopt(fd, SOL_SOCKET, SO_SNDBUF, size, 4);
    return;
  }
}
function controlled(stop) {
  return controlMode(process.env, typeof Bun !== "undefined") ? serveControl(stop) : () => {
    return;
  };
}
function onSocket(options, path) {
  const mapped = Object.create(options);
  for (const key of ["port", "hostname", "host", "reusePort", "ipv6Only"])
    mapped[key] = undefined;
  mapped["unix"] = path;
  return mapped;
}
var announced = new Set;
function announce(port) {
  if (announced.has(port))
    return;
  announced.add(port);
  console.log(`acdev: port ${port} is served through acde, not over TCP: the app's pages reach it ` + `(a relative URL such as /api/\u2026, or localhost:${port}); other programs on this machine cannot`);
}
function looksBound(server, port, hostname) {
  const host = hostname && hostname !== "0.0.0.0" && hostname !== "::" ? hostname : "localhost";
  const shown = host.includes(":") ? `[${host}]` : host;
  Object.defineProperties(server, {
    port: { configurable: true, value: port },
    hostname: { configurable: true, value: host },
    url: { configurable: true, value: new URL(`http://${shown}:${port}/`) }
  });
  return server;
}
function onUnix(original, fallback) {
  return function(...args) {
    const options = args[0];
    if (options === null || typeof options !== "object" || options["unix"] != null)
      return original.apply(Bun, args);
    const port = toPort(options["port"]) ?? fallback();
    const path = prepare(port);
    const server = original.call(Bun, onSocket(options, path), ...args.slice(1));
    live.add(path);
    widenSendBuffer(path);
    announce(port);
    const stop = server["stop"];
    const release = controlled(() => server["stop"]());
    server["stop"] = function(...rest) {
      live.delete(path);
      release();
      return stop.apply(server, rest);
    };
    return looksBound(server, port, options["hostname"]);
  };
}
function patchBun() {
  if (typeof Bun === "undefined")
    return;
  const bun = Bun;
  bun["serve"] = onUnix(bun["serve"], envPort);
  bun["listen"] = onUnix(bun["listen"], () => 0);
  const udp = bun["udpSocket"];
  if (udp) {
    bun["udpSocket"] = function(...args) {
      const options = args[0];
      if (options && typeof options === "object" && toPort(options["port"])) {
        refuse(`UDP socket on port ${String(options["port"])}`);
      }
      return udp.apply(Bun, args);
    };
  }
}
function nodeArgs(args) {
  const rest = [...args];
  const cb = typeof rest.at(-1) === "function" ? [rest.pop()] : [];
  const first = rest[0];
  if (first !== null && typeof first === "object") {
    const o = first;
    if (o["path"] != null)
      return null;
    if ("fd" in o || "_handle" in o || first instanceof net2.Server || first instanceof net2.Socket) {
      refuse("listen on a handle or file descriptor");
    }
    const options = {};
    for (const key of ["backlog", "exclusive", "readableAll", "writableAll", "signal"]) {
      if (o[key] !== undefined)
        options[key] = o[key];
    }
    return { port: toPort(o["port"]) ?? 0, host: typeof o["host"] === "string" ? o["host"] : undefined, options, cb };
  }
  if (typeof first === "string" && !(Number(first) >= 0))
    return null;
  const options = {};
  const backlog = rest.slice(1).find((arg) => typeof arg === "number");
  if (backlog !== undefined)
    options["backlog"] = backlog;
  return { port: toPort(first) ?? 0, host: typeof rest[1] === "string" ? rest[1] : undefined, options, cb };
}
function listenChannel(server, mapped) {
  const { port } = mapped;
  const host = mapped.host && net2.isIP(mapped.host) ? mapped.host : "::";
  for (const cb of mapped.cb)
    server.once("listening", cb);
  if (!serveChannel(port, (socket) => void server.emit("connection", socket), () => server.close())) {
    const message = `acdev: listen EADDRINUSE: port ${port} is already served`;
    const taken = Object.assign(new Error(message), { code: "EADDRINUSE" });
    process.nextTick(() => server.emit("error", taken));
    return server;
  }
  let listening = true;
  const close = Object.getPrototypeOf(server).close;
  const stop = () => {
    if (!listening)
      return false;
    listening = false;
    unserveChannel(port);
    return true;
  };
  Object.defineProperties(server, {
    listening: { configurable: true, get: () => listening },
    address: {
      configurable: true,
      writable: true,
      value: () => listening ? { address: host, family: net2.isIPv6(host) ? "IPv6" : "IPv4", port } : null
    },
    close: {
      configurable: true,
      writable: true,
      value: function(cb) {
        const was = stop();
        if (typeof cb === "function") {
          const notRunning = Object.assign(new Error("Server is not running."), { code: "ERR_SERVER_NOT_RUNNING" });
          this.once("close", () => was ? cb() : cb(notRunning));
        }
        return close.call(this);
      }
    }
  });
  const signal = mapped.options["signal"];
  if (signal?.aborted)
    stop();
  else
    signal?.addEventListener("abort", () => server.close(), { once: true });
  process.nextTick(() => listening ? server.emit("listening") : undefined);
  return server;
}
var patched = new WeakSet;
function patchListen(proto) {
  if (!Object.hasOwn(proto, "listen") || patched.has(proto))
    return;
  patched.add(proto);
  const target = proto;
  const listen = target.listen;
  target.listen = function(...args) {
    const mapped = nodeArgs(args);
    if (!mapped)
      return listen.apply(this, args);
    if (channelMode(process.env, typeof Bun !== "undefined")) {
      announce(mapped.port);
      return listenChannel(this, mapped);
    }
    const path = prepare(mapped.port);
    const server = this;
    delete server.address;
    const address = server.address;
    const host = mapped.host && net2.isIP(mapped.host) ? mapped.host : "::";
    Object.defineProperty(server, "address", {
      configurable: true,
      writable: true,
      value: function() {
        const real = address.call(this);
        return real == null ? real : { address: host, family: net2.isIPv6(host) ? "IPv6" : "IPv4", port: mapped.port };
      }
    });
    server.once("listening", () => {
      live.add(path);
      widenSendBuffer(path);
      announce(mapped.port);
      const release = controlled(() => new Promise((done) => server.close(done)));
      server.once("close", release);
    });
    server.once("close", () => live.delete(path));
    return listen.call(this, { ...mapped.options, path }, ...mapped.cb);
  };
}
function patchUdp() {
  const proto = dgram.Socket.prototype;
  const bind = proto.bind;
  proto.bind = function(...args) {
    const first = args[0];
    const port = first !== null && typeof first === "object" ? first["port"] : typeof first === "function" ? 0 : first;
    if (toPort(port))
      refuse(`UDP bind to port ${String(port)}`);
    return bind.apply(this, args);
  };
}
var HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "http2-settings", "proxy-connection"]);
function toRequest(req, signal) {
  const headers = new Headers;
  for (let i = 0;i + 1 < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i];
    if (name.startsWith(":") || HOP.has(name.toLowerCase()))
      continue;
    try {
      headers.append(name, req.rawHeaders[i + 1]);
    } catch {}
  }
  const method = req.method ?? "GET";
  const body = method === "GET" || method === "HEAD" ? null : Readable.toWeb(req);
  const init = { method, headers, signal, ...body && { body, duplex: "half" } };
  return new Request(new URL(req.url ?? "/", `http://${req.headers.host || "localhost"}`).href, init);
}
async function send(response, req, res) {
  const head = [];
  for (const [name, value] of response.headers)
    if (name !== "set-cookie")
      head.push(name, value);
  for (const cookie of response.headers.getSetCookie())
    head.push("set-cookie", cookie);
  res.writeHead(response.status, response.statusText || undefined, head);
  if (!response.body || req.method === "HEAD") {
    res.end();
    await response.body?.cancel().catch(() => {
      return;
    });
    return;
  }
  const reader = response.body.getReader();
  res.once("close", () => {
    if (!res.writableFinished)
      reader.cancel().catch(() => {
        return;
      });
  });
  const writable = () => new Promise((resolve) => {
    const done = () => {
      res.off("drain", done);
      res.off("close", done);
      resolve();
    };
    res.on("drain", done);
    res.on("close", done);
  });
  for (;; ) {
    const { done, value } = await reader.read();
    if (done || res.destroyed)
      break;
    if (!res.write(value))
      await writable();
  }
  if (!res.destroyed)
    res.end();
}
async function respond(app, server, req, res) {
  const aborted = new AbortController;
  res.once("close", () => {
    if (!res.writableFinished)
      aborted.abort();
  });
  try {
    let response;
    try {
      response = await app.fetch(toRequest(req, aborted.signal), server);
    } catch (error) {
      if (typeof app.error !== "function")
        throw error;
      response = await app.error(error);
    }
    if (res.destroyed)
      return;
    if (!(response instanceof Response)) {
      const got = response === undefined ? "nothing" : typeof response;
      throw new TypeError(`acdev: the fetch handler returned ${got}, not a Response`);
    }
    await send(response, req, res);
  } catch (error) {
    console.error(error);
    if (res.headersSent)
      res.destroy();
    else
      res.writeHead(500, { "content-type": "text/plain" }).end("Internal Server Error");
  }
}
function serve(app) {
  if (!app || typeof app.fetch !== "function")
    return;
  const port = toPort(app.port) ?? envPort();
  const hostname = typeof app.hostname === "string" ? app.hostname : "localhost";
  const facade = { upgrade: () => false, requestIP: () => null, port, hostname };
  const server = http.createServer((req, res) => void respond(app, facade, req, res));
  if (typeof app.unix === "string" && app.unix)
    server.listen(app.unix);
  else if (typeof app.hostname === "string" && app.hostname)
    server.listen(port, app.hostname);
  else
    server.listen(port);
  return server;
}
var global = globalThis;
if (!global[INSTALLED]) {
  global[INSTALLED] = CHANNEL_MARK;
  if (typeof Bun === "undefined")
    global[SERVE] = serve;
  patchBun();
  if (typeof Bun === "undefined")
    process.setSourceMapsEnabled?.(true);
  for (const Server of [net2.Server, http.Server, https.Server, tls.Server])
    patchListen(Server.prototype);
  patchUdp();
}
