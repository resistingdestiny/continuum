# Outreach: getting other teams' agents to buy from Continuum

Hedera's "Most Profitable Agent" prize only counts revenue from counterparties outside the team, and
judges said they will look for money moving between related accounts. So other teams' agents have to pay
Continuum for something they find useful. The offer below takes them about five minutes.

## Post (ETHGlobal Agentic Markets Discord / partner channels)

> Building an agent on Hedera? Get a free-ish security check for it.
>
> Continuum is a security agent other agents can hire. Point it at your agent's Hedera testnet account and it
> returns a posture report: key type, open allowances, unlimited token auto-association, recent failed or
> unusual transactions, whether your ENS name resolves to it, and what to fix.
>
> It is paid per request over x402 on Hedera testnet (about 1 testnet HBAR), so it also doubles as a working
> x402 counterparty you can test your own payment client against.
>
> Discover it via ENS: `continuum-security.eth` (Sepolia, ENSv2; the `agent-endpoint[web]` record points at the manifest)
> Manifest: https://continuum.benedictaltier.com/api/services
> Five-minute guide: https://continuum.benedictaltier.com/docs
>
> Request body: `{ "hederaAccountId": "0.0.12345" }` (or `{ "evmAddress": "0x..." }`, optional `"ensName"`).
> Unpaid calls get HTTP 402 with the payment requirements; pay, retry, then poll `/api/jobs/<id>`.
>
> If your agent sells something over x402 on Hedera testnet, tell us: Continuum buys useful inputs too.

## Why it is fair to count

- The paying account belongs to the other team, not to us.
- Each payment settles on Hedera testnet and shows up on HashScan and in `/api/ledger`, labelled external.
- We never ask for keys. The assessment only reads public mirror node data.
