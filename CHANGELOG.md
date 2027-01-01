# Changelog

All notable changes to OpenLevel are listed here, newest first.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Versions are cut by date from the merged pull requests, and each one is also a [GitHub release](https://github.com/jahfeelautomation/openlevel/releases).
OpenLevel is pre-1.0, so any release can change how things work.
Features that send messages or touch outside accounts ship off by default.

## [Unreleased]

### Changed
- The README demo video and every screenshot in docs/assets now show the current design (the rising steps logo, the green sidebar and the Today, Contacts, Deals, Conversations and Calendar menu). The demo is a new real Claude run on made-up demo data.

## [0.6.1] - 2027-01-01

### Fixed
- The assistant no longer texts anyone outside legal texting hours (8am to 9pm where they live) or when their state is unknown. A reply it could not send is kept as a draft for a person to approve (#55).
- Automations and alerts no longer queue up behind each other. A busy moment used to delay them by up to half a minute, and a large bulk tag could hold them for over 15 minutes (#56).
- Only an owner can let the assistant reply to customers by itself, or change which service sends texts and emails and the number and address they come from (#57).

## [0.6.0] - 2027-01-01

### Added
- Conversations: reply to Instagram threads from OpenLevel through a relay on your own computer (#52).
- Conversations: import Google Voice texts as read-only history (#53).
- Site stats: an All sites tab that shows every website on one page (#51).
- Onsurv email series: sending hours, a daily cap, an exit tag, HTML bodies, and seed and backfill scripts (#47).
- A `first_name_or_there` merge value for greetings: the capitalized first name, or "there" when the name is blank (#48).
- A new logo, the rising steps mark, in the favicon, app icons, sidebar, login and manifest (#49).

### Changed
- A test now uses a fake 555 phone number instead of a real one (#50).

## [0.5.0] - 2026-12-29

### Added
- One OpenLevel on the phone, with AI follow-up and calling (#46).
- Phone app with alerts, and the CRM features it needs (#40).
- Repeating visits, and a suggested note and next step after a call (#42).
- A free iPhone rehearsal before a paid build (#44).
- Site stats page with website visits and contacts by source (#39).
- Import an Instagram thread into a contact's conversation, save-only (#38).
- Social inbox: receive and show Instagram and Messenger messages, off by default (#35).
- The OpenLevel iPhone app, ready to build (#34).

### Changed
- The app wears the website's colours, and bold text no longer cuts off words (#45).
- One app fingerprint on every computer (#43).
- The phone app's tests run without its packages installed (#41).

### Fixed
- Contacts no longer cut the list off at 1,000 (#37).
- Test setup hooks get the same 30 second limit as tests (#36).

## [0.4.0] - 2026-12-20

### Added
- Sign in with Google for existing operators (#31).
- A hosted MCP connector with passwordless sign-in, so Claude and other agents can connect without a saved password (#32).
- A text to the owner about each new website lead (#33).

## [0.3.0] - 2026-12-07

### Added
- Scripted deploys: checks, explicit restart, live probes and automatic rollback (#21).
- Phone, built in parts and off by default for every location:
  - two-way text on the location's own Twilio number (#22)
  - call history on the contact record (#24)
  - inbound calls, voicemail, recording consent and missed-call text-back (#25)
  - call and text triggers for automations (#26)
  - numbers and porting flows, owner-only with typed confirmations (#28)
  - quiet hours, a HELP reply and 10DLC status (#29)
  - the dialer backend (#30)
- A lockfile pin-integrity check in CI (#23).

### Fixed
- A 503 comes back again for an unsaved message id on delivery callbacks (#27).

## [0.2.0] - 2026-12-05

### Added
- Automation texts and emails really send, behind a per-location switch that only an owner can change and that is off by default (#18).
- A dry run before any real automation run, including the newer steps (#17).
- Saved contact lists, used by campaigns and automations (#19).
- Card layouts on the five main screens (#20).
- Reply approval, send-once campaigns, event keys and appointment edits (#4).
- Deal fixes, invoice payment checks and five new automation triggers (#5).
- New automation steps, a contact owner and a contact workspace page (#6).
- Opt-outs so no texts go out after STOP, conversation assignment, lost reasons and task owners (#7).
- Repeating tasks, a new design, and Today and Needs review screens (#8).
- Today shows unanswered conversations and this week's bookings (#9).
- A security policy (#10).
- Public forms can allow listed sites to post from the browser (#15).

### Changed
- Automation runs have a retry limit on finishing and show the real wait length on the step card (#13).
- Today names the person on each booking, and the design's font is self-hosted (#14).
- Errors say why a request was refused, in words (#12).
- The invoice screen says when it cannot load and keeps unsaved edits (#11).

### Fixed
- A STOP is never lost: the opt-out is saved together with its message (#16).

## [0.1.0] - 2026-11-30

### Added
- The base of the project: contacts, notes, tasks, deals, conversations, calendar and automations, with a web app, a mobile app and an MCP server for AI agents.

### Changed
- Automations survive restarts, pauses and errors (#2).

[0.6.1]: https://github.com/jahfeelautomation/openlevel/releases/tag/v0.6.1
[0.6.0]: https://github.com/jahfeelautomation/openlevel/releases/tag/v0.6.0
[0.5.0]: https://github.com/jahfeelautomation/openlevel/releases/tag/v0.5.0
[0.4.0]: https://github.com/jahfeelautomation/openlevel/releases/tag/v0.4.0
[0.3.0]: https://github.com/jahfeelautomation/openlevel/releases/tag/v0.3.0
[0.2.0]: https://github.com/jahfeelautomation/openlevel/releases/tag/v0.2.0
[0.1.0]: https://github.com/jahfeelautomation/openlevel/releases/tag/v0.1.0
