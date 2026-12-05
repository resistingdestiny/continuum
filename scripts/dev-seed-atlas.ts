/**
 * Dev helper: register "atlas" as a demo agent in the local store so the paid
 * endpoints accept it while the identity/customer-agent workstreams finish
 * wiring real registration. Uses only public (non-secret) env values.
 */
import { env, nowIso, store } from "../packages/shared/src/index.ts";

const agent = {
  agentId: "atlas",
  ensName: env.opt("ATLAS_ENS_NAME") ?? "atlas.continuum-demo.eth",
  network: "hedera-testnet",
  exerciseEligible: true,
  registeredAt: nowIso(),
  note: "demo seed; real registration replaces this",
};
store.put("agent", "atlas", agent, "atlas");
console.log("seeded agent doc: atlas");
