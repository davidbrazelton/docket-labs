# Company setup page

A company can publish how Docket should be set up for its people on a page of its own, such as a wiki page. Docket sets a desk up from it after one approval, and keeps following its changes. Docket knows no company: it knows only the format below, and the company owns what is in it (#1319).

- **The page** holds the explanation for people, plus one **setup block**: a code block with JSON in the format below. Nothing in it is secret: everyone who can open the page can read it, and each person signs in themselves.
- **A session reads the page** through the desk's own connector (an Atlassian connector for a Confluence page), takes the block out and calls Docket's `company_setup` tool with `{ page, setup }`.
- **Docket checks the block** against this format and refuses anything outside it: unknown fields, missing ones, bad values and anything that looks like a secret. It then compares the setup with the desk as it is now.
- **One card lists every change** (the exact block it adds to `~/.aws/config`, the desk's connection and model IDs, the plugins, the rules, the MCP servers) with **Apply** and **Not now**. Nothing changes until the person presses Apply. A setup already in place changes nothing and shows no card.
- **The desk keeps the page's address.** About once a day, and on **Check now** in the desk's settings (☰ › Desks › the desk, *Setup page*), Docket starts a short session on the desk that reads the page again and calls the same tool. When the block changed, a card shows what changed ("New plugin: …", "Sonnet model ID: … → …") and what Docket would change, with Apply / Not now. A version turned down with Not now is not shown again by the daily check; Check now shows it. A check that finds nothing new goes to the archive by itself. **Stop following** takes the address off the desk: the checks stop, and what was applied stays.

## The setup block

```json
{
  "docketSetup": 1,
  "name": "Quillfeather Robotics",
  "version": "2026-12-01",
  "contact": "The developer tools team: #dev-tools in chat, or devtools@quillfeather.example",
  "claude": {
    "aws": {
      "profile": "quillfeather-claude",
      "region": "us-west-2",
      "ssoStartUrl": "https://quillfeather.awsapps.com/start",
      "ssoRegion": "us-west-2",
      "accountId": "123456789012",
      "roleName": "ClaudeDeveloper"
    },
    "models": {
      "opus": "us.anthropic.claude-opus-4-1-20250805-v1:0",
      "sonnet": "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
      "haiku": "us.anthropic.claude-haiku-4-5-20251001-v1:0"
    }
  },
  "plugins": {
    "marketplaces": [
      { "name": "quillfeather-tools", "source": "https://git.quillfeather.example/devtools/claude-plugins.git" }
    ],
    "install": ["code-review@quillfeather-tools", "release-notes@quillfeather-tools"]
  },
  "rules": {
    "claudeMd": "Quillfeather code goes through pull requests on git.quillfeather.example.\nNever paste customer data into a prompt.",
    "allow": ["Bash(npm test:*)", "Bash(git status)"],
    "autoModeAllow": ["Running the build and tests in my repos is fine"],
    "trustedFolders": ["~/src"]
  },
  "mcpServers": {
    "qf-docs": { "type": "http", "url": "https://docs.quillfeather.example/mcp" }
  }
}
```

### Fields

| Field | Required | What it is | What Docket does with it |
|---|---|---|---|
| `docketSetup` | yes | The format version: `1`. | A higher number is refused with "update Docket first". |
| `name` | yes | The company's name, as people know it. | Shown on the cards and in the desk's settings. |
| `version` | yes | A version or date, any text. Change it with each edit. | Shown on the cards; kept on the desk. |
| `contact` | no | Who to ask for access, in plain words. | Shown on the card, and with any step that fails. |
| `claude.aws` | no | Claude on Amazon Bedrock through an AWS profile: `profile` and `region`, and for Docket to write the profile, all four of `ssoStartUrl`, `ssoRegion`, `accountId` (12 digits), `roleName`. | Sets the desk's AWS profile and region (in place of a gateway). With the SSO fields, adds `[profile <profile>]` to `~/.aws/config` (or sets those five lines in a profile already there, leaving its other lines). Without them, each person sets the profile up themselves. |
| `claude.gateway` | no | Claude through an AI gateway: `url` (https). Not with `aws`. | Sets the desk's gateway address (in place of an AWS profile); the person signs in to the gateway from Docket as usual. |
| `claude.models` | no | Model IDs for `opus`, `sonnet` and `haiku`, any of them. | With AWS (or no connection given): the desk's `ANTHROPIC_DEFAULT_<GEAR>_MODEL` variables. With a gateway: the gateway's model names for each gear. |
| `plugins.marketplaces` | no | Plugin marketplaces: `name` (the marketplace's own name, from its `marketplace.json`), `source` (an https git address, `owner/repo` on GitHub, or `git@host:path`), and `subfolder` when the marketplace is in a folder of the repo. | Added to the desk at user scope, as Skills › Plugins › Add a source does. One the desk has already is left alone. |
| `plugins.install` | no | Plugins as `plugin@marketplace`. | Installed on the desk at user scope; one installed already is left alone. |
| `rules.claudeMd` | no | Text for the desk's `CLAUDE.md`. | Kept in its own block in the desk's `CLAUDE.md`, between two marker lines, so a later version replaces it and the person's own text around it stays. |
| `rules.allow` | no | Permission rules, like `Bash(npm test:*)`. | Added to `permissions.allow` in the desk's `settings.json`. |
| `rules.autoModeAllow` | no | Plain-words Auto mode allow rules. | The desk's "Auto mode is fine with" list. |
| `rules.trustedFolders` | no | Folders, as full paths or starting with `~/` for the person's home folder. | The desk's trusted folders. |
| `mcpServers` | no | MCP servers by name: `{ "type": "http" or "sse", "url", "headers" }` or `{ "type": "stdio", "command", "args", "env" }`. | Added to the desk's user MCP servers (`claude mcp add-json --scope user`); a changed one is replaced. |

Lists follow the page: an entry the page listed before and no longer does comes out of the desk's lists (allow rules, Auto mode rules, trusted folders, model IDs), while entries the person added themselves stay. Plugins, marketplaces and MCP servers the page no longer lists are left installed, and the card says so.

### What is refused

- A field not in the table, at any level (a typo is not quietly ignored).
- A missing required field, and a bad value (a region that is not one, an account that is not 12 digits, a rule that is not a rule, a folder that is not a full path).
- **Anything that looks like a secret**: a field named like one (`token`, `password`, `apiKey`, `secret`, `Authorization` …), an AWS access key, a private key, an API key or GitHub, Slack or GitLab token, a JWT, an address with a password or a key in it, or a long random run of letters and digits. An MCP server that needs a key names it as `${NAME}` instead, filled in from the person's own environment.

When a block is refused, the session is told every reason at once, with who to ask from the page as applied before.

## The bootstrap prompt

People need Claude working before Docket can do anything, and the company's page needs a sign-in to read. So the first setup is a prompt. The company's install page says how to get Docket and how to reach Claude (its own steps, for example an AI gateway sign-in), and then: *"In your new desk, start a session and paste this prompt first."*

The company fills in the template below and publishes its copy on its install page. `<SETUP PAGE>` is the setup page's address; `<CONNECTOR>` is the connector that reads it (Atlassian for Confluence).

### Template

```text
Set up this Docket desk from our company setup page, <SETUP PAGE>.

1. Check that you (Claude) answer on this desk. If you are reading this, you do: say so in one line. If an earlier attempt failed, say plainly what the error was and stop.
2. Check that this desk's <CONNECTOR> connector is connected and can read <SETUP PAGE>. If it is missing or signed out, walk me through connecting it, one step at a time (in Claude's connector settings, or with the sign-in Docket offers), wait for me, and try again. If it is connected but cannot open the page, tell me what it said and stop.
3. Read the page (read it only, never edit it) and find its setup block: the JSON code block with "docketSetup".
4. Call Docket's company_setup tool with page set to <SETUP PAGE> and setup set to that block, exactly as the page has it. Docket shows me a card with every change; I decide there. If Docket refuses the block, tell me why and who to ask.
5. When I have pressed Apply, tell me in a few lines what was done and what is left for me (for example signing the desk in to AWS and starting a new session).
```

### Filled in for an imaginary company

```text
Set up this Docket desk from our company setup page, https://quillfeather.atlassian.net/wiki/spaces/DEV/pages/4242/Claude+setup.

1. Check that you (Claude) answer on this desk. If you are reading this, you do: say so in one line. If an earlier attempt failed, say plainly what the error was and stop.
2. Check that this desk's Atlassian connector is connected and can read https://quillfeather.atlassian.net/wiki/spaces/DEV/pages/4242/Claude+setup. If it is missing or signed out, walk me through connecting it, one step at a time (in Claude's connector settings, or with the sign-in Docket offers), wait for me, and try again. If it is connected but cannot open the page, tell me what it said and stop.
3. Read the page (read it only, never edit it) and find its setup block: the JSON code block with "docketSetup".
4. Call Docket's company_setup tool with page set to https://quillfeather.atlassian.net/wiki/spaces/DEV/pages/4242/Claude+setup and setup set to that block, exactly as the page has it. Docket shows me a card with every change; I decide there. If Docket refuses the block, tell me why and who to ask.
5. When I have pressed Apply, tell me in a few lines what was done and what is left for me (for example signing the desk in to AWS and starting a new session).
```

A person can also just say, in any session on the desk: *"Set up this desk from <page>"*; the session reads the page and calls the same tool.

## Checking that Claude answers

The setup's first check is plain and works for any connection: the session that read the page and called the tool is running on the desk, so Claude answers on it. When the setup changes how Claude is reached (a new AWS profile or gateway), that connection is untried until a session starts on it, and the card says so. The Bedrock profile and model test (#1318) plugs in at `setupAnswers` in `server.mjs`: it runs after Apply, tests the desk's profile, region and model IDs, and says plainly what is wrong, with who to ask from the page.

## Not in this first version

- Hooks and settings beyond the rules above (anything else a company wants goes in a plugin, which can carry hooks, skills and commands).
- YAML blocks: the block is JSON.
- Removing plugins, marketplaces or MCP servers the page stopped listing: they are left as they are, and the card says so.
- Reading a page anyone can open directly, without a session: every read goes through a session and the desk's connector.
