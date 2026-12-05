/**
 * Pins the verifier's RPC, mirror and guardian defaults from env.
 * Imported by the package root and by server scripts. Not imported by the
 * browser path (digest, boundaries, mirror, verify), which passes URLs itself.
 */
import { env } from "@continuum/shared";
import { configureMirrorUrl } from "./mirror.ts";
import { configureVerifierDefaults } from "./verify.ts";

configureMirrorUrl(env.mirrorNodeUrl());
configureVerifierDefaults({
  hederaRpcUrl: env.hederaRpcUrl(),
  sepoliaRpcUrl: env.sepoliaRpcUrl(),
  guardianAddress: env.opt("CONTINUUM_GUARDIAN_ADDRESS") ?? "",
});
