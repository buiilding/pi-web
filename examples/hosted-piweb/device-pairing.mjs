import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const random = () => randomBytes(32).toString("base64url");
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const accountPattern = /^[a-f0-9]{64}$/;
const pairingLifetime = 10 * 60 * 1000;
const maxPendingPairings = 1000;

/** Store one-time pairing requests and account-owned computer credentials. */
export function createDevicePairing(databasePath) {
  const db = new DatabaseSync(databasePath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS device_pairings (
      pairing_hash TEXT PRIMARY KEY, claim_hash TEXT NOT NULL,
      name TEXT NOT NULL, expires INTEGER NOT NULL, account TEXT
    );
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, account TEXT NOT NULL, name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE
    );
  `);

  return {
    /** Begin a pairing; the connector keeps the claim secret private. */
    begin(name, now = Date.now()) {
      if (typeof name !== "string" || !name.trim() || name.length > 120 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error("Invalid computer name");
      const pairing = random();
      const claim = random();
      db.prepare("DELETE FROM device_pairings WHERE expires <= ?").run(now);
      if (db.prepare("SELECT COUNT(*) AS count FROM device_pairings").get().count >= maxPendingPairings) throw new Error("Pairing capacity reached");
      db.prepare("INSERT INTO device_pairings (pairing_hash, claim_hash, name, expires) VALUES (?, ?, ?, ?)")
        .run(hash(pairing), hash(claim), name.trim(), now + pairingLifetime);
      return { pairing, claim, expires: now + pairingLifetime };
    },
    /** Approve a pending pairing for the authenticated account, once only. */
    approve(pairing, account, now = Date.now()) {
      if (!tokenPattern.test(pairing) || !accountPattern.test(account)) return false;
      const result = db.prepare("UPDATE device_pairings SET account = ? WHERE pairing_hash = ? AND account IS NULL AND expires > ?")
        .run(account, hash(pairing), now);
      return result.changes === 1;
    },
    /** Exchange the connector's claim secret for a persistent device credential. */
    claim(pairing, claim, now = Date.now()) {
      if (!tokenPattern.test(pairing) || !tokenPattern.test(claim)) return null;
      db.exec("BEGIN IMMEDIATE");
      try {
        const row = db.prepare("SELECT account, name FROM device_pairings WHERE pairing_hash = ? AND claim_hash = ? AND account IS NOT NULL AND expires > ?")
          .get(hash(pairing), hash(claim), now);
        if (!row) { db.exec("ROLLBACK"); return null; }
        const id = random();
        const token = random();
        db.prepare("INSERT INTO devices (id, account, name, token_hash) VALUES (?, ?, ?, ?)")
          .run(id, row.account, row.name, hash(token));
        db.prepare("DELETE FROM device_pairings WHERE pairing_hash = ?").run(hash(pairing));
        db.exec("COMMIT");
        return { id, token };
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    /** Resolve a device token without exposing credentials to account listings. */
    authenticate(id, token) {
      if (!tokenPattern.test(id) || !tokenPattern.test(token)) return null;
      return db.prepare("SELECT id, account, name FROM devices WHERE id = ? AND token_hash = ?").get(id, hash(token)) ?? null;
    },
    list(account) {
      if (!accountPattern.test(account)) return [];
      return db.prepare("SELECT id, name FROM devices WHERE account = ? ORDER BY name, id").all(account);
    },
    get(account, id) {
      if (!accountPattern.test(account) || !tokenPattern.test(id)) return null;
      return db.prepare("SELECT id, name FROM devices WHERE account = ? AND id = ?").get(account, id) ?? null;
    },
    revoke(account, id) {
      if (!accountPattern.test(account) || !tokenPattern.test(id)) return false;
      return db.prepare("DELETE FROM devices WHERE account = ? AND id = ?").run(account, id).changes === 1;
    },
    close() { db.close(); },
  };
}
