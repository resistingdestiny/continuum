# Continuum: ETHGlobal Agentic Markets prizes, ENSv2 state, Sepolia faucets

Researched 2026-12-05. Verification levels are marked as follows:
- **[on-chain]**: checked live with `cast` against Sepolia or mainnet public RPCs today.
- **[official doc]**: read today from docs.ens.domains, GitHub (ensdomains) or CDP and Alchemy docs.
- **[copied prize text]**: verbatim text from a participant's copy of the prize page.
- **[secondary]**: paraphrased by other teams.

## Source caveat (read first)

`ethglobal.com/events/agenticmarkets/*` returns a Cloudflare "Verify you are human" challenge to every automated fetch. That includes WebFetch, curl, r.jina.ai and the local headed Chromium; the archive has no copy. I did **not** try to get past the CAPTCHA.

Part A is therefore built from public GitHub repos of other teams who pasted the pages:

- **Verbatim copy of the Prizes tab, copied 2026-12-01:** `tusharshah21/recourse-agents` `docs/pre-event/research/PRIZES.md`. It covers 5 prizes; Uniswap was still "coming soon" then.
- **Paraphrases, re-read 2026-12-02 and 12-03:**
  - `AgenticPlace/marketspace` `docs/project/PRIZES.md`, which adds the Uniswap final text and ParticleCS.
  - `redwing-381/hackathon-kit` `research/agentic-markets-sponsors.md` (12-01).
  - `redwing-381/hackathon-kit` `research/agentic-markets-hedera-workshop.md`, notes on the Hedera judges' live Q&A.
- **Paraphrase of info/details (submission rules), read 12-04 and re-checked 12-05:** `dorakingx/clauseguard` `docs/official-rules.md`.

The sources agree with each other. **Before submitting, someone should open https://ethglobal.com/events/agenticmarkets/prizes and https://ethglobal.com/events/agenticmarkets/info/details in a normal browser once to confirm.**

---

## PART A: Prizes

### Event basics [secondary, consistent across 4 sources]

- **Format:** async and online. The event page says "December 3 – 10, 2026".
- **Deadline:** "Sunday, December 6th 2026 at 12:00 pm EST", which is **17:00 UTC Dec 6**. "Late submissions won't be accepted".
- **Total pool:** "$50,000 in prizes". Partner pools:

  | Partner | Pool |
  |---|---|
  | Hedera | $15k |
  | Uniswap Foundation | $5k |
  | ENS | $5k |
  | Tachi | $1.75k |
  | ParticleCS | $1.75k (added Dec 2–3) |
  | Finalists | Top 10 teams |

- **Partner limit:** **at most 3 partner prizes per project.** Several tracks from one partner count as one, so Hedera Most Profitable plus Smartest DeFi uses one slot.
- **Judging:**
  - Round 1 is async screening on Dec 6, after submissions; about the top 20% advance.
  - Round 2 is live finalist judging on Mon Dec 7: a 4 min demo plus 3 min Q&A.
  - Partner judging is separate and async. "Most prizes at async events go to projects that are not finalists" (hackathon-kit note).
- **Overall criteria:** Technicality, Originality, Practicality, Usability (UI/UX/DX), WOW factor.
- **Finalist prize (top 10), per person:**

  | Team size | Prize | Travel |
  |---|---|---|
  | Solo | 250 USDC | none |
  | 2 people | 250 USDC | 250 USDC |
  | 3–5 people | 1,000 USDC | 500 USDC |

  Every finalist also gets $828 off ETHGlobal Plus, a hoodie and $10k in AWS credits. [copied prize text]

### General submission requirements (info/details) [secondary: clauseguard, hackathon-kit, MakerMind]

- **Where:** submit through the Hacker Dashboard with title, description and repository link. The last form step selects up to 3 partner prizes. For each partner the form asks how its tools were used, plus feedback.
- **Demo video:**
  - **2–4 minutes**; "uploads under 2 or over 4 minutes are rejected".
  - **At least 720p**.
  - No speed-up and no phone recording.
  - **"DO NOT use a text to speech synthesizer / AI Voiceover"**, so a human voice is required.
  - "DO NOT play music with text on the video describing your project (instead of talking)".
  - Slides are suggested.
  - This 2–4 min rule is stricter than Hedera's "five minutes or less", so it wins.
