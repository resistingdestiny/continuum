/**
 * Home-page comparison. Wording is checked against ContinuumVault.sol,
 * ContinuumVaultDefi.sol and the README limitations.
 *
 * A leaked executor cannot pay an arbitrary address: pay() only reaches
 * allowlisted recipients, within per-tx and daily tinybar limits, and a
 * withdrawal to any other address reverts. On the DeFi vault the same key
 * can also swap along allowlisted paths. Output stays in the vault, but a
 * low minOut can accept a bad price, so value can leave to whoever moved
 * the pool. That bound is stated in the "behind Continuum" cell.
 */

export interface ComparisonRow {
  label: string;
  hotKey: string;
  behind: string;
}

export const COMPARISON_ROWS: ComparisonRow[] = [
  {
    label: "If the key leaks, the thief can",
    hotKey: "move everything, to any address, at once",
    behind:
      "pay only recipients the owner approved, within per-transaction and daily limits. A withdrawal to the thief's own address reverts. On the DeFi vault the same key can also swap along allowlisted paths, and a bad price can send value to whoever moved the pool. The output of an honest swap stays in the vault, and the day's limits still bound the loss.",
  },
  {
    label: "Identity",
    hotKey: "the name points at a key the thief now holds",
    behind: "the ENS name stays. Its records move to the new key.",
  },
  {
    label: "Time to recover",
    hotKey: "as long as it takes a human to notice and move funds by hand",
    behind: "the key is replaced on chain in about a minute",
  },
  {
    label: "Proof for counterparties",
    hotKey: "none",
    behind: "a signed attestation anchored on Hedera Consensus Service that anyone can re-check",
  },
  {
    label: "Who can always take back control",
    hotKey: "nobody but whoever holds the key",
    behind:
      "the owner's recovery key, separate from every key Continuum holds. Continuum's guardian can freeze and replace the key but cannot move funds.",
  },
];
