# Delegates

A Pi Roam plugin that lets agents outside Roam run your projects and sessions over MCP. The plugin calls such an agent a delegate.

Each delegate is a person of its own in Roam, with its own sign-in and role. The role you give it at a place decides what it can see and do. The plugin adds no permissions of its own.

## Install

You need Pi Roam 1.10.0 or later. The plugin has been tested on 1.10.0 and 1.11.0.

On Pi Roam's Plugins page, choose Add plugin and enter this source:

```text
npm:@kthkuang/pi-roam-delegates
```

Or install it from a terminal:

```sh
pi-roam plugin install npm:@kthkuang/pi-roam-delegates
```

## Connect a delegate

1. An owner opens Settings → This Pi → Delegates and chooses Connect a delegate. The form starts with a name, your newest project (Global if you have none) and the Editor role. Change what you like and get a code. The page then shows it with the MCP address.
2. Add the address to the agent as an MCP server. It opens a sign-in page in your browser.
3. Check on that page which site the agent comes from, and enter the code. It works once, for 10 minutes.

The place and the role decide how far a delegate reaches:

- At Global as Editor, a delegate can create and manage every project and session.
- At a single project, it can't see other projects or create new ones.

If an agent loses its access, open its delegate in the same list and get a new code. When you disconnect a delegate, its access ends at once, and what it made stays. Removing it under All people has the same effect.

## Write a guide for delegates

Tell your delegates what a project is for, so that they pick the right one and ask for it the right way. In the project's settings, choose New here, then Guide for delegates, and write what the project does, what it needs from them and what they get back. For example:

> Adds subtitles to a video. Send the video's full path. You get the path of the new file.

`list_projects` gives it, as `description`, to every delegate that can see the project. Editors of the project can change it, and the project's own agents don't get it. It stays in Roam, not in the project's folder.

## Tools

- Read (Viewer and up): `list_projects`, `list_sessions`, `get_session`, `read_session`, `list_questions`
- Talk (Participant and up): `send_message`, `stop_session`, `answer_question`
- Manage (Editor and up): `create_project`, `create_session`, `rename`, `archive`, `restore`, `decide_admin_request`

`stop_session`, `archive` and `decide_admin_request` carry MCP's `destructiveHint`. Whether an agent asks you before it uses them is up to the agent.

A session can ask for the role Admin, for example to share its project. A delegate can approve that where it is Admin itself, which is what it made: for an hour, or up to 24. You get the same requests and questions in your Inbox, also in projects a delegate made, and whoever answers first decides.

Not included: permanent deletion, sharing and role changes, terminals, and plugin installation.

## Endpoint

`POST /x/delegates` is a stateless Streamable HTTP endpoint.

It speaks MCP 2026-07-28. For older clients that open with `initialize`, it also speaks 2025-11-25, 2025-06-18 and 2025-03-26.

## Sign-in

Agents sign in with OAuth 2.1, as the MCP specification describes it. The plugin is its own authorization server.

- An agent identifies itself with a Client ID Metadata Document. Dynamic client registration isn't supported.
- PKCE with S256 is required. There are no scopes: the delegate's role decides.
- An access token lasts an hour and works on the MCP endpoint only. A refresh token works once and expires after 90 days without use. If a used one comes back more than a minute later, the agent is signed out.
- Roam keeps only hashes of the tokens.

An agent in the cloud needs to reach two places over HTTPS. A proxy in between has to keep the public host name, and Roam has to allow that name under Public address.

- `/x/delegates` and everything under it
- `/.well-known/oauth-authorization-server/x/delegates`

## Tested with

- ChatGPT, and dots in ChatGPT, from the cloud through Tailscale Funnel
- Pi 1.11.0's own MCP client, on the same computer
- The official MCP TypeScript SDK 2.6.0, on the same computer

Other agents that sign in with OAuth and a Client ID Metadata Document should work, but they haven't been tried yet.

## Risk

A role limits which projects a delegate can enter, not what the sessions there can do. A delegate that can message a session can have a program with a shell run commands on this computer. Roam has no sandbox, in 1.10.0 or in 1.11.0.

## Develop

You need Node 26.15.1 or later. You don't need the Pi Roam app:

```sh
npm ci
node --run types
node --run lint
node --run test
```

The tests start a real Roam server and script the model's answers. They don't use the network or touch the Pi running on this computer.

## Issues

Open an issue to report a bug or suggest a feature. This repository doesn't take pull requests.

## License

[MIT](LICENSE). Some of the code is based on Pi, which is also under the MIT license: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
