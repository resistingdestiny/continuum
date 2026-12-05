/**
 * Versioned credential statements signed with ML-DSA-65 (FIPS 204, via @noble/post-quantum).
 *
 * A statement binds an agent's persistent identity key to the execution account currently
 * authorised for a vault on a network. Counterparties verify the statement before trusting
 * a payment or a counterparty. This does NOT make Hedera or Ethereum accounts quantum-safe:
 * the accounts themselves still rely on classical ECDSA. It only makes this off-chain
 * authorisation statement verifiable under a post-quantum signature scheme.
 *
 * No custom cryptography here: all signing is ml_dsa65 from @noble/post-quantum.
 */
import { z } from "zod";
import { ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { EvmAddress, IsoTime, canonicalJson, sha256Hex } from "@continuum/shared";

export const CredentialStatement = z.object({
  v: z.literal(1),
  agentId: z.string().min(1),
  ensName: z.string().min(3),
  network: z.literal("hedera-testnet"),
  vault: EvmAddress,
  executionAccount: EvmAddress,
  credentialVersion: z.number().int().nonnegative(),
  issuedAt: IsoTime,
  expiresAt: IsoTime,
  /** previous execution accounts this statement supersedes */
  revokes: z.array(EvmAddress),
  nonce: z.string().min(8),
});
export type CredentialStatement = z.infer<typeof CredentialStatement>;

export const SignedCredentialStatement = z.object({
  statement: CredentialStatement,
  /** base64 ML-DSA-65 public key of the identity key that produced `signature` */
  publicKey: z.string().min(1),
  /** base64 ML-DSA-65 signature over canonicalJson(statement) */
  signature: z.string().min(1),
});
export type SignedCredentialStatement = z.infer<typeof SignedCredentialStatement>;

const b64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");
const unb64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "base64"));

export function statementBytes(statement: CredentialStatement): Uint8Array {
  return new TextEncoder().encode(canonicalJson(statement));
}

/** sha256 (0x-prefixed hex) of the canonical statement. This is what gets published to HCS. */
export function statementHash(statement: CredentialStatement): string {
  return sha256Hex(statementBytes(statement));
}

/** sha256 (0x-prefixed hex) of a raw ML-DSA-65 public key. Used as the identity key fingerprint. */
export function publicKeyHash(publicKey: Uint8Array): string {
  return sha256Hex(publicKey);
}

export function sign(statement: CredentialStatement, secretKey: Uint8Array): SignedCredentialStatement {
  const parsed = CredentialStatement.parse(statement);
  const signature = ml_dsa65.sign(statementBytes(parsed), secretKey);
  const publicKey = ml_dsa65.getPublicKey(secretKey);
  return { statement: parsed, publicKey: b64(publicKey), signature: b64(signature) };
}

export type VerificationOptions = {
  /** ML-DSA-65 public key the verifier trusts for this agent's identity */
  trustedPublicKey: Uint8Array;
  expectedVault: string;
  expectedNetwork: "hedera-testnet";
  /** statements with credentialVersion below this are stale and rejected */
  minCredentialVersion: number;
  /** verifier's clock; defaults to now */
  now?: Date;
  /** execution accounts the verifier considers revoked */
  revokedExecutionAccounts?: readonly string[];
};

export type VerificationCheck = { name: string; passed: boolean; detail?: string };
export type VerificationResult = { valid: boolean; checks: VerificationCheck[] };

export function verify(signed: SignedCredentialStatement, opts: VerificationOptions): VerificationResult {
  const checks: VerificationCheck[] = [];
  const push = (name: string, passed: boolean, detail?: string) => checks.push({ name, passed, detail });

  const parsed = SignedCredentialStatement.safeParse(signed);
  if (!parsed.success) {
    push("wellFormed", false, parsed.error.issues[0]?.message ?? "invalid shape");
    return { valid: false, checks };
  }
  push("wellFormed", true);
  const { statement, publicKey, signature } = parsed.data;
  const pub = unb64(publicKey);
  const sig = unb64(signature);

  const sigOk = pub.length === 1952 && sig.length === 3309 && ml_dsa65.verify(sig, statementBytes(statement), pub);
  push("signatureValid", sigOk);

  const trusted = Buffer.compare(Buffer.from(pub), Buffer.from(opts.trustedPublicKey)) === 0;
  push("trustedKey", trusted, trusted ? undefined : "statement key is not the trusted identity key");

  const versionOk = statement.credentialVersion >= opts.minCredentialVersion;
  push("credentialVersionFresh", versionOk,
    versionOk ? undefined : `credentialVersion ${statement.credentialVersion} < minimum ${opts.minCredentialVersion}`);

  const now = opts.now ?? new Date();
  const notExpired = new Date(statement.expiresAt).getTime() > now.getTime();
  push("notExpired", notExpired, notExpired ? undefined : `expired at ${statement.expiresAt}`);
  const issuedSane = new Date(statement.issuedAt).getTime() <= now.getTime();
  push("issuedInPast", issuedSane, issuedSane ? undefined : `issuedAt ${statement.issuedAt} is in the future`);

  const vaultOk = statement.vault.toLowerCase() === opts.expectedVault.toLowerCase();
  push("vaultBinding", vaultOk,
    vaultOk ? undefined : `statement vault ${statement.vault} != expected ${opts.expectedVault}`);
  const networkOk = statement.network === opts.expectedNetwork;
  push("networkBinding", networkOk,
    networkOk ? undefined : `statement network ${statement.network} != expected ${opts.expectedNetwork}`);

  const revoked = new Set((opts.revokedExecutionAccounts ?? []).map((a) => a.toLowerCase()));
  const notRevoked = !revoked.has(statement.executionAccount.toLowerCase());
  push("executionAccountNotRevoked", notRevoked,
    notRevoked ? undefined : `execution account ${statement.executionAccount} is in the verifier's revocation set`);

  return { valid: checks.every((c) => c.passed), checks };
}

export type IssueOptions = {
  agentId: string;
  ensName: string;
  vault: string;
  executionAccount: string;
  credentialVersion: number;
  /** ms from now until expiry; default 24h */
  ttlMs?: number;
  revokes?: string[];
  nonce?: string;
  now?: Date;
};

export function issueCredentialStatement(secretKey: Uint8Array, opts: IssueOptions): SignedCredentialStatement {
  const now = opts.now ?? new Date();
  const statement: CredentialStatement = CredentialStatement.parse({
    v: 1,
    agentId: opts.agentId,
    ensName: opts.ensName,
    network: "hedera-testnet",
    vault: opts.vault,
    executionAccount: opts.executionAccount,
    credentialVersion: opts.credentialVersion,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + (opts.ttlMs ?? 24 * 60 * 60 * 1000)).toISOString(),
    revokes: opts.revokes ?? [],
    nonce: opts.nonce ?? crypto.getRandomValues(new Uint8Array(16)).reduce((s, b) => s + b.toString(16).padStart(2, "0"), ""),
  });
  return sign(statement, secretKey);
}

export function verifyCredentialStatement(
  signed: SignedCredentialStatement,
  opts: VerificationOptions,
): VerificationResult {
  return verify(signed, opts);
}
