# AgileFi Business

![AgileFi Business — Delegate spending. Retain control.](assets/agilefi-banner.svg)

**Programmable Financial Accounts and Payments for Businesses on Cardano**

AgileFi lets businesses delegate supplier payments without handing over unrestricted access to their treasury. Owners define financial policies; Finance managers operate within an approved supplier list and a cumulative spending budget. Cardano smart contracts enforce the financial rules.

Built for the Always True DevX Hackathon with Aiken, Mesh SDK, IOG Contracts Library and cardano-init.

![Actual AgileFi Preprod dashboard: 45 tADA treasury, 25 tADA spent, 5 tADA remaining](assets/screenshots/AGILEFI002-15-overview-final.png)

*Actual frontend demonstration on Cardano Preprod, 12 December 2026 (v0.1.0e). Test assets have no monetary value.*

**15/15 automated Preprod lifecycle cases passed · 10 confirmed lifecycle transactions · 6 additional confirmed browser-demo transactions**

[Quick start](#quick-start) · [Live demonstration](#live-demonstration) · [Deployment details](#preprod-deployments) · [Evidence](#verification-and-evidence)

## The problem

A business needs to pay suppliers without giving every employee unrestricted access to its funds. A conventional wallet alone does not express a company's financial policy. Application-only controls can also leave enforcement dependent on a centralized service.

AgileFi separates treasury ownership from delegated payment authority and validates the financial policy on-chain. The business retains control while Finance can execute routine payments independently within the policy.

## The solution

![Business workflow](assets/business-workflow.svg)

| Capability | Implemented MVP |
| --- | --- |
| Business treasury | Account holds ADA and native assets; demonstrated payments use tADA. |
| Delegated spending | Finance can pay approved suppliers within a cumulative budget. |
| Supplier controls | Both Owner and Finance payments must use approved full payment addresses. |
| Policy lifecycle | Owner proposes and applies policy changes, including Finance revocation. |
| Owner recovery | Owner can close and recover Account funds even after Settings closure. |
| Verifiable operations | Local operational history, transaction previews and live ledger verification. |

Owner payments do not consume the Finance budget. Deposits do not reset it. Policy changes take effect on confirmed Apply, not merely on proposal. The Owner retains recovery authority; this is not protection against a compromised Owner key.

## Live demonstration

AGILEFI002 is the active Preprod demonstration. Independent wallets represent the Owner, Finance manager and Supplier. The following workflow was executed through the actual browser application.

| Operation | Actor | Treasury (tADA) | Finance spent (tADA) | Result |
| --- | --- | ---: | ---: | --- |
| Create Settings, budget 30 | Owner | — | 0 | Confirmed |
| Open Account, deposit 100 | Owner | 100 | 0 | Confirmed |
| Pay supplier 10 | Finance | 90 | 10 | Confirmed |
| Attempt payment 50 | Finance | 90 | 10 | Blocked before submission |
| Pay supplier 15 | Finance | 75 | 25 | Confirmed |
| Attempt payment 6 | Finance | 75 | 25 | Blocked before submission |
| Pay supplier 50 | Owner | 25 | 25 | Confirmed |
| Deposit 20 | Owner | 45 | 25 | Confirmed |

The Supplier received 75 tADA. The demonstration report records total fees of 2.735239 tADA and zero unexplained lovelace. The two blocked attempts are preliminary validation results, not on-chain failed transactions or archived rejection records. The account remains active with 5 tADA of Finance authorization available.

### Financial controls in action

| Policy management | Cumulative budget protection |
| --- | --- |
| ![Financial policies](assets/screenshots/AGILEFI002-16-financial-policies.png) | ![Payment blocked when only 5 tADA remains](assets/screenshots/AGILEFI002-11-cumulative-budget-rejected.png) |
| **Transaction review** | **Live transaction verification** |
| ![Finance payment preview](assets/screenshots/AGILEFI002-09-finance-payment-15-preview.png) | ![Verified transaction](assets/screenshots/AGILEFI002-19-transaction-verified.png) |

[Supplier receipts](assets/screenshots/AGILEFI002-20-supplier-receipts.png) · [Complete demonstration gallery](assets/screenshots/README.md)

## Business model and differentiation

The target customers are small and medium-sized businesses, digital-asset teams and organizations that need controlled treasury operations without surrendering custody.

AgileFi focuses on human financial teams and discretionary supplier payments, rather than solely recurring billing, payroll streams or autonomous-agent spending. Its proposed B2B SaaS model monetizes workflow convenience, reporting, integrations and operational support through subscriptions. Potential tiers range from a single business account to multi-account and enterprise integrations. Pricing, demand and revenue are not yet validated.

A future hosted service could provide multi-tenant dashboards, backups, exports, ERP integration and monitoring. These are roadmap capabilities, not implemented features. Customers retain wallet keys and on-chain recovery authority; a subscription should not be required to recover funds using compatible tools and retained deployment parameters.

## Architecture

![AgileFi technical architecture](assets/technical-architecture.svg)

- **Account:** custom Aiken validator with an identity NFT, treasury assets and cumulative Finance spending state.
- **Settings:** reuses IOG Contracts Library mint/spend handlers and MeshJS helpers; stores active and pending policy.
- **Off-chain:** MeshJS constructs and evaluates transactions, checks public deployment parameters and verifies ledger evidence through Koios.
- **Frontend:** React/Vite and a local Node API; CIP-30 wallets sign transactions. Private keys and mnemonics are not sent to the backend.
- **Evidence:** JSON records distinguish unsigned previews, submissions and confirmations; historical records are separate from the active instance.

[Account specification](spec/agilefi_account.md) · [Settings specification](spec/agilefi_settings.md) · [Frontend guide](frontend/README.md)

## Technical documentation

| Document | Scope |
| --- | --- |
| [AgileFi Business - Hackathon Pitch](docs/AgileFi_Business_Pitch.pdf) | Business proposition, product demonstration and roadmap |
| [Project design](docs/Cardano_Hackathon_Project_Design.odt) | Architecture, financial policies and roadmap |
| [Technical guide](docs/Cardano_Hackathon_Technical_Guide.odt) | Development and operational guidance |
| [Test cases](docs/Cardano_Hackathon_Test_Cases.odt) | Test scenarios and validation results |
| [Independent technical reviews](docs/AgileFi_Independent_Technical_Reviews.odt) | Technical review history and findings |
| [Hackathon requirements](docs/Cardano_Hackathon_Requirements.odt) | Requirements and implementation mapping |
| [Developer experience](docs/DEVELOPER_EXPERIENCE.md) | Development experience and tooling feedback |
| [Koios configuration](docs/KOIOS_CONFIGURATION.md) | Provider configuration guidance |

## Quick start

See [Compatibility](COMPATIBILITY.md) for the reference environment, locked dependencies and reproducible baseline.

Build and runtime prerequisites: Git, Node.js 22, npm, Aiken 1.1.24 and Just. Use a funded **Preprod** wallet, such as Lace or Eternl, for interactive transactions.

```bash
git clone https://github.com/tkmbe99/agilefi.git
cd agilefi
just build
```

Configure the local frontend from `frontend/.env.example` if needed:

```bash
cp frontend/.env.example frontend/.env.local
```

Set `CARDANO_NETWORK=preprod`, `CARDANO_PROVIDER=koios`, and leave `INDEXER_URL` empty. Set `KOIOS_API_TOKEN` in the private environment file if required by your Koios access, or export your own token in the shell. Never use a `VITE_` variable for credentials. Anonymous Koios access is supported where available.

```bash
AGILEFI_INSTANCE_ID=AGILEFI003 just frontend
```

Open <http://127.0.0.1:5173>. Use an unused instance ID for your own demonstration. The local API is started by the frontend recipe; no separate server process is needed. The historical AGILEFI001 records are available for inspection without signing. The active AGILEFI002 deployment is independently inspectable through the public explorer links and public deployment parameters below. A new instance is recommended for interactive testing.

To create your own account: connect Owner, configure Finance and Supplier addresses and budget, review and sign Settings creation, wait for confirmation, open Account, then connect Finance to pay an authorized supplier. Check confirmation and reconnect before the next operation. Never resubmit an uncertain transaction automatically.

The development server is loopback-only and is not a production hosted service. Do not expose it directly to the Internet.

## Verification and evidence

Additional testing prerequisites: Docker (running), Docker Compose and Yaci DevKit. Install the tested DevKit version if needed:

```bash
npm install -g @bloxbean/yaci-devkit@0.12.0
```

See the [local devnet guide](devnet/README.md) for details. Docker and Yaci DevKit are not required for the Preprod frontend.

```bash
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
just test-frontend
```

The separate `just test-frontend` command is optional when the aggregate test succeeds. The aggregate test command includes Aiken, off-chain tests, Yaci integration and frontend checks. The environment flag requires devnet execution instead of silently skipping it. Automated tests do not submit transactions to Preprod. The manual Preprod suite is separate and requires explicit submission flags.

| Evidence | Result |
| --- | --- |
| AGILEFI001 automated Preprod lifecycle | 15/15 cases passed; 10 confirmed transactions, 5 expected local script evaluation rejections, 1 read-only case |
| AGILEFI001 financial reconciliation | 0 unexplained lovelace; 45 tADA recovered |
| AGILEFI002 browser demonstration | 6 confirmed transactions, 2 preliminary budget rejections, active 45 tADA treasury |
| Browser/wallet compatibility | Chrome + Lace and Chrome + Eternl; Firefox + Lace read-only |
| Final automated regression | **133/133 passed** — 62 Aiken, 66 MeshJS including Yaci Devnet, and 5 frontend integration tests. Zero failed tests. |

AGILEFI001 is immutable historical evidence (execution commit `69a24ce`, evidence commit `111ce3a`, milestone `v0.1.0`). Its Settings and Account are closed. Its negative cases were evaluated locally against compiled scripts, not included as failed on-chain transactions.

[Original lifecycle evidence ZIP](agilefi-tests/preprod/AGILEFI001.zip) · [Operational records](agilefi-records/preprod/AGILEFI001/transactions/) · [Preprod test guide](off-chain/tests/preprod/README.md)

## Preprod deployments

### AGILEFI002 — active demonstration

| Component | Script address | Policy ID |
| --- | --- | --- |
| Settings | `addr_test1wrdlt807jlydre609qcxh00ery00h0crsglf8dst0vdj45g4g27nk` | `dbf59dfe97c8d1e74f28306bbdf9191efbbf03823e93b60b7b1b2ad1` |
| Account | `addr_test1wrcaax3mjgunlqxjj8vvs4hj0waw0qfcs9l8k5t8kjulz6qxaglpl` | `f1de9a3b92393f80d291d8c856f27bbae78138817e7b5167b4b9f168` |

[Public deployment parameters](agilefi-records/preprod/AGILEFI002/deployment.json) · [Confirmed operational records](agilefi-records/preprod/AGILEFI002/transactions/)

| Operation | Cardanoscan | Fee (tADA) |
| --- | --- | ---: |
| Create Settings | [View transaction](https://preprod.cardanoscan.io/transaction/a23cc96f8b06873d86dded98a8033994403cecc7403039914a23f19d44605981) | 0.362110 |
| Open Account | [View transaction](https://preprod.cardanoscan.io/transaction/bfe99a776d2b87f00bb3845e729b7a611484c436cbd6dd7cdaaad19f0e41bf63) | 0.463176 |
| Finance payment — 10 tADA | [View transaction](https://preprod.cardanoscan.io/transaction/717f6dca1b0e0f55f460839a6bd48ee4eef4ce6069269aa980761992ff9856c7) | 0.480135 |
| Finance payment — 15 tADA | [View transaction](https://preprod.cardanoscan.io/transaction/e783dd032d68a7c3e4526b0cacca5452b05f48b0a3efab7d07d0342efbd9ac95) | 0.479725 |
| Owner payment — 50 tADA | [View transaction](https://preprod.cardanoscan.io/transaction/8310386d889c239d3cae4a05de8021e0d5d71a7a2c807c678cdf9bb2f334b76f) | 0.479005 |
| Owner deposit — 20 tADA | [View transaction](https://preprod.cardanoscan.io/transaction/45fd375a2fcc084e698f4ca6f77fef0833768b2eeee7dd3ce34c205ac2dee9a2) | 0.471088 |

### AGILEFI001 — historical, closed

| Component | Script address | Policy ID |
| --- | --- | --- |
| Settings | `addr_test1wz8sw09u2c3tcl4aez8jzjlnk8lq5krv6lurzz08cxryk2cpp8u82` | `8f073cbc5622bc7ebdc88f214bf3b1fe0a586cd7f83109e7c1864b2b` |
| Account | `addr_test1wzwe58j0dy9t6kqpwjt63x99wzm3j3gtlj9tw5al7q22twqcf98xz` | `9d9a1e4f690abd58017497a898a570b719450bfc8ab753bff014a5b8` |

[Settings creation](https://preprod.cardanoscan.io/transaction/c193eedeb868162c2b233ef1e85238e03bf2a015ac230a8aa92d432ce982ac0e) · [Account creation](https://preprod.cardanoscan.io/transaction/cdd846b307e68ff2af8a3086f46817de1c1a7397d071b5c67079201535ed1715) · [Owner recovery](https://preprod.cardanoscan.io/transaction/11698304ec1e06f56d2611bf8b9ce3a793e62a0eadb69ed60e320628a17e4df7)

## Hackathon requirements mapping

| Requirement | Implementation / evidence |
| --- | --- |
| cardano-init first commit | `2c93666730d99cec2ac1bf3c924c46f508ec0ca2` — generated after kickoff |
| Contracts Library | [Settings validator](on-chain/validators/agilefi_settings.ak), [Aiken dependencies](on-chain/aiken.toml), [MeshJS integration](off-chain/src/agilefi.ts) |
| Custom protocol | [Account validator](on-chain/validators/agilefi_account.ak) |
| Build and automated tests | [Justfile](Justfile), `just build`, `just test`, Yaci devnet integration |
| Preprod deployment | Addresses, policy IDs and creation transactions above |
| Working frontend | `just frontend`, [frontend source](frontend/), [demo gallery](assets/screenshots/README.md) |
| External provider key | Koios, [frontend environment template](frontend/.env.example) |
| Business potential | Proposed B2B subscription model described above |
| Reused tooling disclosure | [PREEXISTING_TOOLING.md](PREEXISTING_TOOLING.md) |

## Security and limitations

The [security review](SECURITY.md) documents the trust model and coverage. The offline checker verified 332 manifest entries and reconciled five archived evaluation rejections. All five stopped before signing and submission. Node rejection remains unverified.

The ledger is authoritative. The application checks wallet identity, network, UTxOs, transaction validity and required witnesses. CIP-30 network ID alone does not distinguish Preview from Preprod; the API corroborates UTxOs with Koios. Uncertain submissions require read-only confirmation checks, not automatic retransmission.

Account/Settings Owner equality is enforced by the opening builder, not independently by the Account validator. Payments require a unique supplier output. The operational explorer is record-based, not a complete blockchain indexer; deployment parameters and records must be backed up. The exact min-ADA boundary was evaluated but not submitted, and additional adversarial testing is planned. This Preprod MVP is not a certified security audit or Mainnet production approval.

## Team and attribution

**AgileFi Business** — Always True DevX Hackathon.

**Beat Meier — Founder, Software Architect and Developer**

AI-assisted development using OpenAI ChatGPT supported architecture discussions, implementation, technical reviews, testing strategies and documentation. Project decisions, integration, execution and final validation remain the responsibility of the developer.

General-purpose bootstrap, dependency management and Koios tooling were prepared before the event and are disclosed in [PREEXISTING_TOOLING.md](PREEXISTING_TOOLING.md). AgileFi-specific implementation was developed during the hackathon. Third-party libraries retain their applicable licenses.

## License

AgileFi original contributions are proprietary, with permission for non-commercial evaluation as described in [LICENSE](LICENSE). Existing third-party licenses and hackathon organizer rights remain unaffected.

## Security validation milestone — 13 December 2026 (v0.2.2 candidate)

AGILEFI003: nine distinct security cases (SEC-01–SEC-09), 9/9 PASS in Local Evaluator and 9/9 PASS in Yaci Devnet (18 executions; zero FAIL or INCONCLUSIVE). Negative attempts stopped at compiled validator evaluation; positive controls were simulated locally and confirmed in Yaci. Captured financial state and collateral were reconciled. SEC-02–SEC-09 Preprod execution and direct node rejection remain unverified. No production audit or Mainnet readiness claim.

Previous regression: 133/133; offline evidence verifier: 6/6; security suite: nine distinct cases, 19 successful executions across three environments. These are separate suites, not a new combined regression run.

Reported independent evidence review: 233/233 Local Evaluator and 266/266 Yaci SHA-256 entries (499 total); 18 security source files matched the reviewed snapshot. The shared preprod/evidence-files.mjs hash matched between batches but its content was not independently checked against the source snapshot.

AGILEFI001 remains closed; AGILEFI002 remains active and must not be used for security tests. Its consolidated package contains original records and screenshots plus a retrospective report, not a new ledger observation. Evidence paths: agilefi-tests/preprod/AGILEFI001.zip; agilefi-tests/frontend/preprod/AGILEFI002.zip; agilefi-tests/security/local-evaluator/AGILEFI003.zip; agilefi-tests/security/devnet/AGILEFI003.zip.

Security suite commands (from repository root):

```bash
cd ~/agilefi/off-chain && node tests/security/run-all.mjs --local-evaluator
cd ~/agilefi/off-chain && node tests/security/run-all.mjs
```

The second command manages Yaci; stop an existing instance first. Evidence archives: [agilefi-tests/preprod/AGILEFI001.zip](agilefi-tests/preprod/AGILEFI001.zip), [agilefi-tests/frontend/preprod/AGILEFI002.zip](agilefi-tests/frontend/preprod/AGILEFI002.zip), [agilefi-tests/security/local-evaluator/AGILEFI003.zip](agilefi-tests/security/local-evaluator/AGILEFI003.zip), [agilefi-tests/security/devnet/AGILEFI003.zip](agilefi-tests/security/devnet/AGILEFI003.zip)


### SEC-01 — Preprod validation

AGILEFI004 — SEC-01 Preprod (13 December 2026): PASS. Settings reserve 2 tADA; initial treasury 100 tADA; Finance budget 30 tADA. The 31 tADA attempt failed compiled script evaluation without signing or submission; the 30 tADA positive control confirmed. Three valid transactions confirmed; final treasury 70 tADA, spent 30 tADA, remaining budget zero. Fees 1.304219 tADA; zero unexplained lovelace; collateral preserved. Account remains active. Evidence: agilefi-tests/security/preprod/AGILEFI004.zip. 40/40 SHA-256 entries verified; 21/21 source hashes matched as reported by the implementation review. Gitleaks reported six public ownerKeyHash false positives. Total: 19 security executions across three environments, 539 security checksum entries, 19 confirmed Preprod transactions across three instances. SEC-02–SEC-09 Preprod and direct node rejection remain unverified. Final shared-source Yaci regression is pending release approval.

[AGILEFI004 evidence archive](agilefi-tests/security/preprod/AGILEFI004.zip)
