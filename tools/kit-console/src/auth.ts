import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { hash, identifier, record, secret } from "./protocol.ts";
import QRCode from "qrcode";
import {
  base32Encode,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  totpUri,
  verifyTotp,
} from "./totp.ts";
import type { Store } from "./store.ts";

export const sessionCookie = "kit_admin_session";
const hexToken = /^[0-9a-f]{64}$/u;
const validToken = (value: string) =>
  value.length === 64 && hexToken.test(value);
const passwordFormat = /^scrypt\$([0-9a-f]{32})\$([0-9a-f]{128})$/u;
const scryptOptions = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const dummyHash = `scrypt$${randomBytes(16).toString("hex")}$${randomBytes(64).toString("hex")}`;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, scryptOptions, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

function validPassword(password: unknown): password is string {
  return (
    typeof password === "string" &&
    password.length > 0 &&
    Buffer.byteLength(password, "utf8") <= 1024
  );
}

export async function hashPassword(password: string) {
  if (!validPassword(password)) throw new Error("INVALID_PASSWORD");
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

export function readSessionCookie(header = "") {
  const candidates = header
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(sessionCookie + "="));
  const token = candidates[0]?.slice(sessionCookie.length + 1);
  return candidates.length === 1 && token && validToken(token)
    ? token
    : undefined;
}

export function csrfMatches(expected: string, provided: unknown) {
  return (
    typeof provided === "string" &&
    validToken(provided) &&
    validToken(expected) &&
    timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(provided, "hex"))
  );
}

const windowMs = 15 * 60_000;
class LoginLimiter {
  private readonly buckets = new Map<string, { count: number; end: number }>();
  private cleanupAt = 0;
  private take(key: string, limit: number, now: number) {
    const prior = this.buckets.get(key);
    const bucket =
      prior && now < prior.end ? prior : { count: 0, end: now + windowMs };
    if (bucket.count >= limit || (!prior && this.buckets.size >= 20_000))
      throw new Error("RATE_LIMITED");
    bucket.count++;
    this.buckets.set(key, bucket);
  }

  takeIp(ip: string, now: number) {
    if (now >= this.cleanupAt) {
      for (const [key, value] of this.buckets)
        if (now >= value.end) this.buckets.delete(key);
      this.cleanupAt = now + 60_000;
    }
    this.take(ip, 30, now);
  }

  clearUser(ip: string, username: string) {
    this.buckets.delete(ip + "/" + username);
  }

  takeUser(ip: string, username: string, now: number) {
    this.take(ip + "/" + username, 5, now);
  }
}

type AdminUser = { id: string; username: string };
export type AdminSession = {
  user: AdminUser;
  csrf_token: string;
  expires_at: string;
};

export class AdminAuth {
  private readonly limiter = new LoginLimiter();
  private readonly pending = new Map<
    string,
    {
      id: string;
      passwordHash: string;
      key: Buffer;
      expires: number;
    }
  >();
  private verifying = 0;
  constructor(
    private readonly store: Store,
    private readonly run: <T>(operation: () => Promise<T>) => Promise<T>,
    readonly sessionSeconds: number,
    private readonly now = Date.now,
    private readonly totpKey?: Buffer,
  ) {}

  async assertReady(schemaVersion: number) {
    if (schemaVersion < 12) throw new Error("TOTP_SCHEMA_REQUIRED");
    const rows = await this.store.query<{ totp_secret: Buffer }>(
      "SELECT totp_secret FROM admin_accounts WHERE totp_secret IS NOT NULL",
    );
    for (const row of rows) {
      if (!this.totpKey) throw new Error("TOTP_KEY_REQUIRED");
      try {
        decryptTotpSecret(row.totp_secret, this.totpKey);
      } catch {
        throw new Error("INVALID_TOTP_KEY");
      }
    }
  }

