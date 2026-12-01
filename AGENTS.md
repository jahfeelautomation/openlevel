# Open Level: where to start

Open Level is one API with a web app and a mobile app. This file only points to other files.

| If you need to | Open |
|---|---|
| Follow the repo rules or find a part of the code | [CLAUDE.md](CLAUDE.md) |
| Run the local demo with sample data | [docs/openlevel-local-run.md](docs/openlevel-local-run.md) |
| Change how AI replies are drafted, approved or sent | [workflows/reply-approval/CONTEXT.md](workflows/reply-approval/CONTEXT.md) |
| Change how campaigns are sent (no AI) | [workflows/campaign-send/CONTEXT.md](workflows/campaign-send/CONTEXT.md) |
| Change what starts an automation, or how duplicate runs are prevented (no AI) | [workflows/automation-start/CONTEXT.md](workflows/automation-start/CONTEXT.md) |
| Change the dry run that shows what an automation would do (no AI) | [workflows/automation-dry-run/CONTEXT.md](workflows/automation-dry-run/CONTEXT.md) |
| Add a workflow, with or without AI | Copy [workflows/_templates/CONTEXT.md](workflows/_templates/CONTEXT.md) into a new folder under `workflows/` |

Read the contract for the workflow you are changing. You do not need the others.
If a change breaks a contract, update the contract and its tests in the same change.
