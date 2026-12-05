/**
 * Service manifest. Prices come from env (base units). The advertised asset is
 * the one the payment gate actually accepts (HBAR, tinybars), never a separate
 * env override that the gate would reject. Display formatting is integer math.
 */
import { env, type ServiceManifest } from "@continuum/shared";
import { HBAR_DECIMALS, formatBaseUnits } from "@continuum/payments";

export async function buildManifest(): Promise<ServiceManifest> {
  const base = env.publicApiBase();
  const asset = "HBAR";
  const decimals = HBAR_DECIMALS;
  const price = (name: string, def: string) => {
    const raw = env.opt(name) ?? def;
    const amount = /^\d+$/.test(raw) ? raw : def;
    return { amount, asset, decimals, display: `${formatBaseUnits(amount, decimals)} ${asset}` };
  };
  return {
    name: "Continuum",
    ensName: env.opt("CONTINUUM_ENS_NAME") ?? "unset",
    description: "Security-as-a-service for autonomous agents: posture assessment, controlled recovery exercises, verifiable recovery attestations.",
    payTo: env.opt("CONTINUUM_ACCOUNT_ID") ?? "unset",
    apiBase: base,
    services: [
      { id: "security_assessment", method: "POST", path: "/api/assessments", description: "Security posture assessment of a protected agent's treasury, execution authority and identity.", price: price("PRICE_ASSESSMENT", "100000000"), paymentScheme: "x402", network: "hedera:testnet" },
      { id: "recovery_exercise", method: "POST", path: "/api/recovery-exercises", description: "Controlled credential-compromise exercise with autonomous rotation, independent verification and an HCS-anchored attestation.", price: price("PRICE_RECOVERY", "500000000"), paymentScheme: "x402", network: "hedera:testnet" },
      { id: "attestation_verification", method: "GET", path: "/api/attestations/:id/verify", description: "Independent verification of a Continuum recovery attestation against on-chain evidence.", price: price("PRICE_VERIFY", "10000000"), paymentScheme: "x402", network: "hedera:testnet" },
    ],
    supportedNetworks: ["hedera:testnet"],
    attestationSigner: (env.opt("CONTINUUM_ATTESTER_ADDRESS") ?? "0x0000000000000000000000000000000000000000") as `0x${string}`,
    hcsTopicId: env.opt("CONTINUUM_HCS_TOPIC_ID"),
  };
}
