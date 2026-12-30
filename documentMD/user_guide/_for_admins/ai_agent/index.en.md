---
title: Using WHEEL from an AI agent
lang: en
permalink: /for_admins/ai_agent/
---

## Introduction
This chapter describes how to set up WHEEL so that an AI agent can use it.

The AI agent connects to WHEEL by MCP (Model Context Protocol). It can create, change and run workflows and check their results.
Its changes are also shown on the WHEEL screen.

This function is off by default. WHEEL works as before unless you make the following settings.

{% capture notice-before-use %}
__Before you use it__
- Your requests, and the workflows and results that the AI agent reads, are sent to your AI service.
- Tasks made by the AI agent run with the permissions of the user who started WHEEL.
- Never give a password, a passphrase or a private key to the AI agent.
{% endcapture %}
<div class="notice--info">{{ notice-before-use | markdownify }}</div>

## How to turn it on
Add the following steps to [How to start WHEEL](../how_to_boot/).

1. Make a token for the connection and put it in `CONFIG_DIR`. Handle the token like a password.

    ```
    > (umask 077; openssl rand -hex 32 > CONFIG_DIR/mcp-token)
    ```

1. Add the following options to `docker run`.

    ```
    -p 127.0.0.1:8089:8089
    -e WHEEL_MCP_TOKEN_FILE=/usr/src/server/app/config/mcp-token
    -e WHEEL_AI_REMOTE_ACCESS=1
    -e WHEEL_ENABLE_AUTH=1
    -e WHEEL_AGENT_RELAY=1
    ```

    - `-p 127.0.0.1:8089:8089` replaces `-p 8089:8089` of the original step. WHEEL can then be reached only from the machine that runs it.
    - `WHEEL_AI_REMOTE_ACCESS=1` is needed with Docker, because inside the container even a browser on the same machine looks like another machine.
    - `WHEEL_ENABLE_AUTH=1` turns on the [authentication](../how_to_boot/). A logged-in person allows new remote hosts and connections.
    - `WHEEL_AGENT_RELAY=1` turns on the signer page described below.

1. Register WHEEL in your AI agent. The address is `http(s)://localhost:8089/mcp`.
   The token is sent in the `Authorization: Bearer` header. See the manual of your AI agent for how to register it.

## Connecting to remote hosts
While MCP is on, WHEEL uses no password, passphrase or private key file. It asks one of the following for the ssh signature.

- __Signer page__ (`WHEEL_AGENT_RELAY=1`): the private key is kept in your browser in a form that cannot be taken out.
    1. Click __SSH signer__ at the upper right of the screen to open the signer page.
    1. Click __新しい鍵を作る__ (make a new key) and register the public key shown there on the remote host.
    1. Keep the signer page open until the run has started and its first task is running. After that the run goes on to its end even if you close the browser.
- __ssh-agent__ (without `WHEEL_AGENT_RELAY`): add your key beforehand to an ssh-agent that the WHEEL server can use.

Connect once with the `ssh` command beforehand, so that the host key of the remote host is in `${HOME}/.ssh/known_hosts`. WHEEL does not connect to a remote host that is not registered there.

A person has to allow the following on `http(s)://localhost:8089/host-review`.

- Adding, changing or deleting a remote host at the request of the AI agent (a request expires after 10 minutes)
- Connecting to a remote host (needed again after WHEEL is restarted)

## Talking to the AI agent on the workflow screen
While MCP is on, the workflow screen shows the button __AI と話す__ (talk to the AI) at the top. It opens a chat window on the right.

![img](./img/ai_chat.png "ai_chat")

