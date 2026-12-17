# Coding standards

Review enforces these rules. `AGENTS.md` holds what every agent needs while it works.

## Swift

- Annotate AppKit-touching classes `@MainActor`. The Swift 6.4 toolchain (Xcode beta) makes isolation violations hard errors even in Swift 5 mode.
- Launch a URL by browser bundle ID, as `OpenRouter` does. Lil Chromium is the default browser, so a bare `NSWorkspace.shared.open(url)` loops back into it.

## JavaScript

- Write JavaScript for maintained Node only; `engines.node` in `package.json` is the floor. When code needs an API above the floor, raise the floor if every release below that API is end of life; else ask mygirleatsmayo.

## All code

- Mark API/OS behavior you have confirmed on a real system with a `verified:` comment; keep existing ones accurate when changing the code they describe.

## Public text

- The repo, commit messages, PRs, issues, and comments name the owner only as mygirleatsmayo, with they/them pronouns, and carry no other personal data: real names, emails, personal domains, browsing data. CI checks the owner's name against a private pattern; review catches the rest.
