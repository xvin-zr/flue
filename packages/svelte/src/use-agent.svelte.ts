import {
	type ConversationSnapshot,
	type ConversationStore,
	createConversation,
	createFlueClient,
	type FlueClient,
} from '@flue/sdk';
import { untrack } from 'svelte';

export interface UseFlueAgentOptions {
	/**
	 * URL of one agent instance: wherever the application mounts the agent's
	 * routes plus the instance id (`/api/agents/triage/123`). A relative URL
	 * resolves against the browser origin; during server rendering it leaves
	 * the hook dormant until hydration. Omit (together with `client`) to keep
	 * the hook dormant.
	 */
	url?: string;
	/**
	 * A configured client (`createFlueClient({ url, token })`); takes
	 * precedence over `url`. Keep its identity stable: a new client replaces
	 * the conversation.
	 */
	client?: FlueClient;
}

export interface UseFlueAgentResult extends ConversationSnapshot {
	send: ConversationStore['send'];
	abort: ConversationStore['abort'];
	loadEarlier: ConversationStore['loadEarlier'];
}

const dormantView: ConversationSnapshot = {
	view: undefined,
	messages: [],
	hasEarlier: false,
	status: 'idle',
	error: undefined,
};
const dormantSend = async (): Promise<never> => {
	throw new Error('[flue] useFlueAgent() cannot send without an agent instance url');
};
const dormantAbort = async () => ({ aborted: false });
const dormantLoadEarlier = async () => {};

function isAbsoluteUrl(url: string): boolean {
	try {
		new URL(url);
		return true;
	} catch {
		return false;
	}
}

function resolveClient(options: UseFlueAgentOptions): FlueClient | undefined {
	if (options.client) return options.client;
	if (options.url === undefined) return undefined;
	// A relative URL needs the browser origin; server rendering stays dormant.
	if (globalThis.location === undefined && !isAbsoluteUrl(options.url)) return undefined;
	return createFlueClient({ url: options.url });
}

/** Follow one agent instance's conversation and send messages into it. */
export function useFlueAgent(
	getOptions: () => UseFlueAgentOptions = () => ({}),
): UseFlueAgentResult {
	let snapshot = $state.raw<ConversationSnapshot>(dormantView);
	let conversation = $state.raw<ConversationStore | undefined>();
	let resolved = false;
	let currentClientOption: FlueClient | undefined;
	let currentUrl: string | undefined;

	// Swap the conversation when the client or url it was built from changes.
	$effect(() => {
		const options = getOptions();
		const sameClient = options.client === currentClientOption;
		const sameUrl = options.client !== undefined || options.url === currentUrl;
		if (resolved && sameClient && sameUrl) return;
		resolved = true;
		currentClientOption = options.client;
		currentUrl = options.url;

		untrack(() => {
			const previous = conversation;
			const client = resolveClient(options);
			conversation = client ? createConversation(client) : undefined;
			if (!conversation) snapshot = dormantView;
			previous?.dispose();
		});
	});

	// The conversation follows its stream only while subscribed, so the view
	// stream is open exactly while the component is mounted.
	$effect(() => {
		const current = conversation;
		if (!current) return;
		const unsubscribe = current.subscribe(() => {
			if (conversation === current) snapshot = current.getSnapshot();
		});
		snapshot = current.getSnapshot();
		return unsubscribe;
	});

	return {
		get view() {
			return snapshot.view;
		},
		get messages() {
			return snapshot.messages;
		},
		get hasEarlier() {
			return snapshot.hasEarlier;
		},
		get status() {
			return snapshot.status;
		},
		get error() {
			return snapshot.error;
		},
		send: (request) => (conversation?.send ?? dormantSend)(request),
		abort: () => (conversation?.abort ?? dormantAbort)(),
		loadEarlier: () => (conversation?.loadEarlier ?? dormantLoadEarlier)(),
	};
}
