/**
 * Who can do what, read from the vault contracts and the ENS operator grant.
 *
 * Owner's recovery key: Hedera recovery authority is onlyRecovery
 * (setLimits, setRecipientAllowed, sweep, unfreeze) and onlyGuardianOrRecovery
 * (freeze, rotateExecutor). sweep moves funds anywhere. pay and swaps are executor-only.
 * It has no ENS role: it is a different key from the ENS controller and may be held by
 * someone else, so the two get separate rows.
 * Agent's ENS controller: deploys the PermissionedResolver and holds ALL_ROLES
 * (packages/identity setup.ts: the resolver owner initializes with every role, then
 * grants the operator a subset). It can edit execution records and the treasury record,
 * and has no role on the vault.
 * Continuum's guardian key: onlyGuardianOrRecovery for freeze and rotateExecutor.
 * IContinuumVault.sol: the guardian can never move funds, raise limits, or edit the allowlist.
 * Agent's execution key: pay() to allowlisted recipients within per-tx and daily limits.
 * ContinuumVaultDefi.sol swapExactHbarForTokens / swapExactTokensForHbar: executor only,
 * allowlisted path, output back to the vault, within the day's limits.
 * Continuum's model: no signer. The LLM proposes; policy and a key act. All cells empty.
 * Continuum's ENS operator: packages/identity OPERATOR_DELEGATED_KEYS (execution,
 * credential version, status, attestation) plus setAddress on the Hedera coin type.
 * Treasury is not in that grant. An operator write to it reverts.
 */

export type Cell = "yes" | "no" | "limits";

export interface PermissionRow {
  id: string;
  label: string;
  note?: string;
  cells: Record<string, { mark: Cell; reason: string }>;
}

export const PERMISSION_COLUMNS = [
  { id: "anywhere", label: "Move funds anywhere" },
  { id: "pay", label: "Pay approved recipients" },
  { id: "swap", label: "Swap within limits" },
  { id: "freeze", label: "Freeze the vault" },
  { id: "rotate", label: "Replace the execution key" },
  { id: "limits", label: "Change limits or allowlist" },
  { id: "ensExec", label: "Edit ENS execution records" },
  { id: "ensTreasury", label: "Edit ENS treasury record" },
] as const;

const no = (reason: string) => ({ mark: "no" as const, reason });
const yes = (reason: string) => ({ mark: "yes" as const, reason });
const limits = (reason: string) => ({ mark: "limits" as const, reason });

export const PERMISSION_ROWS: PermissionRow[] = [
  {
    id: "owner",
    label: "Owner's recovery key",
    note: "Hedera vault",
    cells: {
      anywhere: yes("sweep: recovery authority only, to any address"),
      pay: no("pay: executor only"),
      swap: no("swaps: executor only, output stays in the vault"),
      freeze: yes("freeze: guardian or recovery authority"),
      rotate: yes("rotateExecutor: guardian or recovery authority"),
      limits: yes("setLimits and setRecipientAllowed: recovery authority only"),
      ensExec: no("a different key from the agent's ENS controller"),
      ensTreasury: no("a different key from the agent's ENS controller"),
    },
  },
  {
    id: "ensController",
    label: "Agent's ENS controller",
    note: "Sepolia resolver",
    cells: {
      anywhere: no("no role on the vault"),
      pay: no("no role on the vault"),
      swap: no("no role on the vault"),
      freeze: no("no role on the vault"),
      rotate: no("no role on the vault"),
      limits: no("no role on the vault"),
      ensExec: yes("holds every resolver role, including execution records"),
      ensTreasury: yes("holds every resolver role, including treasury"),
    },
  },
  {
    id: "guardian",
    label: "Continuum's guardian key",
    cells: {
      anywhere: no("the guardian cannot move funds itself. An execution key it installs can pay, within the same limits"),
      pay: no("pay: executor only"),
      swap: no("swaps: executor only"),
      freeze: yes("freeze: guardian or recovery authority"),
      rotate: yes("rotateExecutor: guardian or recovery authority"),
      limits: no("setLimits and the allowlist: recovery authority only"),
      ensExec: no("the guardian key is not the ENS operator"),
      ensTreasury: no("treasury: the agent's ENS controller only"),
    },
  },
  {
    id: "executor",
    label: "Agent's execution key",
    cells: {
      anywhere: no("a payment to any other address reverts RecipientNotAllowed"),
      pay: limits("pay: allowlisted recipients, within per-transaction and daily limits"),
      swap: limits("swaps: allowlisted path, output back to the vault, within the day's limits"),
      freeze: no("freeze: guardian or recovery authority"),
      rotate: no("rotateExecutor: guardian or recovery authority"),
      limits: no("setLimits: recovery authority only"),
      ensExec: no("the execution key cannot edit ENS"),
      ensTreasury: no("treasury: the agent's ENS controller only"),
    },
  },
  {
    id: "model",
    label: "Continuum's model",
    cells: {
      anywhere: no("the model never holds a key"),
      pay: no("the model never holds a key"),
      swap: no("the model never holds a key"),
      freeze: no("the model proposes. A key acts, after policy"),
      rotate: no("the model proposes. A key acts, after policy"),
      limits: no("the model never holds a key"),
      ensExec: no("the model never holds a key"),
      ensTreasury: no("the model never holds a key"),
    },
  },
  {
    id: "operator",
    label: "Continuum's ENS operator",
    cells: {
      anywhere: no("an ENS operator key cannot call the vault"),
      pay: no("an ENS operator key cannot call the vault"),
      swap: no("an ENS operator key cannot call the vault"),
      freeze: no("freeze: guardian or recovery authority"),
      rotate: no("rotateExecutor: guardian or recovery authority"),
      limits: no("setLimits: recovery authority only"),
      ensExec: yes("delegated: execution, credential version, status, attestation"),
      ensTreasury: no("treasury is not in the operator grant. An operator write reverts"),
    },
  },
];