  async login(ip: string, input: unknown) {
    const now = this.now();
    this.limiter.takeIp(ip, now);
    const body = record(input);
    const username = identifier(body.username);
    this.limiter.takeUser(ip, username, now);
    const password = body.password;
    if (!validPassword(password)) throw new Error("INVALID_PASSWORD");
    if (this.verifying >= 4) throw new Error("RATE_LIMITED");
    this.verifying++;
    let account:
      | (AdminUser & { password_hash: string; totp_secret: Buffer | null })
      | undefined;
    let enrolling = false;
    let matchedStep: number;
    let token: string;
    let csrf: string;
    try {
      account = await this.run(
        async () =>
          (
            await this.store.query<
              AdminUser & { password_hash: string; totp_secret: Buffer | null }
            >(
              "SELECT id,username,password_hash,totp_secret FROM admin_accounts WHERE username=? AND status='active'",
              [username],
            )
          )[0],
      );
      const parsed = account?.password_hash.match(passwordFormat);
      const [, salt, key] = parsed ?? dummyHash.match(passwordFormat)!;
      const actual = await derive(password, Buffer.from(salt!, "hex"));
      if (
        !timingSafeEqual(actual, Buffer.from(key!, "hex")) ||
        !account ||
        !parsed
      )
        throw new Error("UNAUTHORIZED");
      const stored = account.totp_secret;
      if (!this.totpKey) throw new Error("TOTP_ENROLL_REQUIRED");
      let totpSecret: Buffer;
      if (stored === null) {
        if (body.setup !== true) throw new Error("TOTP_ENROLL_REQUIRED");
        if (body.enrollment === undefined) {
          const key = generateTotpSecret();
          const id = secret();
          this.pending.set(account.id, {
            id,
            passwordHash: account.password_hash,
            key: encryptTotpSecret(key, this.totpKey),
            expires: now + 300_000,
          });
          const accountId = account.id;
          setTimeout(() => {
            if (this.pending.get(accountId)?.id === id)
              this.pending.delete(accountId);
          }, 300_000).unref();
          return {
            enrollment: id,
            qr: await QRCode.toDataURL(totpUri(username, key), { width: 256 }),
            manual: base32Encode(key),
          };
        }
        const pending = this.pending.get(account.id);
        if (
          !pending ||
          pending.id !== body.enrollment ||
          pending.passwordHash !== account.password_hash ||
          pending.expires <= now
        )
          throw new Error("TOTP_SETUP_EXPIRED");
        totpSecret = decryptTotpSecret(pending.key, this.totpKey);
        enrolling = true;
      } else {
        if (body.enrollment !== undefined)
          throw new Error("TOTP_SETUP_EXPIRED");
        if (body.code === undefined || body.code === "")
          throw new Error("TOTP_REQUIRED");
        try {
          totpSecret = decryptTotpSecret(stored, this.totpKey);
        } catch {
          throw new Error("UNAUTHORIZED");
        }
      }
      const verified = verifyTotp(totpSecret, body.code, now);
      if (verified === null) throw new Error("UNAUTHORIZED");
      if (enrolling) {
        this.pending.delete(account.id);
        account.totp_secret = encryptTotpSecret(totpSecret, this.totpKey);
      }
      matchedStep = verified;
      token = secret();
      csrf = secret();
    } finally {
      this.verifying--;
    }
    const tokenHash = hash(token);
    const enrolledSecret = account.totp_secret;
    const session = await this.run(() =>
      this.store.transaction(async () => {
        if (enrolling) {
          await this.store.query(
            "UPDATE admin_totp_enrollment SET totp_secret=? WHERE id=?",
            [enrolledSecret, account.id],
          );
          await this.store.query(
            "UPDATE admin_sessions SET revoked_at=? WHERE account_id=? AND revoked_at IS NULL",
            [new Date(this.now()), account.id],
          );
        }
        await this.store.query(
          `UPDATE admin_accounts SET totp_last_step=?
           WHERE id=? AND status='active' AND password_hash=? AND totp_secret=?
             AND (totp_last_step IS NULL OR totp_last_step<?)`,
          [
            matchedStep,
            account.id,
            account.password_hash,
            enrolledSecret,
            matchedStep,
          ],
        );
        const [updated] = await this.store.query<{
          affected: number | bigint;
        }>("SELECT ROW_COUNT() AS affected");
        if (Number(updated?.affected) !== 1) throw new Error("UNAUTHORIZED");
        const created = new Date(this.now());
        const expires = new Date(
          created.getTime() + this.sessionSeconds * 1000,
        );
        await this.store.query(
          `INSERT INTO admin_sessions(token_hash,account_id,csrf_token,expires_at,created_at)
           SELECT ?,id,?,?,? FROM admin_accounts WHERE id=? AND status='active' AND password_hash=? AND totp_secret=?`,
          [
            tokenHash,
            csrf,
            expires,
            created,
            account.id,
            account.password_hash,
            enrolledSecret,
          ],
        );
        return this.lookup(tokenHash);
      }),
    );
    this.limiter.clearUser(ip, username);
    return { token, session };
  }

  private async lookup(tokenHash: string): Promise<AdminSession> {
    const [row] = await this.store.query<
      AdminUser & { csrf_token: string; expires_at: string }
    >(
      `SELECT a.id,a.username,s.csrf_token,s.expires_at
       FROM admin_sessions s JOIN admin_accounts a ON a.id=s.account_id
       WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>? AND a.status='active' AND a.totp_secret IS NOT NULL`,
      [tokenHash, new Date(this.now())],
    );
    if (!row) throw new Error("UNAUTHORIZED");
    return {
      user: { id: row.id, username: row.username },
      csrf_token: row.csrf_token,
      expires_at: new Date(
        row.expires_at.replace(" ", "T") + "Z",
      ).toISOString(),
    };
  }

  require(token: string | undefined) {
    if (!token) throw new Error("UNAUTHORIZED");
    return this.run(() => this.lookup(hash(token)));
  }

  revoke(token: string) {
    return this.run(() =>
      this.store.query(
        "UPDATE admin_sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL",
        [new Date(this.now()), hash(token)],
      ),
    );
  }
}
