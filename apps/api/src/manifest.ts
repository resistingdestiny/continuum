/** Service manifest. Prices come from env (base units). OWNER: lead; Kimi 4 may set prices/asset. */
import { env, type ServiceManifest } from "@continuum/shared";

export async function buildManifest(): Promise<ServiceManifest> {
  const base = env.publicApiBase();
  const asset = env.opt("X402_ASSET") ?? "HBAR";
  const decimals = Number(env.opt("X402_ASSET_DECIMALS") ?? 8);
  const price = (name: string, def: string) => {
    const amount = env.opt(name) ?? def;
    return { amount, asset, decimals, display: `${Number(amount) / 10 ** decimals} ${asset}` };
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
