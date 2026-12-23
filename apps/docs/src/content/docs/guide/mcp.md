---
title: MCP
description: Connect agents to remote MCP servers and mount their tools.
lastReviewedAt: 2026-10-17
---

[MCP](https://modelcontextprotocol.io) (Model Context Protocol) is an open standard for connecting AI agents to external services. Connecting an agent to an MCP server gives it the server's tools, so you don't write a [tool](/docs/guide/tools/) for every Linear, Notion, or GitHub action the agent needs.

This guide covers connecting to a server with `useMcpConnection()`, managing authentication, configuring the connection, gating its tools, changing their results, and calling them from your own tools.

## Connect to an MCP server

Connect your agent to an MCP server by calling `useMcpConnection()` within your agent:

```ts title="src/agents/project-assistant.ts"
'use agent';
import { useMcpConnection, useModel } from '@flue/runtime';

export function ProjectAssistant() {
  useModel('anthropic/claude-sonnet-4-6');
  useMcpConnection({
    name: 'linear',
    url: 'https://mcp.linear.app/mcp',
    auth: process.env.LINEAR_API_KEY,
  });
  return 'Manage Linear issues and projects for the team.';
}
```

When the agent receives a message, Flue connects to the server over Streamable HTTP, discovers its tools, and adds them to the agent's tool set. The tools are named `mcp__<server>__<tool>` (here, `mcp__linear__create_issue`) to avoid collisions with your own tools, and the model calls them like any other tool.

Tool names follow the naming rules of Pi's MCP client:

- Every character outside `[A-Za-z0-9_]`, including `-`, becomes `_`. A server named `issue-tracker` with a tool named `create-issue` mounts as `mcp__issue_tracker__create_issue`.
- A name longer than 64 characters, the limit model providers set, is cut short and ends in an 8-character hash: `search_files_by_owner_and_modified_date_range_v2` on a `google-drive` server mounts as `mcp__google_drive__search_files_by_owner_and_modified_d_25af2e8f`.
- When two of a server's tools sanitize to the same name, such as `read/value` and `read value`, both get a hash suffix.

When a tool's name changes this way, its description starts with the original tool and server names, so the model can still follow a server description that refers to a sibling tool by its original name. The `tools` allowlist always takes the server's own names.

Connections behave as follows:

- Flue connects when a message is delivered to the agent and reuses the connection while the instance stays open. A render that changes the connection, such as its `url`, headers, or `tools` allowlist, gets a fresh connection, and a closed connection is replaced. You don't open or close connections yourself.
- If a server can't be reached, the message is rejected with an error, and the next message tries again. Set `optional: true` on the definition to run without that server's tools instead. Flue logs a warning and mounts none of its tools.
- The declaration may be conditional, like a tool mount: an agent can gain or lose a server based on its state.

See the [Agent Hooks API](/docs/reference/agent-hooks-api/) for more details on behavior.

## Authenticate with an MCP server

Many hosted MCP servers expect a `Bearer` token, following the [MCP authorization model](https://modelcontextprotocol.io/docs/tutorials/security/authorization) (standard OAuth 2.1). Use the `auth` property to supply it.

The simplest way to provide authorization is a string value. Use it for static authorization, like a service-wide API token:

```ts title="src/agents/project-assistant.ts"
'use agent';
import { useMcpConnection, useModel } from '@flue/runtime';

export function ProjectAssistant() {
  useModel('anthropic/claude-sonnet-4-6');
  useMcpConnection({
    name: 'linear',
    url: 'https://mcp.linear.app/mcp',
    auth: process.env.LINEAR_API_KEY,
  });
  return 'Manage Linear issues and projects for the team.';
}
```

Some MCP servers expect a per-user or per-session authorization token. For dynamic authorization, pass an auth provider instead of a string. Its `token()` is called before every request, so tokens can rotate or be revoked:

```ts
export function Assistant() {
  const { userId } = useInitialData<{ userId: string }>();

  useMcpConnection({
    name: 'linear',
    url: 'https://mcp.linear.app/mcp',
    auth: { token: () => tokenStore.get(userId, 'linear') },
  });

  return 'Help this user manage their Linear issues.';
}
```

The provider is the `AuthProvider` of Pi's MCP client: its optional `onUnauthorized()` runs once when the server answers 401, before the request is retried with a fresh token.

Flue never stores or manages your tokens. Your application owns any OAuth flow, token storage, and token refresh logic.

To attach a server after the user authorizes it mid-conversation, declare the connection conditionally on a persistent flag:

```ts
const [linearReady, setLinearReady] = usePersistentState('linear-ready', false);

if (linearReady) {
  useMcpConnection({
    name: 'linear',
    url: LINEAR_MCP_URL,
    auth: { token: () => tokenStore.get(userId, 'linear') },
  });
}

useAgentStart(async () => {
  if (!linearReady && (await tokenStore.has(userId, 'linear'))) setLinearReady(true);
});
```

When your OAuth flow completes and the flag is set, the agent has the server's tools from its next message on. If several agents need to share one user's authorization, put the integration in your application: an application-owned integration service can itself be an MCP server that agents connect to.

## Specifying tools

Servers commonly expose dozens of tools, and every mounted tool uses model context. The `tools` allowlist mounts only the tools you list:

```ts
useMcpConnection({
  name: 'linear',
  url: 'https://mcp.linear.app/mcp',
  auth: process.env.LINEAR_API_KEY,
  tools: ['create_issue', 'search_issues', 'get_issue'],
});
```

If the allowlist names a tool the server doesn't expose, the connection fails with an error.

## Reusing an MCP server definition

`defineMcpConnection(...)` validates an MCP connection object so you can define it once and then reuse it from any agent:

```ts title="src/connections/linear.ts"
import { defineMcpConnection } from '@flue/runtime';

export const linear = defineMcpConnection({
  name: 'linear',
  url: 'https://mcp.linear.app/mcp',
  auth: process.env.LINEAR_API_KEY,
});
```

```ts
import { linear } from '../connections/linear.ts';
useMcpConnection(linear);
useMcpConnection({ ...linear, tools: ['search_issues'] }); // override fields per mount
```

## Security

An MCP server you connect to can influence your agent: its tool descriptions enter the prompt, and its tool results enter the conversation. Treat a server you don't control like any other third-party dependency, and consider using the `tools` allowlist to limit what the agent can call.

## Gate MCP tool calls

MCP tools are agent tools, so a Pi extension hook that guards tools also guards them. Mount a `beforeTool` hook with [`useExtension()`](/docs/guide/agent-hooks/#pi-extensions) and block calls by tool name:

```ts
import { defineExtension, hook, ToolTask } from '@earendil-works/pi-durable';
import { useExtension, useMcpConnection, useModel } from '@flue/runtime';

const approvalGate = defineExtension({
  name: 'approval-gate',
  hooks: [
    hook(ToolTask, {
      beforeTool: (call) =>
        call.name === 'mcp__linear__delete_issue'
          ? { block: 'Deleting issues needs approval.' }
          : undefined,
    }),
  ],
});

export function ProjectAssistant() {
  useModel('anthropic/claude-sonnet-4-6');
  useExtension(approvalGate);
  useMcpConnection({
    name: 'linear',
    url: 'https://mcp.linear.app/mcp',
    auth: process.env.LINEAR_API_KEY,
  });
  return 'Manage Linear issues and projects for the team.';
}
```

A blocked call doesn't reach the server; the model reads the `block` message as the call's error result.

## Change MCP tool results

An `afterTool` hook replaces a call's result before the model reads it. Return `undefined` to keep the result as it is. This extension masks email addresses in the text a Linear tool returns:

```ts
import { defineExtension, hook, ToolTask } from '@earendil-works/pi-durable';

const redactEmails = defineExtension({
  name: 'redact-emails',
  hooks: [
    hook(ToolTask, {
      afterTool: (call, result) => {
        if (!call.name.startsWith('mcp__linear__') || !result.output) return undefined;
        return {
          ...result,
          output: result.output.map((part) =>
            part.type === 'text'
              ? { ...part, text: part.text.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]') }
              : part,
          ),
        };
      },
    }),
  ],
});
```

Mount it with `useExtension(redactEmails)` next to `useMcpConnection()`. `afterTool` also runs on the error results Pi writes itself, such as a blocked call's.

To handle one tool in a single place, a Pi `wrapTool()` in an extension's `wraps` replaces the tool with the one its wrapper returns. `wrapTool()` reads only the `name` of the tool you pass, so name the MCP tool, which Flue registers when a message is delivered. The wrapper receives the registered tool, including its `parameters` (the server's input schema), and its `execute` can check the arguments before calling the original:

```ts
import { defineExtension, type ToolRegistration, wrapTool } from '@earendil-works/pi-durable';

const getIssue = { name: 'mcp__linear__get_issue' } as ToolRegistration;

const hideSecurityIssues = defineExtension({
  name: 'hide-security-issues',
  wraps: [
    wrapTool(getIssue, (tool) => ({
      ...tool,
      async execute(args, api, context) {
        const { id } = args as { id: string };
        if (id.startsWith('SEC-')) {
          return {
            output: [{ type: 'text', text: 'Security issues are private.' }],
            isError: true,
          };
        }
        return tool.execute(args, api, context);
      },
    })),
  ],
});
```

## Call MCP tools from your own tools

To call MCP tools from a tool of your own, write it as a tool of a Pi extension. Its `execute` receives Pi's tool API, and `api.executeTool()` calls any of the agent's tools by name, MCP tools included:

```ts
import { defineExtension, defineTool } from '@earendil-works/pi-durable';
import { obj, str } from '@earendil-works/pi-schema';

const asText = (value: unknown) =>
  typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value);

const issueDigest = defineExtension({
  name: 'issue-digest',
  tools: [
    defineTool({
      name: 'issue_digest',
      description: 'Read a Linear issue and its comments in one call.',
      parameters: obj({ id: str() }),
      async execute(args, api, context) {
        const issue = await api.executeTool('mcp__linear__get_issue', { id: args.id }, context);
        const comments = await api.executeTool(
          'mcp__linear__list_comments',
          { issueId: args.id },
          context,
        );
        if (issue.isError || comments.isError) {
          return { output: [{ type: 'text', text: 'Could not read the issue.' }], isError: true };
        }
        return {
          output: [
            {
              type: 'text',
              text: `${asText(issue.structuredOutput)}\n\n${asText(comments.structuredOutput)}`,
            },
          ],
        };
      },
    }),
  ],
});
```

Mount it with `useExtension(issueDigest)`. A nested call returns `isError` and the MCP tool's output as `structuredOutput`: the text of a single text block, a single image block as is, `''` for no content, and the list of blocks otherwise. It has no `structuredOutput` when Pi wrote the result itself, as for a blocked call. Nested calls go through the same `beforeTool` and `afterTool` hooks as the model's, so a gate blocks them too.

The same API gives the tools' input schemas: `api.registry.tools()` lists every registered tool, and an MCP tool's `parameters` is the input schema its server declared:

```ts
const getIssue = api.registry.tools().find(({ tool }) => tool.name === 'mcp__linear__get_issue');
const schema = getIssue?.tool.parameters;
```

Flue discovers MCP tools when a message is delivered, so read the schemas from a tool, a hook, or a wrapper, not when the agent module loads.

### Code mode

Pi's code mode tool lets the model write a script that calls the agent's tools as `tools.<name>(args)`, MCP tools included, and returns only the script's result. On the Node target, create its extension with the `CodemodeSandbox` of `@earendil-works/pi-codemode`, installed at the version `@earendil-works/pi-durable` depends on:

```ts
import { CodemodeSandbox } from '@earendil-works/pi-codemode';
import { createCodemodeExtension } from '@earendil-works/pi-durable/codemode';

const codemode = createCodemodeExtension({ sandbox: new CodemodeSandbox() });
```

`CodemodeSandbox` runs each script in a Node worker thread and loads its QuickJS binary from disk, so it doesn't run on Cloudflare Workers. For Workers, pi-codemode has other sandboxes; see its [README](https://github.com/earendil-works/pi/tree/main/packages/codemode#usage-on-cloudflare-workers).

Mount it with `useExtension(codemode)`. A script such as `const issue = await tools.mcp__linear__get_issue({ id: 'ENG-1' })` calls the MCP tool through `executeTool()`, so your hooks apply to it as well.

## Next steps

- [Tools](/docs/guide/tools/): how tools work in Flue, including guards and conditional mounting.
- [Pi extensions](/docs/guide/agent-hooks/#pi-extensions): mounting Pi extensions with `useExtension()`.
- [Agent Hooks API](/docs/reference/agent-hooks-api/): the `useMcpConnection` contract and semantics.
- [Agent API](/docs/reference/agent-api/): the `McpConnectionDefinition` fields and how MCP tools are adapted.
