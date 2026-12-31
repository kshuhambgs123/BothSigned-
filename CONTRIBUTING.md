# Contributing

Thank you for helping. The project is at an early stage, so please open an issue before starting a large change.

## Setup

Follow [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Before you open a pull request

```sh
pnpm check   # build, types, lint, formatting, module boundaries, licenses, secrets
pnpm test    # needs Docker
```

- Add tests for new behavior. Bug fixes need a test that fails without the fix.
- Update the documentation in the same pull request. Do not describe planned features as existing.
- Record significant design choices in [docs/DECISIONS](docs/DECISIONS/README.md).
- Never edit a migration that has been merged. Add a new one.
- A new table with an `organization_id` needs row-level security. A test enforces this.
- Changes to signed data change the format. Explain the compatibility impact and update the test vectors.
- New production dependencies need a permissive license and a reason.

## Sign your commits off

Contributions are made under Apache-2.0 and the [Developer Certificate of Origin](https://developercertificate.org/). Add a sign-off with `git commit -s`. There is no contributor license agreement.

## Conduct

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).