- **Tracks:**
  - **From Scratch (Classic):** work begins after kickoff; public libraries and starter kits are OK if you are transparent about them. Pre-built projects lose partner-prize and finalist eligibility.
  - **Continuity:** an existing repo is allowed, but only new work is judged and pre-existing work must be clearly documented.
- **Version control:** "large single commits or missing histories may be disqualified". The repo should prove the work was done during the hackathon.
- **AI use is allowed with attribution:** say which parts, files or assets were AI-assisted. Projects built entirely by AI "without meaningful human contribution may lose partner-prize and finalist eligibility". With spec-driven development, "you must include all spec files, prompts, and planning artifacts" in the repo.
- **Finalists:** to be a finalist you need a deployed site anyone can try and attendance on the Monday Zoom call (noegng brief, secondary).

### (1) Hedera: Most Profitable Agent, $7,000 (1st $4,000 / 2nd $2,000 / 3rd $1,000) [copied prize text]

> An agent that costs money to run is a tool. An agent that earns more than it costs is a business. Build an agent on Hedera that pays its own way. It should earn from real counterparties, pay for its own inference, data and compute, and keep running without you topping it up. The agent with the healthiest books wins.

Ideas listed:
- Service agent (sells behind x402, pays its model costs)
- Subcontracting agent
- Market agent (HTS spread)
- Adaptive agent

**Qualification Requirements (verbatim):**
- An agent with its own Hedera account that both earns and spends. It must receive at least one payment for work done and pay for at least one of its own inputs.
- A revenue and cost ledger covering the demo period, with transactions viewable on HashScan.
- Revenue must come from counterparties other than the builder. Payments from your own wallets do not count.
- Public GitHub repo with a README covering setup, architecture and the economic model.
- Demo video of five minutes or less showing the agent earning and spending.

**Extra points (verbatim):**
- Running on mainnet with real revenue, however small
- Earning from other teams' agents during the hackathon
- Revenue and cost ledger published on HCS
- Discoverable by other agents through UCP or a directory
- On-chain agent identity using ERC-8004 or HCS-14

