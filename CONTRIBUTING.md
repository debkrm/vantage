# Contributing to Vantage

Thanks for stopping by. Vantage is a zero-code API testing tool that records real HTTP traffic and generates deterministic replay suites. Contributions of all sizes are welcome, and first-time contributors are especially welcome.

## Good first issues

Start with the issues labelled [`good first issue`](https://github.com/debkrm/vantage/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22). Each one says where to look in the code.

Before you start, comment on the issue so it can be assigned to you and nobody duplicates your work. If you get stuck, ask on the issue. No question is too basic.

## Local setup

You need Node.js and npm.

```bash
git clone https://github.com/debkrm/vantage.git
cd vantage
npm install
npm run build
```

To try it against the bundled sample app:

```bash
npm run dev:sample
```

## Making a change

1. Fork the repo and create a branch from `main`, for example `fix/reports-dir-enoent`.
2. Keep the change small and focused on one issue.
3. Run `npm test` and `npm run build` and make sure both pass before opening a pull request. A passing `npm test` run exits `0` with all Jest suites under `__tests__/` marked `PASS`.
4. If your change touches generated tests, check the output against the sample app as well.

## Opening a pull request

- Link the issue in the description, for example `Closes #1`.
- Say what changed and how you verified it. A short before/after note or terminal output helps a lot.
- Screenshots are welcome for CLI output changes, but not required.

## Reporting a bug

Open an issue with:

- what you ran (the exact command),
- what you expected,
- what actually happened, including the full error output,
- your Node.js version and operating system.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
