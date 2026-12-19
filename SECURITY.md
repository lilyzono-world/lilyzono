# Security policy

## Supported versions

Only the latest release of Lilyzono Core and Lilyzono Desktop receives fixes. Please reproduce the problem on the newest [release](https://github.com/lilyzono-world/lilyzono/releases) or on `main` before reporting.

## Reporting a vulnerability

Please **do not open a public issue**. Report privately through [GitHub security advisories](https://github.com/lilyzono-world/lilyzono/security/advisories/new) with:

- the affected component (engine, demo, app and its system) and version or commit,
- steps or a minimal file that reproduces the issue,
- the impact you expect (for example code execution, data exposure, a crash on a crafted image).

When a fix is released, the advisory is published and credits the reporter unless they ask not to be named.

## Scope

The Windows app opens the Studio it carries in WebView2, under the address `lilyzono.pages.dev`; versions up to v0.8.0 load it from that website. On Linux and macOS the app serves it on `http://localhost:47653` to its own window. Issues in the hosted site itself can be reported the same way and will be forwarded. Third-party models, fonts and dependencies are covered by their own projects; see [NOTICE.md](NOTICE.md).
