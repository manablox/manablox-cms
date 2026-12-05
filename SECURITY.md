# Security policy

## Reporting a vulnerability

Please do not open a public issue, pull request or discussion for a security problem.
Report it privately through GitHub's private vulnerability reporting:
[github.com/manablox/manablox-cms/security/advisories/new](https://github.com/manablox/manablox-cms/security/advisories/new)
(the repository's **Security** tab, then **Report a vulnerability**).

A useful report names the affected package(s) and version, what an attacker can do, and
the steps or a proof of concept that shows it. We confirm receipt, keep you posted while
we work on a fix, and credit you in the advisory unless you would rather not be named.
Please give us a reasonable time to release the fix before you disclose the problem.

This covers everything in this repository: the `@manablox/*` packages published from it,
the four first-party plugins (workflows, webhooks, AI and the website designer) among them,
the admin, and the images `ghcr.io/manablox/cms-api`, `ghcr.io/manablox/cms-admin` and
`ghcr.io/manablox/site`.

## Supported versions

Only the newest release line gets security fixes: today that is 0.52.x. Every `@manablox/*`
package shares the version, so the whole line is supported or none of it.

| Version | Supported |
| --- | --- |
| newest release (0.52.x) | Yes |
| older | No |

A fix comes as the next release. Before 1.0 that can be a new minor version when the fix has
to change behaviour; the changelog then says what to do. Upgrade every package to the newest
release to get it.
