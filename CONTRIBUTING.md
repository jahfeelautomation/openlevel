# Contributing

Thanks for looking at OpenLevel. Issues, questions and pull requests are welcome.

## Before you open a pull request

- Run the checks from the README: `npm run typecheck`, `npm test` and `npm run build`.
- Keep a change focused on one thing, and say in the description what a person will notice.
- Never commit secrets, real customer data or real phone numbers. Use made-up data such as 555 numbers and example.com addresses.
- Anything that sends messages or reaches an outside account should ship off by default.

## Reporting a security problem

Follow [SECURITY.md](SECURITY.md). Please do not open a public issue for it.

## Releases and the changelog

Each deploy of the live app is also a release of this repository:

1. Add an entry to [CHANGELOG.md](CHANGELOG.md) under a new version heading, in plain English, with the pull request numbers.
2. Tag the deployed commit `vX.Y.Z` (while pre-1.0, bump the minor version for a batch of features and the patch version for fixes only).
3. Publish a GitHub release for that tag with the same notes: `gh release create vX.Y.Z --notes-file <notes>`.
4. Update "Recent updates" in the README.

Never move or delete an existing tag.
