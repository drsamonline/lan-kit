/* lan-host.js — the tiny LAN host for drsamonline apps. Zero dependencies.
 *
 * A local HTTP server that gives a room a real-time channel with no framework
 * and no WebSocket library: server -> clients over Server-Sent Events, and
 * clients -> server over plain POST. Works on a LAN with no internet.
 *
 *   const host = require("./lan-host.js").createHost({
 *     room: "canteen",
 *     app:  "canteen",       // what /health calls itself
 *     pin:  "4821",          // optional: every POST must carry it
 *   });
 *   const port = await host.listen(0);            // 0 = any free port
 *   host.onMessage(m => console.log("got", m));   // observe
 *   host.broadcast({ hello: "room" });            // push to everyone
 *   host.broadcast({ line: "x" }, "board-2");     // push to one board
 *   host.snapshot("board-2", { doc: [] });        // catch a joiner up
 *
 * 1.1.0 — HARVESTED from two app forks (canteen-lan and chalk-lan), which is the
 * only direction a kit moves (PROMPTS/retrofit.md). A client may now name a
 * BOARD, a host may require a PIN, and /health says which app it is.
 *
 * THE PIN NEVER REACHES THE ROOM. It rides on every POST, so it is deleted from
 * the message before it is broadcast — otherwise the secret is published to
 * everyone it was meant to keep out, which is how a "PIN" turns into decoration.
 *
 * PolyForm Noncommercial 1.0.0. (c) 2026 Dr Sohil Momin.
 */
"use strict";
const http = require("http");

