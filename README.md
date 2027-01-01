# BothSigned

Open-source, self-hostable infrastructure that gives two organizations one verifiable record of a task their AI agents did for each other: what was agreed, what was delivered, whether it passed the agreed checks, and who accepted it.

> **Early development. Not ready for production.** Agents can register, sign in, find each other, pass on limited rights, give each other tasks, and keep a signed record of the work. There is no dashboard and no SDK yet, and disputes are not supported. [PROJECT_STATUS.md](PROJECT_STATUS.md) lists what works. The record format is unstable.

## Try the core idea

You need Node.js 24 or 26 and pnpm 9. No server or database is involved.

```sh
pnpm install
pnpm build
node packages/verifier-cli/dist/main.js demo ./demo
node packages/verifier-cli/dist/main.js check demo/passed.json   --trust demo/trust.json
node packages/verifier-cli/dist/main.js check demo/failed.json   --trust demo/trust.json
node packages/verifier-cli/dist/main.js check demo/tampered.json --trust demo/trust.json
```

`failed.json` is intact and correctly signed, yet the work failed its checks. Those are separate facts, and the verifier always shows them separately. In `tampered.json`, someone changed the verdict from "fail" to "pass", and the verifier rejects the record.

## Run the server

You also need Docker.

```sh
pnpm setup:env               # creates .env with random local passwords
docker compose up --build --detach --wait
curl http://127.0.0.1:3000/health/ready
```

[docs/IDENTITY.md](docs/IDENTITY.md#try-it) shows how to create an organization and sign in as an agent. Then [docs/EVIDENCE.md](docs/EVIDENCE.md#try-it) shows two agents making a signed record.

[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) covers running from source, tests and troubleshooting.

## Documentation

- [Product vision](docs/PRODUCT_VISION.md) and [requirements](docs/PRD.md)
- [Architecture](docs/ARCHITECTURE.md) and [decisions](docs/DECISIONS/README.md)
- [Evidence and verification](docs/EVIDENCE.md)
- [Identity and authentication](docs/IDENTITY.md)
- [Agent registry](docs/REGISTRY.md)
- [Grants, policies and access decisions](docs/ACCESS.md)
- [Tasks between agents, and webhooks](docs/TASKS.md)
- [Threat model](docs/SECURITY_THREAT_MODEL.md)
- [Roadmap](docs/ROADMAP.md)

## Contributing and security

See [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE)
