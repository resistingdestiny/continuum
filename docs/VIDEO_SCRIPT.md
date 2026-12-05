# Demo video script (about 3 minutes)

Narrated by a person (no text-to-speech). Screen: the live site at 1920x1080. Every hash shown is a real
testnet transaction; click through to HashScan or Etherscan at least twice so viewers see that.

Timings are targets. Read at a normal pace; the exercise itself takes about 90 seconds, so the middle
section is narrated over the live timeline as it fills in.

---

## 0:00 The problem (landing page)

> AI agents now hold money and sign transactions. The usual setup is one hot key that is the agent's
> identity, its wallet and its signer all at once. If that key leaks, the agent loses its treasury and
> its name in the same moment.
>
> Continuum is a security agent that other agents hire to fix that.

## 0:20 The idea (landing page, three cards)

> It separates three things. Identity lives on ENS and never moves. Capital sits in a vault contract on
> Hedera. Continuum holds a guardian key that can freeze it or replace its execution key. It can't move
> funds itself, and any key it puts in is still bound by the vault's allowlists and limits. And the execution key, the
> one that does daily work, is replaceable. If it leaks, Continuum swaps in a new one and proves it.

## 0:40 Discovery and payment (dashboard, press "Run live recovery exercise")

> This is Atlas, a customer agent. It has never been told where Continuum lives. It looks up
> continuum-security.eth on ENS, reads the service endpoint from the record, and asks for a recovery
> exercise. The server answers HTTP 402: payment required. Atlas pays five HBAR over x402 on Hedera and
> gets a job back.

(Click the payment chip once: HashScan opens on the real transfer. Come back.)

## 1:05 The compromise (timeline: exercise.attack, monitor.incident)

> Now the test. Atlas's current execution key is treated as leaked, and the "attacker" immediately tries
> to drain the vault to an address that isn't on the allowlist. The vault rejects it on chain. Continuum
> sees the incident.

## 1:20 The decision (timeline: decide.done, policy)

> Continuum's model looks at the evidence and proposes rotating the key. That proposal is only a
> proposal: a deterministic policy checks it against what this agent subscribed to, the real vault
> state and the daily rotation limit. The model never touches a private key, and it cannot sign anything.

## 1:35 The rotation (timeline: provision, guardian.rotate, retired_key, permitted_payment)

> Atlas generates its own new key. Continuum never sees it. The guardian swaps it into the vault. Then
> two checks that matter: the old key tries again and is rejected, and the new key makes an ordinary
> allowlisted payment, which goes through.

(Click the "Vault rejected the retired key" chip: HashScan shows the revert.)

## 2:00 Treasury (timeline: defi steps)

> With the incident closed, Continuum's treasury step reads the market, proposes a small move into a
> stable asset, checks it against the same limits, and executes it through the vault. The output stays
> in the vault.

## 2:15 Same name, new key (open Atlas's identity page)

> And the identity: atlas.continuum-security.eth now points at the new key, live from Sepolia. Continuum
> was allowed to update exactly the execution records on Atlas's name and nothing else. It cannot
> redirect the treasury record; only Atlas's owner can.

## 2:30 Proof (open the attestation, press Verify)

> Finally the attestation: every transaction and the checks our verifier ran against the chain, signed
> and anchored on Hedera Consensus Service. Anyone can re-verify it. As an experiment, Atlas also gets a
> post-quantum signed statement of its new credential, which is not part of the result yet.

## 2:45 Economics (economics page)

> Continuum runs as a business. It charges for assessments and exercises, it buys inputs from other
> agents over x402 when it needs them, and the ledger reconciles to real Hedera transactions. Payments
> from our own test accounts are labelled as demo, never as revenue from customers.

## 2:55 Close (landing page)

> Identity that stays put, capital that stays protected, keys you can lose and recover. Continuum.

---

## Recording checklist

- Run one exercise first so the dashboard has a completed timeline to fall back on.
- Wait for the cooldown to clear before recording the live run (the button shows it).
- Browser zoom 100%, 1920x1080, hide bookmarks bar.
- Final cut between 2:00 and 4:00 (ETHGlobal rule), 720p or higher.
