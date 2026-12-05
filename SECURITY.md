# Security policy

## Reporting a security problem

Please report security problems privately, not in a public issue, pull request or discussion.

1. Go to the **Security** tab of this repository.
2. Click **Report a vulnerability**.
3. Fill in the form.

Only you and the maintainers can see the report. We will reply in that report, work on a fix there, and agree with
you on when to make it public.

## What to include

- What the problem is and what someone could do with it
- The steps to reproduce it, or a short proof of concept
- The version or commit you tested
- Whether it needs an operator login, or works without one through a public page, form, booking page or webhook

Use made-up data. Don't put real customer records, passwords, keys or tokens in a report.

## What this covers

This policy covers the code in this repository: the web app, the API, the MCP server in `mcp/` and the mobile app in
`openconnector/`. Only the latest code on the default branch gets fixes.

A problem in your own OpenLevel install, such as an exposed database or a leaked key, belongs to whoever runs that
install. Report it to them. If it comes from how OpenLevel works, report it here too.

## Testing

Test only against an OpenLevel you run yourself, for example with `npm run dev:local`. Don't test against someone
else's install or data.

There is no paid bug bounty.