- __Send a request__: write it and click __送る__ (send). A request has up to 1000 characters.
- __Choose a part of the graph__: click __図を囲んで選ぶ__ (choose with a box) and drag over the graph. While you draw, every component that the box touches gets an orange frame; these components are chosen and go with your request. Click a component with the Ctrl key (Command on a Mac) to add it or take it away. The frame disappears when the AI agent has received the request. Only the place of a component is sent; the AI agent reads its scripts and settings when it needs them. Press `Esc` to cancel.
- __Attach files__: click the paper clip and choose files (up to 10 at a time). They are stored in the folder `chat_files` of the project, and their names go with your request. The AI agent can read text files directly. Files cannot be attached while the project is running.
- __Use a suggestion__: when you change a connection while the AI agent is waiting for requests, it may offer up to three next steps. Click one to request it, or ignore them.
- __Have similar places corrected__: after you change a connection of the graph with the mouse, and while there is no suggestion, the window shows the button __似た所も同じように直して__ (correct similar places the same way). It sends the AI agent the connections before and after your change. Write any extra words before you click it.
- __Answer a question__: when the AI agent asks, the window shows its options. Click one of them, or answer in your own words. If the options differ in how components are connected, each one has a small graph (green: a new connection, dashed red: a removed one).
- __Make the window small or move it__: click __－__ at the top to leave only its title. Drag the title to move the window; the button at the right of the title brings it back to the edge.

The AI agent receives a request the next time it uses WHEEL. WHEEL cannot start an AI agent that is not running.
To have it receive requests at once, tell it beforehand: "Wait for requests from the WHEEL screen." To get suggestions, add: "When I change the graph, suggest the next steps."

Everyone who has the project open sees the talk. The window shows the latest 100 entries, and they are gone when WHEEL is stopped.

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `WHEEL_MCP_TOKEN_FILE` | none | File with the token. Setting it turns MCP on |
| `WHEEL_AI_REMOTE_ACCESS` | none | `1`: MCP, the signer page and the page for permissions can be used from other machines |
| `WHEEL_REVIEW_TOKEN_FILE` | none | Without authentication: file with the token to enter on the page for permissions (32 characters or more, not the MCP token) |
| `WHEEL_MCP_REQUIRE_REVISION` | `0` | `1`: the AI agent has to name the revision it has read when it changes something |
| `WHEEL_MCP_SESSION_IDLE_SECONDS` | `28800` | Seconds until an unused connection is closed. `0`: never |
| `WHEEL_MCP_STORAGE_FOLDERS` | none | Folders that the AI agent may set in a storage component, separated by `:` |
| `WHEEL_MCP_USER_TOKENS` | none | `1`: a logged-in user can make tokens of their own with __MCP tokens__ on the home screen |
| `WHEEL_EDIT_HOLD_SECONDS` | `30` | Seconds after the last input during which a component that a person is editing is protected from the AI agent. `0`: no protection |
| `WHEEL_AGENT_RELAY` | none | `1`: turns on the signer page |
| `WHEEL_AGENT_RELAY_ORIGINS` | none | URL of WHEEL if you open it other than on port 8089 of `localhost` (e.g. `https://localhost:9000`), separated by `,` |
| `WHEEL_AGENT_RELAY_PER_USER` | none | `1`: each user uses only their own signer page. Needs authentication |
| `WHEEL_RUN_KEY` | none | Names of the remote hosts on which a run goes on after the signer page is closed, separated by `,`. Without it: every remote host used with the signer page. `none`: on no host |
| `WHEEL_RUN_KEY_HOURS` | `168` | Hours for which a key made by `WHEEL_RUN_KEY` is valid |

{% capture notice-run-key %}
With the signer page, WHEEL makes a throwaway key for each run, registers it in `~/.ssh/authorized_keys` on the remote host and removes it when the run has ended.
This key signs without asking. While the run lasts, a task on the WHEEL server could use it to log in to that remote host, too. `WHEEL_RUN_KEY=none` switches the key off. Then keep the signer page open until the run has finished.
If the key cannot be registered, the screen shows a notice. Then keep the signer page open until the run has finished.
A direct copy of files between two remote hosts needs the signer page, too.
If a remote host does not allow a program to register a key, set `WHEEL_RUN_KEY` to the names of the hosts that allow it, or to `none`.
{% endcapture %}
<div class="notice--info">{{ notice-run-key | markdownify }}</div>


--------
[Return to home page]({{site.baseurl}}/)
