# `flue-svelte`

Community-maintained, **unofficial** Svelte adapter for Flue; not published or supported by the Flue upstream maintainers.

Svelte 5 bindings for live Flue agent conversations. `useFlueAgent()` is the `@flue/sdk` conversation store (`createConversation()`) behind Svelte 5 runes.

```sh
pnpm add flue-svelte @flue/sdk@3.0.0-beta.1
```

Requires Svelte `^5.3.0` and `@flue/sdk@3.0.0-beta.1`.

## `useFlueAgent()`

The hook follows one agent instance, addressed by URL: wherever the application's `app.ts` mounts the agent's routes (`app.route('/agents/triage', createAgentRouter(Triage))`) plus an instance id. Starting a new conversation is calling the hook with a fresh id appended to the mount URL.

```svelte
<script lang="ts">
  import { useFlueAgent } from 'flue-svelte';

  let { id }: { id: string } = $props();
  const agent = useFlueAgent(() => ({ url: `/agents/triage/${id}` }));
  // agent.messages, agent.status, agent.send(...), agent.abort()
</script>
```

```ts
function useFlueAgent(getOptions?: () => UseFlueAgentOptions): UseFlueAgentResult;

interface UseFlueAgentOptions {
  url?: string;
  client?: FlueClient;
}

interface UseFlueAgentResult extends ConversationSnapshot {
  send(request: DeliveredMessageInput | DispatchRequest): Promise<DispatchReceipt>;
  abort(): Promise<{ aborted: boolean }>;
  loadEarlier(): Promise<void>;
}
```

| Option   | Description                                                                                                                                                                    |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `url`    | Instance URL (agent mount URL plus instance id). Relative URLs resolve against the browser origin. Omit (together with `client`) to keep the hook dormant.                     |
| `client` | A configured `createFlueClient({ url, headers, token, fetch })` for custom auth or transport. Takes precedence over `url`. Keep its identity stable: a new client replaces the conversation. |

Options are passed as a getter. The hook reads it inside a `$effect`, so a changed `url` or `client` read from `$state` or `$props` replaces the conversation. `@flue/react` takes the options object directly because React re-runs the component.

`send()` takes what `FlueClient.dispatch()` takes and shows the message in `messages` at once as a local message. A rejected send stays in `messages` with `status: 'failed'`. `status` is `connecting`, `idle`, `sending`, `running`, or `error`.

`view` is Pi's `ConversationView` the messages are projected from. The hook follows the view stream while the component is mounted and stops when it is destroyed. During server rendering, or with neither `url` nor `client`, it is dormant: an empty, idle snapshot whose `send()` rejects, whose `abort()` resolves `{ aborted: false }`, and whose `loadEarlier()` does nothing.

## Reactivity

The result is one stable object. Its snapshot fields (`view`, `messages`, `hasEarlier`, `status`, `error`) are getters, so reading them in a template or `$derived` tracks updates. Destructuring or spreading the result copies the current values and loses reactivity.

## Re-exports

`flue-svelte` re-exports everything `@flue/sdk` exports, so `createFlueClient`, `FlueApiError`, `AgentReply`, and every other SDK value and type import from either package.
