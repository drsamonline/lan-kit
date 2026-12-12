# Changelog
## 1.2.0 — 2026-12-12
### Added
- **`sendFile` — send a file to the room.** A message is text; a photo or a PDF is
  bytes, and base64 inside the history the host replays to every joiner is the wrong
  shape. The bytes go to the host once (`POST /file`), the room gets a small message
  naming them (`{type:"file", id, name, mime, size, url}`), and anyone can fetch it
  with `GET /file/<id>` — `c.fileUrl(id)` builds that URL. `File`, `Blob`, a string or
  an ArrayBuffer all work.
- Bounded on purpose: `maxFileBytes` (8 MB) per file, `maxFileTotal` (32 MB) for the
  store, oldest evicted first. Over the cap is `413 too big`, an empty body is `400`,
  and the room's PIN is required (`X-Room-Pin`) exactly as on `/send`.
- `GET /files` lists what the host holds and what its caps are.

### Fixed
- A `413` used to destroy the request while the response was still being written, so
  the next upload on a kept-alive connection failed with no status at all. The body is
  drained instead, and the test that caught it ("an empty upload is refused") is in the
  suite.

### Verified
- 54 assertions (42 before): upload, byte-identical download, the message the room
  receives, the listing, 404, 413, 400, and eviction when the store is full.


## 1.0.0 — 2026-10-25

- **Licence: PolyForm Noncommercial 1.0.0.** Every repository now carries the canonical text
  from polyformproject.org with the Required Notice line, and the four places a repo states
  its licence agree: LICENSE, the SPDX headers, the README and package.json.
- **The public demo is the app.** A build now fails if `docs/play/index.html` is not the app,
  because a demo running older code is two code paths for one program.
