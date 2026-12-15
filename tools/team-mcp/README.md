# KOKOAU Team MCP server

Lets Claude (Claude Code / Claude desktop) read and edit the Team area: roadmap, mind map and chat.
It runs on your own computer and decrypts locally, exactly like the website does, so the server
(Supabase) still only ever sees ciphertext.

## Setup

1. On the website, create a separate account for Claude (for example with `your+kokoaubot@…`), confirm it,
   and invite it to the team with an invite link. You can remove it any time in **Members**; that
   rotates the team key and its access ends.
2. Put that account's login in `%USERPROFILE%\.kokoau-team-mcp.env` (never in the repo or a chat):

   ```
   KOKOAU_EMAIL=...
   KOKOAU_PASSWORD=...
   ```

3. Build and register (already done on this PC):

   ```
   npm run mcp:build
   claude mcp add --scope user kokoau-team -- node <path>/tools/team-mcp/dist/server.mjs
   ```

## Tools

`list_teams`, `list_members`, `roadmap_list`, `roadmap_add`, `roadmap_update` (move between
planned / doing / done, assign, due date), `roadmap_delete`, `mindmap_list`, `mindmap_add`,
`chat_read`, `chat_send`.

Tested in `test/team/mcp-tools.security.test.ts` (runs with `bash supabase/test/run-security-test.sh`).
