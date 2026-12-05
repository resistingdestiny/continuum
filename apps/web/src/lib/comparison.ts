/**
 * Home-page comparison. Wording is checked against ContinuumVault.sol,
 * ContinuumVaultDefi.sol and the README limitations.
 *
 * A leaked executor cannot pay an arbitrary address: pay() only reaches
 * allowlisted recipients, within per-tx and daily tinybar limits, and a
 * withdrawal to any other address reverts. On the DeFi vault the same key
 * can also swap along allowlisted paths. Output stays in the vault, but a
 * low minOut can accept a bad price, so value can leave to whoever set the
 * pool price. That bound is the footnote under the table, not the cell.
 */

/** The row whose cell is the live recovery time. */
export const RECOVERY_TIME_LABEL = "Recovery";

export interface ComparisonRow {
  label: string;
  hotKey: string;
  behind: string;
  /** Footnote marker, rendered after the cell. The note lives under the table. */
  note?: string;
}

export const COMPARISON_ROWS: ComparisonRow[] = [
  {
    label: "A leaked key",
    hotKey: "drains everything, to anyone",
    behind: "pays approved recipients only, within limits",
    note: "1",
  },
  {
    label: "Identity",
    hotKey: "keeps pointing at the stolen key",
    behind: "the ENS name stays; its records follow the new key",
  },
  {
    label: RECOVERY_TIME_LABEL,
    hotKey: "manual, if someone notices",
    behind: "",
  },
  {
    label: "Proof",
    hotKey: "none",
    behind: "a signed attestation anyone can re-check",
  },
  {
    label: "Final control",
    hotKey: "whoever holds the key",
    behind: "the owner's recovery key, held off Continuum's machines. Continuum's guardian can't move funds itself; any key it installs stays inside the allowlist and limits.",
  },
];

export const COMPARISON_FOOTNOTE =
  "On the DeFi vault the key can also swap within limits, and a bad swap price can still leak value.";
