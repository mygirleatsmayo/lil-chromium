---
name: lil-changes
description: Call when a change is user-visible (it needs a CHANGELOG.md entry), or when cutting a release.
---

# Lil changes

`CHANGELOG.md` is written for people who use Lil Chromium. A user-visible change adds its entry in the same PR, and a release publishes the entries.

## Entries

- Write under the top heading, `## Unreleased`. If the top heading is a released version, open `## Unreleased` above it.
- Group by product area (Focus, Palette, Hoverbar, App…), the most noticeable area first, and the most noticeable change first within it. **Known limits** closes the version.
- Each item opens with a bold sentence in user words: what the user now sees or can do. Name keys and controls as the UI shows them (**⌘K**, **Close Lil**).
- A change no user notices (tests, CI, lint, refactors, docs) gets no entry.
- When a change supersedes an entry, edit that entry in place.
- The italic tagline under the heading sums up the version in one line. Revise it when the headline change shifts.

## Release

1. Rename `## Unreleased` to `## vX.Y.Z - YYYY-MM-DD`. The version is `version` in `extension/manifest.json`. Land this on `main`.
2. Title: `vX.Y.Z - the one where…` or `vX.Y.Z - the one with…`, a Friends-episode-style name for the headline change. Offer mygirleatsmayo several; they pick.
3. Notes, in this order:
   - the tagline;
   - bold one-line highlights, most noticeable first, each backed by a changelog item;
   - the version's full changelog section inside `<details><summary>Full changelog</summary>`.

   Call the `humanizer` skill on the draft. The notes carry no commit list and no asset boilerplate.
4. Once mygirleatsmayo approves the title and notes: `gh release create vX.Y.Z --target <main SHA> --title "<title>" --notes-file <notes>`.
