-- Optional zero-credit-card media storage fallback inside Cloudflare D1 (used automatically when R2 binding MEDIA is not attached).
CREATE TABLE IF NOT EXISTS media_blobs (
  object_key TEXT PRIMARY KEY,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  data_base64 TEXT NOT NULL,
  created_at TEXT NOT NULL
);
