<script lang="ts">
	import {
		type AssistantConversationMessage,
		type ConversationSnapshotMessage,
		type ToolCallState,
		useFlueAgent,
	} from 'flue-svelte';
	import { onMount } from 'svelte';

	let conversationId = $state<string>();
	let demoId = $state<string>();
	let input = $state('');
	let actionError = $state<string>();
	let loadingEarlier = $state(false);

	// A conversation is addressed by URL: the mount path app.ts chose for the
	// agent (`app.route('/api/agents/assistant', ...)`) plus a caller-chosen
	// conversation id. Relative URLs resolve against the browser origin.
	const agent = useFlueAgent(() => ({
		url: conversationId === undefined ? undefined : `/api/agents/assistant/${conversationId}`,
	}));
	const demo = useFlueAgent(() => ({
		url: demoId === undefined ? undefined : `/api/agents/demo/${demoId}`,
	}));

	onMount(() => {
		conversationId = chatIdFromUrl();
		demoId = crypto.randomUUID();
	});

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		const message = input.trim();
		if (!message) return;
		input = '';
		actionError = undefined;
		try {
			// A message sent while the assistant answers joins that answer.
			await agent.send({ message, whenBusy: 'steer' });
		} catch (error) {
			input = message;
			actionError = error instanceof Error ? error.message : String(error);
		}
	}

	// The demo agent's deterministic job is a model-callable tool, so
	// triggering it is a message into the demo conversation.
	async function triggerDemo() {
		actionError = undefined;
		try {
			await demo.send(`Run the demo action. requestedAt: ${new Date().toISOString()}`);
		} catch (error) {
			actionError = error instanceof Error ? error.message : String(error);
		}
	}

	// The hook holds the newest messages; each call loads the page before them.
	async function loadEarlier() {
		actionError = undefined;
		loadingEarlier = true;
		try {
			await agent.loadEarlier();
		} catch (error) {
			actionError = error instanceof Error ? error.message : String(error);
		} finally {
			loadingEarlier = false;
		}
	}

	async function stop() {
		actionError = undefined;
		try {
			await agent.abort();
		} catch (error) {
			actionError = error instanceof Error ? error.message : String(error);
		}
	}

	/** The `?chat=` id of the page URL, set to a new one when the URL has none. */
	function chatIdFromUrl(): string {
		const url = new URL(window.location.href);
		const existing = url.searchParams.get('chat');
		if (existing) return existing;
		const id = crypto.randomUUID();
		url.searchParams.set('chat', id);
		window.history.replaceState(null, '', url);
		return id;
	}

	function userText(message: ConversationSnapshotMessage): string {
		if (message.type !== 'user' && message.type !== 'local') return '';
		const delivered = message.message;
		return delivered.kind === 'user' ? delivered.body : `<${delivered.type}> ${delivered.body}`;
	}

	function noteText(message: ConversationSnapshotMessage): string {
		if (message.type === 'user' || message.type === 'local' || message.type === 'assistant') return '';
		if (message.type === 'data') return '';
		const content = message.message?.content ?? '';
		return typeof content === 'string'
			? content
			: content.map((block) => (block.type === 'text' ? block.text : '')).join('');
	}

	function noteLabel(message: ConversationSnapshotMessage): string {
		return message.type === 'pi.compaction' ? 'summary' : message.type === 'pi.reset' ? 'reset' : 'note';
	}
</script>

{#snippet messageView(message: ConversationSnapshotMessage)}
	{#if message.type === 'user' || message.type === 'local'}
		<article class="message user">
			<strong>user</strong>
			<p>{userText(message)}</p>
			{#if message.type === 'local'}
				<small class="send-status {message.status}">
					{message.status === 'failed' ? (message.error?.message ?? 'failed') : message.status}
				</small>
			{/if}
		</article>
	{:else if message.type === 'data'}
		<article class="message assistant">
			<strong>{message.name}</strong>
			<pre class="data-part">{JSON.stringify(message.data)}</pre>
		</article>
	{:else if message.type !== 'assistant'}
		<article class="message user">
			<strong>{noteLabel(message)}</strong>
			{#if noteText(message)}
				<p>{noteText(message)}</p>
			{/if}
		</article>
	{:else}
		{@render assistantView(message)}
	{/if}
{/snippet}

{#snippet assistantView(message: AssistantConversationMessage)}
	<article class="message assistant" class:streaming={message.streaming}>
		<strong>assistant</strong>
		{#each message.message.content as block, index (`${index}:${block.type}`)}
			{#if block.type === 'text'}
				<p>{block.text}</p>
			{:else if block.type === 'thinking'}
				<details>
					<summary>Reasoning</summary>
					{block.thinking}
				</details>
			{:else}
				{@const tool = message.tools.find((candidate: ToolCallState) => candidate.callId === block.id)}
				{#if tool}
					<pre>{tool.name}: {tool.status}{tool.output ? `\n${tool.output}` : ''}</pre>
				{/if}
			{/if}
		{/each}
		{#if message.metadata}
			<small class="metadata">{JSON.stringify(message.metadata)}</small>
		{/if}
	</article>
{/snippet}

<svelte:head>
	<title>Flue Svelte chat</title>
	<meta
		name="description"
		content="A SvelteKit example for live Flue agent conversations and background actions."
	/>
</svelte:head>

<main>
	<header>
		<p class="eyebrow">Flue Svelte hooks</p>
		<h1>Chat and background-action test bed</h1>
	</header>

	<section>
		<div class="section-heading">
			<h2>Agent chat</h2>
			<span class="status {agent.status}">{agent.status}</span>
		</div>
		<div class="messages" aria-live="polite">
			{#if agent.hasEarlier}
				<button class="load-earlier" disabled={loadingEarlier} onclick={loadEarlier} type="button">
					{loadingEarlier ? 'Loading…' : 'Load earlier messages'}
				</button>
			{/if}
			{#if agent.messages.length === 0}
				<p class="empty">Send a message to begin.</p>
			{/if}
			{#each agent.messages as message (message.id)}
				{@render messageView(message)}
			{/each}
		</div>
		<form onsubmit={submit}>
			<input
				aria-label="Message"
				autocomplete="off"
				bind:value={input}
				placeholder="Say hello"
			/>
			<button disabled={!input.trim()} type="submit">Send</button>
			{#if agent.status === 'running'}
				<button onclick={stop} type="button">Stop</button>
			{/if}
		</form>
	</section>

	<section>
		<div class="section-heading">
			<h2>Demo agent (background action)</h2>
			<span class="status {demo.status}">{demo.status}</span>
		</div>
		<button onclick={triggerDemo} type="button">Run demo action</button>
		<div class="messages" aria-live="polite">
			{#if demo.messages.length === 0}
				<p class="empty">The demo conversation appears here.</p>
			{/if}
			{#each demo.messages as message (message.id)}
				{@render messageView(message)}
			{/each}
		</div>
	</section>

	{#if actionError || agent.error || demo.error}
		<p class="error">{actionError ?? (agent.error ?? demo.error)?.message}</p>
	{/if}
</main>
