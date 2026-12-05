/** Loads the PQ identity keystore from <repo>/data/keystore/pq-identity.json (git-ignored, mode 600). */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { env } from "@continuum/shared";

export type PqKeystore = { publicKey: Uint8Array; secretKey: Uint8Array };

export function keystorePath(): string {
  return resolve(env.repoRoot, "data/keystore/pq-identity.json");
}

export function loadPqKeystore(): PqKeystore {
  const raw = JSON.parse(readFileSync(keystorePath(), "utf8")) as { publicKey: string; secretKey: string };
  return {
    publicKey: new Uint8Array(Buffer.from(raw.publicKey, "base64")),
    secretKey: new Uint8Array(Buffer.from(raw.secretKey, "base64")),
  };
}
