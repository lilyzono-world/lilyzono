# Pending release notes

For a change users will notice, add **one new file** here instead of editing `CHANGELOG.md`. Use a unique topic or PR number, for example `export-page-names.fixed.md` or `123.changed.md`. Use lowercase letters, digits and hyphens. The categories, in release order, are `added`, `changed`, `fixed`, `removed` and `security`.

Write one short line of English Markdown without a heading or bullet, for example:

```text
PNG and PSD exports keep the original page names.
```

Run `npm run notes` to validate and preview the pending notes. Internal tooling, tests and documentation alone need no fragment.

## Preparing a release

1. Update the [version files](../CONTRIBUTING.md#windows-releases) and review `npm run notes` in a clean release branch containing all intended changes.
2. Run `npm run notes:release`. It uses the new `package.json` version, carries forward any old **Unreleased** notes and adds the fragments in category and filename order. It removes the consumed files only after replacing `CHANGELOG.md`. It does not commit, tag or publish.
3. Review the diff. Put the most useful bullets first for the Windows update notice. Commit the version files, `CHANGELOG.md` and fragment deletions together. If more changes land before tagging, include their notes in the release or tag the tested commit without them.

CI checks the fragment format. A tag build rejects pending notes or a mismatched release heading. Never edit a published tag.