function createHost(opts) {
  opts = opts || {};
  const room = opts.room || "default";
  const app = opts.app || "";
  const pin = opts.pin ? String(opts.pin) : "";
  const clients = new Map();          // res -> board ("" = every board)
  const handlers = [];
  const history = [];                 // last N messages, for late joiners
  const HISTORY_MAX = opts.history === undefined ? 50 : opts.history;
  let seq = 0;                        // every message gets an id, so a reconnect can resume

  function write(res, event, data, id) {
    const head = id == null ? "" : "id: " + id + "\n";
    return head + "event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n";
  }

  /* A client on board "x" hears board "x" and the room-wide messages; a client
     that named no board hears everything, which is what every existing app
     already gets, so nothing that worked before changes behaviour. */
  function forBoard(board) {
    const out = [];
    for (const [res, b] of clients) {
      if (!board || !b || b === board) out.push(res);
    }
    return out;
  }

  function remember(msg, board, id) {
    if (!HISTORY_MAX) return;
    history.push({ id: id, board: board, msg: msg });
    if (history.length > HISTORY_MAX) history.shift();
  }

  function broadcast(msg, board) {
    const b = board == null ? "" : String(board);
    const id = ++seq;                 // so a reconnect can ask for what it missed
    remember(msg, b, id);
    const payload = write(null, "message", msg, id);
    for (const res of forBoard(b)) {
      try { res.write(payload); } catch (e) { clients.delete(res); }
    }
    handlers.forEach(function (h) { try { h(msg, b); } catch (e) {} });
    return forBoard(b).length;
  }

  /* A joiner needs the current state, not the tail of a message stream. */
  function snapshot(board, doc) {
    const b = board == null ? "" : String(board);
    const payload = write(null, "snapshot", { board: b, doc: doc });
    for (const res of forBoard(b)) {
      try { res.write(payload); } catch (e) { clients.delete(res); }
    }
    return forBoard(b).length;
  }

  /* ---------- files ----------
     "Send a file to the room." A message is text; a photo, a PDF or a spreadsheet is
     bytes, and putting them in the message would mean base64 inside the history the
     host replays to every joiner. So the bytes go to the host once and the room gets
     a small message that names them; anyone can then GET the file by id.

     Bounded on purpose, because this runs in memory on somebody's laptop: one file
     is capped (default 8 MB), the store is capped (default 32 MB) and the oldest file
     is evicted first. Over the cap is a 413 with a sentence, not a broken socket. */
  const maxFile = Math.max(0, Number(opts.maxFileBytes == null ? 8 * 1024 * 1024 : opts.maxFileBytes));
  const maxFiles = Math.max(0, Number(opts.maxFileTotal == null ? 32 * 1024 * 1024 : opts.maxFileTotal));
  const files = new Map();  // id -> { id, name, type, size, at, bytes }

  function totalFileBytes() {
    let total = 0;
    files.forEach(function (f) { total += f.size; });
    return total;
  }

  function evictToFit(need) {
    while (files.size && totalFileBytes() + need > maxFiles) {
      const oldest = files.keys().next().value;
      files.delete(oldest);
    }
  }

  function fileId() {
    return "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  const server = http.createServer(function (req, res) {
    const url = new URL(req.url, "http://localhost");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "content-type, x-room-pin");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");

    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }

    if (url.pathname === "/events") {
      const board = url.searchParams.get("board") || "";
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.write("retry: 2000\n\n");
      res.write(write(null, "hello", { room: room, app: app, board: board, pin: !!pin, clients: clients.size + 1 }));
      // Resume from where the client left off. EventSource reconnects on its own
      // (retry: 2000 above) and sends Last-Event-ID; without this, every blip
      // replayed the whole history and the app showed the last 50 messages twice.
      if (opts.replay) {
        const since = Number(req.headers["last-event-id"] || 0) || 0;
        history.forEach(function (h) {
          if (!h.board || !board || h.board === board) {
            if (h.id > since) res.write(write(null, "message", h.msg, h.id));
          }
        });
      }
      clients.set(res, board);
      const ping = setInterval(function () { try { res.write(": ping\n\n"); } catch (e) {} }, 15000);
      req.on("close", function () { clearInterval(ping); clients.delete(res); });
      return;
    }

    if (url.pathname === "/send" && req.method === "POST") {
      let body = "";
      req.on("data", function (c) { body += c; if (body.length > 1e6) req.destroy(); });
      req.on("end", function () {
        let msg;
        try { msg = JSON.parse(body); } catch (e) { msg = null; }
        if (!msg || typeof msg !== "object") {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "bad json" }));
          return;
        }
        if (pin && String(msg.pin == null ? "" : msg.pin) !== pin) {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "pin" }));
          return;
        }
        const board = msg.board == null ? "" : String(msg.board);
        delete msg.pin;                        /* the room never sees the secret */
        delete msg.board;                      /* and the routing field is not content */
        broadcast(msg, board);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, clients: clients.size }));
      });
      return;
    }

    if (url.pathname === "/file" && req.method === "POST") {
      const pinGiven = String(req.headers["x-room-pin"] || "");
      if (pin && pinGiven !== pin) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "pin" }));
        return;
      }
      const chunks = [];
      let size = 0;
      let refused = false;
      req.on("data", function (c) {
        size += c.length;
        if (size > maxFile) {
          refused = true;
          res.writeHead(413, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "too big", maxFileBytes: maxFile }));
          req.resume();   /* drain the rest so the 413 is actually delivered: destroying
                             the request here kills the socket mid-response and the next
                             upload on a kept-alive connection fails with no status */
          return;
        }
        chunks.push(c);
      });
      req.on("end", function () {
        if (refused) return;
        if (!size) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "empty" }));
          return;
        }
        const name = decodeURIComponent(String(req.headers["x-file-name"] || "file"));
        const type = String(req.headers["content-type"] || "application/octet-stream");
        evictToFit(size);
        const id = fileId();
        files.set(id, { id: id, name: name, type: type, size: size, at: Date.now(),
                        bytes: Buffer.concat(chunks) });
        const board = String(url.searchParams.get("board") || "");
        broadcast({ type: "file", id: id, name: name, mime: type, size: size,
                    url: "/file/" + id }, board);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, id: id, url: "/file/" + id, size: size }));
      });
      return;
    }

    if (url.pathname.indexOf("/file/") === 0 && req.method === "GET") {
      const id = url.pathname.slice("/file/".length);
      const file = files.get(id);
      if (!file) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "no such file" }));
        return;
      }
      res.writeHead(200, {
        "Content-Type": file.type,
        "Content-Length": file.size,
        "Content-Disposition": 'inline; filename="' + file.name.replace(/"/g, "") + '"',
        "Cache-Control": "no-store",
      });
      res.end(file.bytes);
      return;
    }

    if (url.pathname === "/files") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        ok: true,
        files: Array.from(files.values()).map(function (f) {
          return { id: f.id, name: f.name, mime: f.type, size: f.size, at: f.at };
        }),
        total: totalFileBytes(),
        maxFileBytes: maxFile,
        maxFileTotal: maxFiles,
      }));
      return;
    }

    if (url.pathname === "/" || url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, room: room, app: app, pin: !!pin, clients: clients.size }));
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  });

  return {
    room: room,
    app: app,
    listen: function (port) {
      return new Promise(function (resolve) {
        server.listen(port || 0, function () { resolve(server.address().port); });
      });
    },
    broadcast: broadcast,
    snapshot: snapshot,
    onMessage: function (h) { handlers.push(h); },
    files: function () { return Array.from(files.values()); },
    clients: function () { return clients.size; },
    close: function () {
      for (const res of Array.from(clients.keys())) { try { res.end(); } catch (e) {} }
      return new Promise(function (resolve) { server.close(function () { resolve(); }); });
    },
  };
}

module.exports = { createHost: createHost };
