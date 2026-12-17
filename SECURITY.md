# Security policy

## Supported versions

Only the latest release of Lilyzono Core and Lilyzono Desktop receives fixes. Please reproduce the problem on the newest [release](https://github.com/lilyzono-world/lilyzono/releases) or on `main` before reporting.

## Reporting a vulnerability

Please **do not open a public issue**. Report privately through [GitHub security advisories](https://github.com/lilyzono-world/lilyzono/security/advisories/new) with:

- the affected component (engine, demo, Windows app) and version or commit,
- steps or a minimal file that reproduces the issue,
- the impact you expect (for example code execution, data exposure, a crash on a crafted image).

You will get an acknowledgement within 7 days. Once a fix is released the advisory is published with credit to the reporter, unless you prefer to stay anonymous.

## Scope

The Windows app opens the hosted Studio at `lilyzono.pages.dev` in WebView2. Issues in the hosted site itself can be reported the same way and will be forwarded. Third-party models, fonts and dependencies are covered by their own projects; see [NOTICE.md](NOTICE.md).
