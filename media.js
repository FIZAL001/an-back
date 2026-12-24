'use strict';
// Foto, video, suara, dan berkas. File dipotong 1 MB dan disimpan di database (tanpa layanan luar).
// Hemat tempat: lampiran dihapus otomatis setelah 14 hari.
const { MEDIA_CHUNK, readRaw, HttpError, cleanText, now } = require('../util');

const KINDS = ['image', 'video', 'audio', 'file'];
const MAX_BYTES = { image: 6 * 1048576, video: 16 * 1048576, audio: 6 * 1048576, file: 10 * 1048576 };
const KEEP_MS = 14 * 24 * 3600 * 1000;

module.exports = function register(env) {
  const { add, db, limit, getConvFor, uid } = env;
  const chunksOf = (m) => Math.ceil(Number(m.size) / MEDIA_CHUNK);

  add('POST', '/api/media/init', true, async ({ user, body }) => {
    if (!limit('mup:' + user.id, 20, 10 * 60 * 1000)) throw new HttpError(429, 'Terlalu banyak unggahan.');
    const kind = String(body.kind || '');
    if (!KINDS.includes(kind)) throw new HttpError(400, 'Jenis file tidak dikenal.');
    const size = body.size;
    if (!Number.isInteger(size) || size < 1 || size > MAX_BYTES[kind]) {
      throw new HttpError(400, `Ukuran file maksimal ${Math.round(MAX_BYTES[kind] / 1048576)} MB.`);
    }
    const name = cleanText(body.name || '', 120) || 'file';
    const mime = typeof body.mime === 'string' ? body.mime.slice(0, 80) : 'application/octet-stream';
    const dur = Number.isInteger(body.dur) && body.dur >= 0 && body.dur < 86400000 ? body.dur : 0;
    // bersihkan lampiran kedaluwarsa
    await db.run('DELETE FROM media_chunks WHERE media_id IN (SELECT id FROM media WHERE created_at < ?)', [now() - KEEP_MS]);
    const id = uid();
    await db.run('INSERT INTO media (id, owner_id, kind, path, name, mime, size, dur, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [id, user.id, kind, 'db', name, mime, size, dur, now()]);
    return { status: 201, data: { mediaId: id, chunkSize: MEDIA_CHUNK, chunks: Math.ceil(size / MEDIA_CHUNK) } };
  });

  const putChunk = async ({ user, params, raw }) => {
    const m = await db.get('SELECT * FROM media WHERE id = ? AND owner_id = ?', [params.id, user.id]);
    if (!m) throw new HttpError(404, 'Lampiran tidak ditemukan.');
    const used = await db.get('SELECT 1 AS x FROM media_links WHERE media_id = ?', [m.id]);
    if (used) throw new HttpError(400, 'Lampiran sudah dikirim.');
    const n = parseInt(params.n, 10);
    const total = chunksOf(m);
    if (!Number.isInteger(n) || n < 0 || n >= total) throw new HttpError(400, 'Nomor potongan tidak valid.');
    const expected = n === total - 1 ? Number(m.size) - n * MEDIA_CHUNK : MEDIA_CHUNK;
    if (!raw || raw.length !== expected) throw new HttpError(400, `Ukuran potongan harus ${expected} byte.`);
    await db.run(
      `INSERT INTO media_chunks (media_id, n, data) VALUES (?, ?, ?)
       ON CONFLICT (media_id, n) DO UPDATE SET data = excluded.data`,
      [m.id, n, raw]
    );
    return { ok: true };
  };
  putChunk.raw = true;
  add('PUT', '/api/media/:id/chunk/:n', true, putChunk);

  async function canRead(user, m) {
    if (m.owner_id === user.id) return true;
    const l = await db.get('SELECT ref_type, ref_id FROM media_links WHERE media_id = ?', [m.id]);
    if (!l) return false;
    if (l.ref_type === 'message') {
      const msg = await db.get('SELECT conv_id FROM messages WHERE id = ?', [l.ref_id]);
      if (!msg) return false;
      try { await getConvFor(user, msg.conv_id); return true; } catch (_) { return false; }
    }
    return l.ref_type === 'status' || l.ref_type === 'post';
  }

  add('GET', '/api/media/:id', true, async ({ user, params }) => {
    const m = await db.get('SELECT * FROM media WHERE id = ?', [params.id]);
    if (!m || !(await canRead(user, m))) throw new HttpError(404, 'Lampiran tidak ditemukan.');
    const have = await db.get('SELECT COUNT(*) AS n FROM media_chunks WHERE media_id = ?', [m.id]);
    if (Number(have.n) === 0) throw new HttpError(410, 'Lampiran sudah dihapus karena kedaluwarsa.');
    return { id: m.id, kind: m.kind, name: m.name, mime: m.mime, size: Number(m.size), dur: Number(m.dur), chunkSize: MEDIA_CHUNK, chunks: chunksOf(m) };
  });

  add('GET', '/api/media/:id/chunk/:n', true, async ({ user, params }) => {
    const m = await db.get('SELECT * FROM media WHERE id = ?', [params.id]);
    if (!m || !(await canRead(user, m))) throw new HttpError(404, 'Lampiran tidak ditemukan.');
    const n = parseInt(params.n, 10);
    if (!Number.isInteger(n) || n < 0 || n >= chunksOf(m)) throw new HttpError(400, 'Nomor potongan tidak valid.');
    const row = await db.get('SELECT data FROM media_chunks WHERE media_id = ? AND n = ?', [m.id, n]);
    if (!row) throw new HttpError(410, 'Lampiran sudah dihapus karena kedaluwarsa.');
    return { raw: Buffer.from(row.data) };
  });
};
