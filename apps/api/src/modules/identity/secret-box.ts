import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * Encrypts small secrets (TOTP seeds) before they go into the database, so a
 * database leak alone does not expose them. AES-256-GCM, key from the
 * environment. Format: `v2.<iv>.<tag>.<ciphertext>` with AAD (or legacy `v1`
 * without AAD) in base64url.
 */
export class SecretBox {
  private readonly key: Buffer;

  constructor(base64Key: string) {
    this.key = Buffer.from(base64Key, "base64");
    if (this.key.length !== 32) throw new Error("AUTH_SECRET_KEY must be 32 bytes, base64-encoded");
  }

  seal(plaintext: string, aad?: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv, { authTagLength: 16 });
    if (aad !== undefined) cipher.setAAD(Buffer.from(aad, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const version = aad !== undefined ? "v2" : "v1";
    return [version, iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
  }

  open(sealed: string, aad?: string): string {
    const parts = sealed.split(".");
    if (parts.length !== 4) throw new Error("Unknown secret format");
    const [version, iv, tag, ciphertext] = parts;
    if ((version !== "v1" && version !== "v2") || !iv || !tag || ciphertext === undefined) throw new Error("Unknown secret format");
    if (version === "v2" && aad === undefined) throw new Error("Missing secret AAD");
    const ivBuf = Buffer.from(iv, "base64url");
    const tagBuf = Buffer.from(tag, "base64url");
    if (ivBuf.length !== 12 || tagBuf.length !== 16) throw new Error("Invalid secret parameters");
    const decipher = createDecipheriv("aes-256-gcm", this.key, ivBuf, { authTagLength: 16 });
    if (version === "v2" && aad !== undefined) decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(tagBuf);
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
  }
}
