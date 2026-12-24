# Changelog

## [0.2.0]

- A project can have a guide for delegates, written in its settings. `list_projects` gives it as `description`, null where there is none.

## [0.1.1]

- The npm package has the keyword `pi-roam-plugin`, so npm's search finds it among the Pi Roam plugins. The plugin itself hasn't changed.

## [0.1.0]

The first public release.

- An MCP endpoint at `/x/delegates` with 14 tools for projects and sessions. It speaks MCP 2026-07-28, and the versions before it that open with `initialize`.
- Each delegate is a person of its own in Roam, with the role you give it.
- Agents sign in with OAuth. Settings gives a code that the owner enters on the sign-in page the agent opens.
- Delegates under This Pi in Settings: connect one, see its role and last use, disconnect it.