Resources: Scaffold HBAR, Hedera Skills (github.com/hedera-dev/hedera-skills), Hedera Agent Kit JS, **Blocky402 facilitator (https://blocky402.com/)**.

**Judge hints from the Hedera workshop Q&A (Dec 2, paraphrased by hackathon-kit):**
- Not "most profit". It "is easy to game"; judges check:
  - whether money moves between the same or related accounts,
  - the timing of transactions,
  - whether the business makes technical sense.
- Aim to "actually create real revenue".
- Testnet is the minimum; mainnet is a good signal, especially for this track.
- Paper trades are allowed but detectable.

Fit for Continuum: sell security checks behind x402, earn from other teams' agents, and pay for inference and data. The hard part is the external revenue requirement.

### (2) Hedera: Smartest DeFi Agent, $7,000 (4k / 2k / 1k) [copied prize text]

> Most DeFi apps follow rules. We want ones that make decisions. Build an AI agent that thinks for itself on Hedera. It might trade a prediction market on breaking news, move limit orders as the market shifts, or step in before a leveraged position gets liquidated. Build your own protocol, plug into an existing one, or start from one of the templates below. We're judging how smart and useful your agent is, not how much it makes.

Ideas listed:
- News trader
- Liquidation guardian
- Smart DCA
- Order manager on SaucerSwap
- **Treasury agent: "Proposes moves for a multisig to approve, then executes them once signed."**

**Qualification Requirements (verbatim):**
- An AI agent that decides on and executes at least one DeFi action on Hedera testnet or mainnet, such as a trade, order, deposit, repayment or vote.
- Public GitHub repo with a README covering setup, architecture and how the agent makes its decisions.
- Demo video of five minutes or less showing the agent making a decision and acting on it.

**Extra points (verbatim):**
- Reacts to live data such as oracle prices, news or onchain events
- Guardrails like spending limits or human approval for large moves
- Useful decision audit trail on HCS
- Multiple agents coordinating or competing
- Pays for its own data via x402
- On-chain agent identity using ERC-8004 or HCS-14

**Judge hints:**
- **Novelty** matters: "not a reskin ... not something copied from Solana onto Hedera", and "something that really needs AI and agentic reasoning".
- Multi-chain is fine if Hedera plays an important role. The Schedule Service (HSS) was pointed to as uniquely Hedera.
- Spoken answer: tracks "don't have to be DeFi". **But the written text requires at least one DeFi action.** Make sure Continuum does a real DeFi action on Hedera, for example:
  - the treasury vault agent moves, withdraws or deposits funds on SaucerSwap or Bonzo when a threat is detected,
  - with guardrails and HCS logs.

Continuum fits this track well: a treasury vault, guardrails, an HCS audit trail, x402-paid threat data and ENS/HCS-14 identity line up with the extra-points list.

Also listed: **Built on Hedera, $1,000, split evenly, Continuity Track only**. It needs an existing Hedera project plus substantive new work, and a README separating old from new.

### (3) ENS: Best Integration of AI Agents with ENSv2, $5,000 (1st $2,000 / 2nd $1,500 / 3rd $1,000 / 4th $500) [copied prize text]

> AI agents need persistent, human-readable identities too, especially agents that pay for themselves, trade onchain, and talk to each other. Build a functional project where ENSv2 gives your agents a name others can find, verify, and pay. Manage your agent fleet as a subtree of your namespace: spawn new agents under it, or let an evolutionary loop prune the weak ones and regrow the fleet. Use Enhanced Access Control to delegate the rights to edit specific records of your name to an agent, or let agents share them with each other. Publish what an agent does and how to reach it over MCP or A2A, link its name to its entry in an onchain agent registry, list the accounts it operates with each account's signed consent, and declare which assets and chains it prefers to be paid in.

**Qualification Requirements (verbatim):**

> It should be obvious how ENS improves your agent's identity or discoverability, not just a cosmetic add-on. Your agents' names must be registered on Sepolia or Mainnet and resolve, with bonus points for Mainnet. Demo must be functional (no hard-coded values). Submit with a link to a working live demo, as a video alone won't qualify.

Links:
- ENSIP-25 (AI Agent Registry ENS Name Verification)
- ENSIP-26 (Agent Text Records)
- ENSIP-28 (ENS Name Owned Accounts)
- ENSIP-31 (Payment Preferences)
- ENSv2 docs
- Agent-native CLI (ens-cli)
- Building with AI

Hints:
- **A live demo URL is mandatory.**
- The title says **ENSv2**; a Thai team's notes from the dashboard say "deep ENSv2" (secondary).
- Judges will look for the listed feature requests:
  - subname fleet (subregistry),
  - **Enhanced Access Control** (per-record delegation via `grantSetterRoles` / role bitmaps),
  - ENSIP-26 endpoints,
  - ENSIP-25 registry link,
  - ENSIP-28 owned accounts with signed consent,
  - ENSIP-31 payment preferences.
- Resolution must be live: discovery through ENS, with no hard-coded endpoints or addresses.
- Mainnet gives bonus points. A mainnet 5+ character .eth costs **8 USDC/yr** in real USDC on ENSv2 [on-chain: `getRegisterPrice` on mainnet ETHRegistrar], plus gas at about 1 gwei today.

A good reference implementation exists. Callwise (`RomarioKavin1/callwise` `JUDGING.md` and `packages/callwise-ens`) registered `callwise-a82de4.eth` on Sepolia ENSv2. It uses:
- its own UserRegistry with subnames,
- ENSIP-26 `agent-context` and `agent-endpoint[x402]`,
- EAC per-text-key roles, with on-chain reverted unauthorized writes shown as proof.

### (4) Other prizes Continuum could plausibly add (max 3 partners total: Hedera + ENS + one)

1. **ParticleCS: Best Governed Agentic App with Bloxchain Protocol, $1,750 (1k / 500 / 250)** [secondary, AgenticPlace re-read 12-03; Leash and Writarc checklists agree].
   - Pitch: governed accounts with on-chain guardrails. Workshop title: "Don't Hand Agents the Master Key".
   - Requirements:
     - Use the latest public `@bloxchain/contracts` and `@bloxchain/sdk` with the official deployment addresses (https://github.com/PracticalParticle/Bloxchain-Protocol/blob/main/official-deployed-addresses.json).
     - Deploy on an officially supported network with at least one governed account. Supported networks include Sepolia, Base Sepolia, OP Sepolia and Arbitrum Sepolia. **Hedera is NOT supported.**
     - Public repo with setup, architecture and explorer/tx links.
     - **A 2–4 min video showing one allowed and one rejected action enforced on-chain.**
     - Root-level `FEEDBACK.md`, plus the Bloxchain Builder Feedback Form (https://forms.gle/DKkTisEkeEeh7nay7), mentioned in the write-up.
   - Fit for an agent-security product: **best thematic fit** of the extras.
   - Extra work: mint a governed account on Sepolia with `BasicFactory.cloneBlox`, then show one allowed and one rejected transaction. One team measured about 76.7M gas for the mint on Sepolia, which is cheap at current gas prices.
2. **Uniswap Foundation: Build with Uniswap, $3,000 (1.5k / 1k / 500)**, plus a $2,000 Continuity-only pool (1k / 1k) [secondary].
   - Requirements: public open-source repo, `FEEDBACK.md` in the repo, and the completed Uniswap Developer Feedback Form (https://developers.uniswap.org/hackathon-feedback) linking to it.
   - The README should point at the exact contracts and lines of code.
   - Fit: weaker, for example a treasury swap through the Uniswap API.
3. **Tachi: Best Agentic App on Bitcoin with Tachi, $1,750** [copied prize text]. Requires deploying a contract on **Bitcoin Signet** via Tachi plus a working E2E flow. Its inspirations mention x402 and "Guarded agentic DeFi ... show one allowed action and one rejected one". Fit: **poor**, because of the new chain and the 1M gas/tx cap.
4. **Agentic Markets Finalist (top 10):** no partner slot needed. Needs From Scratch (or properly documented Continuity), a deployed site and the live call on Dec 7.

---

## PART B: ENSv2 state (as of 2026-12-05)

### Is ENSv2 deployed?

**Mainnet: YES, live and the default.**
- docs.ens.domains/learn/deployments says "ENSv2 is live on Ethereum Mainnet and is the default deployment". It describes the v1 contracts as "legacy. New registrations through them are disabled."
- [on-chain] The mainnet Universal Resolver `0xeEeE…EeEe` returns `ROOT_REGISTRY() = 0x2553c09b…91e`, which is the ENSv2 RootRegistry.
- ens-cli README: mainnet uses the Oct 26, 2026 deployment, "which the mainnet Universal Resolver now reports as active".
- Note: the older tutorial and readiness pages still say only "deployed on Sepolia for testing". They are stale.

**Sepolia: YES, ENSv2 is live.**
- It is the contracts-v2 deployment of Oct 1, 2026.
- The deployments page says the Sepolia Universal Resolver and the ENS apps resolve through it.
- [on-chain] The Sepolia Universal Resolver returns `ROOT_REGISTRY() = 0xB458D6a3…C43f` (the ENSv2 RootRegistry).

**Sepolia ENSv1: not usable for new registrations.**
- The docs say "These ENSv1 contracts still exist on Sepolia but are no longer in use."
- [on-chain] `BaseRegistrar.controllers(0xfb3cE5D0…F968) = false`: the old ETHRegistrarController is no longer authorised.
- The BaseRegistrar's owner is now ETHRenewerV1 (`0xf2ece449…e045`).
- Result: **the classic v1 Sepolia controller cannot register names anymore.** Its `available()` still says true, but `register` would revert. Use ENSv2.
- The prize is titled "with ENSv2", so v1-style names are not the way to go. Nothing says v1 names are explicitly excluded, but v1 is effectively dead on Sepolia anyway.

### Sepolia ENSv2 addresses [official doc + ens-cli config, cross-checked]

| Contract | Address |
|---|---|
| Universal Resolver (proxy, same on all chains; viem's built-in sepolia config already uses it) | `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` |
| RootRegistry | `0xb458d6a3a77919449d03e7a6903c26827c1ec43f` |
| ETHRegistry (.eth registry) | `0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4` |
| **ETHRegistrar (registration controller)** | `0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3` |
| ETHRenewerV1 | `0xf2ece44980778966b8a0FccB3A9E339440f6e045` |
| **VerifiableFactory (deploys per-owner resolvers and user registries)** | `0xDa70306C98E97eCe36F997a21368e53298572991` |
| **PermissionedResolverImpl (OwnedResolver implementation)** | `0x115eb53F0c60696633855F90b138178Fb40b2b2C` |
| PublicResolverV2 | `0xdc4a563d00f5c3012b699794eb9e13a561be386f` |
| UserRegistry implementation (subregistry) | `0x9BD8a88719068D09ecee662f36C0E3856708366a` (ens-cli config) |
| UserRegistryImpl (docs table, from the sepolia-adhoc folder) | `0x0822d199699f0a9d378617817a1439663234a126` |
| StandardRentPriceOracle | `0x8196665d4ca7488b6474a9ec8e7d2719fb42263a` |
| **MockUSDC (registration payment token, 6 decimals, OPEN `mint`)** | `0x240b0316Df57887DBBE58b586508b19e633a14aa` |
| MockDAI (alternative payment token) | `0xf6fac8a58a0be13b9197f27c41b73162fe32572b` |
| ReverseRegistrarAdapter | `0x56bce5e727faa9d237341bb5b9e8a03d5919779d` |
| DefaultReverseRegistrarAdapter | `0x36f97328e843e37520cbf530e9402791c2754066` |

Sources: https://docs.ens.domains/learn/deployments, https://github.com/ensdomains/ens-cli/blob/main/src/lib/contracts.ts, and the contracts-v2 deployment at https://github.com/ensdomains/contracts-v2/tree/07e55a05/contracts/deployments/sepolia.

### Key ENSv2 facts that differ from v1

- **Registration is paid in an ERC-20, not ETH.**
  - On Sepolia it is MockUSDC. Its `mint(address,uint256)` has no access control. The ENS docs say "anyone can mint themselves a balance" [official doc]. [on-chain] Simulating a mint from a random address succeeds, using about 43k gas.
  - Then `approve` the ETHRegistrar for the price.
- **Price** [on-chain, `getRegisterPrice(label, 31536000, MockUSDC)`]:

  | Label length | Price for 1 year |
  |---|---|
  | 5+ characters | **8 USDC** (8000021 units) |
  | 4 characters | 160 USDC |
  | 2 characters | reverts |

  Premium is 0. Mainnet is the same: 8 real USDC/yr.
- **Availability on Sepolia:**
  - `continuum`, `continuumguard` and `continuum-sec-agent-7x` are **available** [on-chain].
  - On mainnet, `continuum` is **taken**.
- **Registration uses commit/reveal.** Wait at least 60 s after the commit is mined.
- **Resolvers are per owner.**
  - Each owner deploys their own `PermissionedResolver` proxy (an "OwnedResolver") via VerifiableFactory at a deterministic CREATE2 address.
  - That address can be predicted and committed to before the resolver is deployed.
  - The v1 PublicResolver cannot write records for v2 names.
- **Setters on the deployed Sepolia resolver take DNS-encoded names, not namehash** [ABI of the deployed impl]:
  - `setText(bytes name, string key, string value)`
  - `setAddress(bytes name, uint256 coinType, bytes addr)`
  - `setData(bytes name, string key, bytes value)` (ENSIP-24 data records, needed for ENSIP-28 and ENSIP-31)
  - `setContenthash`
  - `grantSetterRoles(bytes setter, address account)` (EAC delegation per record)
  - `initialize((address,uint256)[] grants, bytes[] calls)`
  - plus `multicall`
  - (Main-branch source has moved to namehash setters, so check what you are calling.)
- **Reads go through `resolve(bytes,bytes)` (ENSIP-10) via the Universal Resolver.** [on-chain] `text()` and `data()` both resolve through the UR on a live Sepolia v2 name; `data()` returns empty bytes rather than reverting.

### Simplest programmatic path on Sepolia

**Option A: ens-cli + viem `sendTransaction`.** The CLI only emits `{to,data,value}` calldata; you sign and send.

```sh
npm i -g "https://pkg.pr.new/ensdomains/ens-cli/@ensdomains/cli@main"   # preview build, "not production-ready"
OWNER=0xYourAgentEOA
# 0) mint MockUSDC (viem writeContract): MockUSDC.mint(OWNER, 100_000_000n)  -> 100 USDC
# 1) deploy the OwnedResolver and initialise ETH addr + text records in the same tx
ens resolver deploy $OWNER --name continuum.eth --chain sepolia --json \
  --records '[{"type":"address","address":"'$OWNER'","coinType":60},
              {"type":"text","key":"agent-context","value":"..."},
              {"type":"text","key":"agent-endpoint[mcp]","value":"https://.../mcp"}]'
#    -> {to,data,value,resolver,...}; send it from OWNER (the deployer must be OWNER)
# 2) commit (picks up the deployed resolver automatically, or pass --resolver)
ens register commit continuum.eth --owner $OWNER --resolver $RESOLVER --chain sepolia --json   # SAVE secret
# 3) wait >= 60 s; approve ETHRegistrar 0xf633…a3d3 for `ens price continuum.eth --chain sepolia` total (8 USDC)
ens register reveal continuum.eth --owner $OWNER --secret 0x... --resolver $RESOLVER --chain sepolia --json   # value must be 0
# 4) more records (multicall), primary name
ens set batch continuum.eth --chain sepolia --data '[{"type":"text","key":"url","value":"https://..."}, ...]'
ens set name continuum.eth --chain sepolia
# 5) subnames for the fleet
ens subregistry deploy continuum.eth --deployer $OWNER --chain sepolia --json
ens subregistry set continuum.eth --registry 0x... --chain sepolia
ens subname create guard1.continuum.eth --owner 0xAgent --chain sepolia
# read
ens get text continuum.eth --key agent-context --chain sepolia
ens get address continuum.eth --chain sepolia
ens whois continuum.eth --chain sepolia
```

ens-cli limits:
- `--records` and `set batch` support only the `address`, `text` and `contenthash` types.
- **No `data` type.** For ENSIP-28 and ENSIP-31 data records, call `PermissionedResolver.setData(dnsEncode(name), key, bytes)` directly with viem.
- ens-cli also exists as an MCP server (`ens --mcp`, `ens mcp add`).

**Option B: pure viem.** Use ABIs from ens-cli `src/lib/contracts.ts`:

```text
ETHRegistrar.makeCommitment(label, owner, secret, subregistry=0x0, resolver, duration, referrer=0x0) -> bytes32
ETHRegistrar.commit(commitment)
ETHRegistrar.getRegisterPrice(label, duration, paymentToken) -> (base, premium)
MockUSDC.mint(owner, amt); MockUSDC.approve(ETHRegistrar, base+premium)
ETHRegistrar.register(label, owner, secret, subregistry, resolver, duration, paymentToken, referrer)
```

Resolver deployment goes through `VerifiableFactory.deployProxy`. The salt is `keccak256(abi.encode(keccak256("OwnedResolver"), owner, 0))`, which ens-cli computes for you, so it is easiest to take that calldata from ens-cli.

**Resolving** is plain viem (>= 2.35 per ENS readiness docs; latest is 2.58.10). It works unchanged for v2 names:

```ts
const c = createPublicClient({ chain: sepolia, transport: http(RPC) })
await c.getEnsAddress({ name: normalize('continuum.eth') })
await c.getEnsText({ name: normalize('continuum.eth'), key: 'agent-endpoint[mcp]' })
```

For data records, call UR `resolve(dnsEncode(name), encodeFunctionData(data(namehash(name), key)))` and decode the result as `bytes`. Do not hard-code a UR address; viem uses its built-in one.

### Cost on Sepolia [on-chain]

Measured from Callwise's real Sepolia ENSv2 setup txs (Dec 4):

| Step | Gas used |
|---|---|
| OwnedResolver deploy | **7.63M** (state-creation heavy) |
| Commit | 127k |
| Register | 780k |
| Records multicall (several texts) | 497k |
| Single text update | 71k |
| UserRegistry deploy (only if you want subnames) | 903k |
| Each subname register | about 495k |

- **Total for 1 name plus about 8 text records: roughly 9–10M gas** (add about 1.4M more for a subregistry and one subname).
- Sepolia gas price right now is **about 0.0004 gwei** (base fee 435,393 wei; Callwise txs paid 21 to 517k wei/gas). So the whole flow costs **about 0.000005 ETH today**.
- Even at a 1 gwei spike it is about 0.01 ETH. Hold **0.01–0.02 Sepolia ETH** as a safe buffer.
- The registration fee itself is free MockUSDC.

### ENSIP record formats to set [official doc]

**ENSIP-26 Agent Text Records** (draft; https://docs.ens.domains/ensip/26). These are normal ENSIP-5 text records.

- `agent-context`: free-form text describing the agent and how to interact with it ("plain text, Markdown, YAML, JSON, etc."). It MAY reference ENSIP-25 `agent-registration` and `agent-endpoint` records.
- `agent-endpoint[<protocol>]`: the value "MUST be a valid URL, including IPFS URIs". Protocol IDs align with ERC-8004 services:
  - `mcp`
  - `a2a`
  - `web`
  - Others "MAY be used as the ecosystem evolves". Callwise used `agent-endpoint[x402]`, so that would be a custom extension.
- Examples:
  - `agent-endpoint[mcp] = https://token-swap.mcp`
  - `agent-endpoint[a2a] = https://token-swap.a2a`
  - `agent-endpoint[web] = https://agent.example.com/`

**ENSIP-25 Agent registry verification** (draft; https://docs.ens.domains/ensip/25). Text record.

- Key: `agent-registration[<ERC-7930 registry address>][<agentId>]`
- Value: non-empty, conventionally `"1"`.
- Example for ERC-8004 on mainnet, agent 167: `agent-registration[0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432][167]`
- For a Sepolia or Hedera ERC-8004 registry, encode that chain's ID. **I did not verify the Sepolia or Hedera ERC-8004 registry address.**

**ENSIP-28 Name Owned Accounts** (draft; https://docs.ens.domains/ensip/28). These are **ENSIP-24 data records (bytes), not text**, so they need `setData`.

- `accounts[<chainId>]`: value `abi.encode(address a1, address a2, ...)`. The chainId is decimal; Hedera testnet is `296`.
- Optional `accounts-chains`: value `abi.encode(uint256 chainId1, ...)`
- `accounts[<chainId>][0x<lowercase addr>]`: value `abi.encode(uint256 expiresAt, bytes signature)`. `expiresAt` must be non-zero and at most 2 years ahead.
- The signature is **EIP-712** over:
  - domain `{name:"ENS Name Owned Accounts", version:"1", chainId:<chain where the name's records live; Sepolia 11155111>}` with no verifyingContract;
  - type `Consent(bytes32 node,uint256 accountChainId,address account,uint256 expiresAt)`.
- Sepolia domain separator: `0x0e8de794261382cbb6e04b05bebc36d7e32e3461ee7f992d81fb7236a1419cd6`
- Verification: ERC-1271 if the account has code, otherwise ecrecover.
- Owned accounts are **not** payment addresses; addr records remain the payment addresses.
- Good use for Continuum: list the agent's Hedera EVM account and the treasury vault contract, each with signed consent.

**ENSIP-31 Payment Preferences** (draft, created 2026-09-10; https://docs.ens.domains/ensip/31). This is an **ENSIP-24 data record**.

- Key: `payment-preference`
- Value: a concatenation of ERC-7930 v1 Interoperable Addresses with no delimiters.
  - A token entry identifies the token contract and its chain.
  - A native-asset entry is the chain identifier with a zero-length address.
- Earlier entries mean higher chain preference for the same asset. Entries are not exclusive. If any entry is malformed, clients ignore the whole record.
- Encodings I computed; the encoder reproduces all 3 spec examples exactly:

  | Asset | Encoding |
  |---|---|
  | HBAR (native) on Hedera testnet, eip155:296 | `0x0001000002012800` |
  | USDC on Hedera testnet (token 0.0.429274 = `0x…068cda`, checked on the mirror node: symbol USDC, 6 dp) | `0x00010000020128140000000000000000000000000000000000068cda` |
  | HBAR on Hedera mainnet (295) | `0x0001000002012700` |
  | USDC on Hedera mainnet (0.0.456858) | `0x0001000002012714000000000000000000000000000000000006f89a` |
  | ETH on Sepolia | `0x0001000003aa36a700` |

  Example record "USDC on Hedera testnet, then HBAR on Hedera testnet":
  `0x00010000020128140000000000000000000000000000000000068cda0001000002012800`
- Caveat: x402 on Hedera names the network `hedera:testnet` (CAIP-2). ERC-7930 here uses the EVM chain ID 296. That should be fine but it is my interpretation.

**Suggested record set for continuum.eth and each guard subname (about 8 text records plus 2 data records):**

- **Text records:**
  - `agent-context`
  - `agent-endpoint[mcp]`
  - `agent-endpoint[a2a]` or `agent-endpoint[web]`
  - optionally `agent-endpoint[x402]`
  - `agent-registration[...][id]` if you register in ERC-8004
  - `url`, `description`, `avatar`
- **ETH address:** coinType 60 = the agent EOA.
- **Data records:**
  - `accounts[296]` plus a proof per account
  - `payment-preference`
- **EAC:** use `grantSetterRoles` to let the agent key write only its own status keys, and show one reverted unauthorized write. This matches the prize's EAC ask.

---

## PART C: Sepolia ETH faucets (verified where marked)

Needs are tiny: the full ENS flow costs about 0.000005 ETH at today's gas, and a 0.01 ETH buffer covers spikes. Any single drip is enough.

1. **Coinbase CDP Faucet API** [official doc]. **Best for an automated agent.**
   - Ethereum Sepolia ETH: **0.0001 ETH per claim, 1,000 claims per 24 h**, so up to 0.1 ETH/day.
   - Also gives 1 USDC per claim (10/day).
   - Needs a free CDP API key (`CDP_API_KEY_ID`, `CDP_API_KEY_SECRET`); no mainnet balance.
   - Call: `new CdpClient().evm.requestFaucet({ address, network: "ethereum-sepolia", token: "eth" })` (npm `@coinbase/cdp-sdk`).
   - The quickstart's code samples use `base-sepolia`. The welcome page lists Ethereum Sepolia, but **I did not verify the identifier `"ethereum-sepolia"`** against the API reference.
   - One claim of 0.0001 ETH covers roughly 200M gas at the current price.
   - Docs: https://docs.cdp.coinbase.com/faucets/introduction/welcome
2. **pk910 Sepolia PoW Faucet**, https://sepolia-faucet.pk910.de [checked via its config API: live].
   - Min claim 0.05 SepETH, max 2.5.
   - 24 h session; browser mining.
   - A **captcha is required to start**, so a human must start it. No mainnet balance or login needed.
3. **Google Cloud Web3 faucet**, https://cloud.google.com/application/web3/faucet/ethereum/sepolia.
   - Google sign-in, no mainnet balance (secondary).
   - Drip size not verified; the page body did not render for me.
4. **Alchemy**, https://www.alchemy.com/faucets/ethereum-sepolia [official doc].
   - 0.1 ETH per 24 h; no account needed.
   - **Requires at least 0.001 ETH on mainnet plus mainnet tx history** on the receiving wallet.
5. **QuickNode**, https://faucet.quicknode.com/ethereum/sepolia. Requires a small mainnet balance (secondary).
6. **ETHGlobal faucet** (Hacker Pack, ethglobal.com/faucet). Needs an ETHGlobal login and is Cloudflare-protected. A team noted it lists 13 chains and no Hedera. Sepolia drip amount **not verified**.

Hedera test HBAR (not asked): portal.hedera.com accounts start with 1,000 test HBAR (secondary). The ETHGlobal faucet does not cover Hedera.

---

## Not verified / open items

- I did not read the official ETHGlobal prize and rules pages directly (Cloudflare CAPTCHA). Everything in Part A comes from participant copies dated Dec 1–5. **The Uniswap final text and the ParticleCS text are paraphrases.**
- Whether one project can win both Hedera tracks is not stated anywhere I found.
- The 3-partner limit and "multiple tracks from one partner count as one" come from secondary sources, though they agree.
- The CDP faucet network ID `ethereum-sepolia` is not confirmed.
- ERC-8004 registry addresses on Sepolia and Hedera, for ENSIP-25, were not checked.
- `deploy-resolver` gas (7.6M) is from one team's tx. Sepolia's current gas schedule makes contract or state creation expensive, but at today's gas price it does not matter.
