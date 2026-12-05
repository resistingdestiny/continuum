/**
 * Generates an ML-DSA-65 keypair for the PQ identity key.
 * Secret key goes to <repo>/data/keystore/pq-identity.json (git-ignored, mode 600).
 * Public key goes to packages/pq-identity/keys/atlas.pub.b64 (committed, safe to share).
 * Prints ONLY the public key hash and the public key path. Never prints secret material.
 */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { env, sha256Hex } from "@continuum/shared";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const keystoreDir = resolve(env.repoRoot, "data/keystore");
const keystorePath = resolve(keystoreDir, "pq-identity.json");
const pubPath = resolve(PACKAGE_ROOT, "keys/atlas.pub.b64");

if (existsSync(keystorePath) && !process.argv.includes("--force")) {
  console.error(`Keystore already exists at data/keystore/pq-identity.json (use --force to rotate).`);
  process.exit(1);
}

const { publicKey, secretKey } = ml_dsa65.keygen();
mkdirSync(keystoreDir, { recursive: true });
writeFileSync(
  keystorePath,
  JSON.stringify(
    {
      scheme: "ML-DSA-65 (FIPS 204)",
      createdAt: new Date().toISOString(),
      publicKey: Buffer.from(publicKey).toString("base64"),
      secretKey: Buffer.from(secretKey).toString("base64"),
    },
    null,
    2,
  ) + "\n",
);
chmodSync(keystorePath, 0o600);

mkdirSync(dirname(pubPath), { recursive: true });
writeFileSync(pubPath, Buffer.from(publicKey).toString("base64") + "\n");

console.log(`publicKeyHash (sha256): ${sha256Hex(publicKey)}`);
console.log(`public key file: ${pubPath}`);
console.log(`secret keystore: data/keystore/pq-identity.json (mode 600, git-ignored)`);
