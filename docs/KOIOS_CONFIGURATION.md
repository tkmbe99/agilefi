# Koios configuration

Keep the token in `a local secret file outside the checkout` (mode 0600), as `KOIOS_API_TOKEN=...`.
Never copy the real token into a repository, a tracked .env or a VITE_* variable.
The optional off-chain/scripts/with-koios.sh wrapper exports the token for a command.
Generated providers must explicitly consume KOIOS_API_TOKEN; verify the new scaffold's API first.
For browser applications use a server-side proxy, not client-side credentials.


## Koios adapter — ContractsLibrary template (cardano-init 0.6.1)

The optional adapter is pre-existing development tooling; use it for the competition only if permitted by the organizers. The first scaffold commit is unchanged.

- Root `.env`: `CARDANO_NETWORK=preprod` and `CARDANO_PROVIDER=koios` (public settings only).
- `INDEXER_URL` takes precedence: when Yaci is active, the provider is Yaci, not Koios. Stop Yaci before working on Preprod.
- To select Demeter instead, set `CARDANO_PROVIDER=demeter` and supply `DEMETER_API_KEY` outside the tracked root `.env`.
- Token: `a local secret file outside the checkout` (0600), or exported `KOIOS_API_TOKEN`. Never copy into Git or `VITE_*` variables.
- Signing wallet: `MNEMONIC` belongs in gitignored `off-chain/.env.local` or a secure environment. No wallet is created or imported by this script.
- Settings deployment records is network-specific. Do not reuse a Yaci deployment on Preprod or vice versa.
- The adapter maps Koios `/tip` to `blocks/latest` for Settings chain time and preserves ordered cost models.
- Validate `just build`, `just test-off-chain`, and later a read-only Preprod check before submitting transactions. Re-test integration after changing providers.
- The implemented frontend uses a local server-side API for Koios queries. Keep optional provider credentials server-side; see the root README and frontend/.env.example. Docker is not required for Preprod UI use.

## Current reference

Reference release: v0.2.0 (519a02e); documentation and offline evidence verification update: 211e554, 12 December 2026. The latter is a subsequent local commit, not a new release.
Use a fresh unused instance ID for new tests. Preserve AGILEFI002.
