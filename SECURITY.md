# Reporting a security issue

Contact the maintainer privately using the email on [Jiahao Zhang's profile](https://jiahaozhang-public.github.io/). Include the affected version or commit, the impact and the steps needed to reproduce the issue. Remove credentials and private research data from any examples. Coordinate disclosure with the maintainer before posting details in a public issue.

## Security model of the local service

ISD Studio's scientific service listens only on the loopback interface (127.0.0.1). Each launch creates a secret, and every request except a liveness probe must carry it. The desktop app, the Python library, the command line and the MCP server find the secret in a record that only your user account can open. This keeps the service away from other accounts on the computer, from web pages and from programs that cannot read your files, including an AI agent limited to Studio's MCP tools. It does not protect against programs that run under your own account and can read your files or process memory, against administrators, or against a Studio data folder that other accounts can modify. The [local interfaces guide](docs/development/local-interfaces.md#service-secret-and-threat-model) describes the model in full.
