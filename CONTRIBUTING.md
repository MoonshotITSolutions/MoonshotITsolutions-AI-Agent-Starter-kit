# Contributing

Thanks for helping improve ai-agent-starter-kit.

1. Fork the repo and create a branch.
2. Run `npm install`, then make your change.
3. Run `npm run typecheck` and `npm test`. Both must pass.
4. Add or update tests for behaviour you change.
5. Open a pull request that explains what changed and why.

Please keep the project dependency-free at runtime and keep each file small and readable.

## Standards

- Commit messages follow Conventional Commits (`feat(agent): ...`). `npm install` enables git hooks that check this and run the secret scan, typecheck and tests before each commit.
- `npm run eval` must not score below `eval/baseline.json`. Update the baseline only with a reason in the PR.
- `npm run coverage` enforces 85% line coverage.
- Add attack strings you find to `test/redteam/corpus.json`.
- Never commit tokens, keys or real user data.
