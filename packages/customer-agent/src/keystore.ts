/**
 * Atlas keystore. Holds Atlas's own executor keys; Continuum never sees them.
 * Stored at data/keystore/atlas.json (git-ignored, mode 600). Never log or return keys.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { env, type EvmAddress } from "@continuum/shared";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";

export type KeyStatus = "active" | "retired" | "leaked";

interface KeystoreFile {
  current: EvmAddress | null;
  keys: Record<EvmAddress, { key: string; status: KeyStatus }>;
}

const PATH = resolve(env.repoRoot, "data/keystore/atlas.json");

function addressOf(pk: string): EvmAddress {
  const hex = (pk.startsWith("0x") ? pk : `0x${pk}`) as Hex;
  return privateKeyToAccount(hex).address;
}

export class Keystore {
  private data: KeystoreFile;

  constructor(path = PATH) {
    this.path = path;
    if (existsSync(path)) {
      this.data = JSON.parse(readFileSync(path, "utf8")) as KeystoreFile;
    } else {
      this.data = { current: null, keys: {} };
      const bootstrap = env.opt("ATLAS_EXECUTOR_KEY");
      if (bootstrap) {
        this.add(bootstrap, "active");
        this.data.current = addressOf(bootstrap);
      }
      this.persist(path);
    }
  }

  private path: string;

  private persist(path = this.path): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    chmodSync(path, 0o600);
  }

  current(): EvmAddress {
    if (!this.data.current) throw new Error("keystore has no current executor (set ATLAS_EXECUTOR_KEY)");
    return this.data.current;
  }

  add(privateKey: string, status: KeyStatus): EvmAddress {
    const address = addressOf(privateKey);
    this.data.keys[address] = { key: privateKey, status };
    this.persist();
    return address;
  }

  has(address: EvmAddress): boolean {
    // `in` is true for inherited names ("toString", "constructor") on a JSON-parsed object.
    return Object.hasOwn(this.data.keys, address);
  }

  status(address: EvmAddress): KeyStatus | undefined {
    return this.data.keys[address]?.status;
  }

  setStatus(address: EvmAddress, status: KeyStatus): void {
    const entry = this.data.keys[address];
    if (!entry) throw new Error(`keystore has no key for ${address}`);
    entry.status = status;
    this.persist();
  }

  setCurrent(address: EvmAddress): void {
    if (!this.data.keys[address]) throw new Error(`keystore has no key for ${address}`);
    this.data.current = address;
    this.persist();
  }

  /**
   * Raw key material for Atlas's own signing operations (executor client, atlasPayer).
   * Internal use only: never log, return, or transmit it beyond Atlas's own process.
   */
  privateKeyOf(address: EvmAddress): Hex {
    const entry = this.data.keys[address];
    if (!entry) throw new Error(`keystore has no key for ${address}`);
    const k = entry.key;
    return (k.startsWith("0x") ? k : `0x${k}`) as Hex;
  }

  listPublic(): { address: EvmAddress; status: KeyStatus; current: boolean }[] {
    return Object.entries(this.data.keys).map(([address, k]) => ({
      address: address as EvmAddress,
      status: k.status,
      current: address === this.data.current,
    }));
  }
}
