import type { ConversationSnapshot, FlueClient } from '@flue/sdk';
import { flushSync } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
	createConversation: vi.fn(),
	createFlueClient: vi.fn(),
}));

vi.mock('@flue/sdk', async (importOriginal) => ({
	...(await importOriginal<typeof import('@flue/sdk')>()),
	createConversation: sdk.createConversation,
	createFlueClient: sdk.createFlueClient,
}));

const { useFlueAgent } = await import('./use-agent.svelte.ts');

function fakeStore(initial: Partial<ConversationSnapshot> = {}) {
	let snapshot: ConversationSnapshot = {
		view: undefined,
		messages: [],
		hasEarlier: false,
		status: 'idle',
		error: undefined,
		...initial,
	};
	const listeners = new Set<() => void>();
	return {
		subscribe: vi.fn((listener: () => void) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		}),
		getSnapshot: vi.fn(() => snapshot),
		send: vi.fn(async () => ({ submissionId: 'sub-1' })),
		abort: vi.fn(async () => ({ aborted: true })),
		loadEarlier: vi.fn(async () => {}),
		dispose: vi.fn(() => listeners.clear()),
		emit(next: Partial<ConversationSnapshot>) {
			snapshot = { ...snapshot, ...next };
			for (const listener of listeners) listener();
		},
		listenerCount: () => listeners.size,
	};
}

const fakeClient = () => ({}) as FlueClient;

let disposeRoot: (() => void) | undefined;

function mount(run: () => void) {
	disposeRoot = $effect.root(run);
	flushSync();
}

beforeEach(() => {
	sdk.createConversation.mockReset();
	sdk.createFlueClient.mockReset();
	sdk.createFlueClient.mockImplementation(() => fakeClient());
});

afterEach(() => {
	disposeRoot?.();
	disposeRoot = undefined;
});

describe('useFlueAgent', () => {
	it('is dormant without a url or client', async () => {
		let agent!: ReturnType<typeof useFlueAgent>;
		mount(() => {
			agent = useFlueAgent();
		});
		expect(sdk.createConversation).not.toHaveBeenCalled();
		expect(agent.messages).toEqual([]);
		expect(agent.status).toBe('idle');
		expect(agent.view).toBeUndefined();
		expect(agent.hasEarlier).toBe(false);
		await expect(agent.send('hi')).rejects.toThrow(
			'[flue] useFlueAgent() cannot send without an agent instance url',
		);
		await expect(agent.abort()).resolves.toEqual({ aborted: false });
		await expect(agent.loadEarlier()).resolves.toBeUndefined();
	});

	it('is dormant for a relative url during server rendering', () => {
		const location = globalThis.location;
		vi.stubGlobal('location', undefined);
		try {
			mount(() => {
				useFlueAgent(() => ({ url: '/api/agents/triage/1' }));
			});
			expect(sdk.createFlueClient).not.toHaveBeenCalled();
			expect(sdk.createConversation).not.toHaveBeenCalled();
		} finally {
			vi.stubGlobal('location', location);
		}
	});

	it('follows the conversation store and exposes its snapshot', async () => {
		const store = fakeStore();
		sdk.createConversation.mockReturnValue(store);
		let agent!: ReturnType<typeof useFlueAgent>;
		mount(() => {
			agent = useFlueAgent(() => ({ url: 'https://example.com/api/agents/triage/1' }));
		});
		expect(sdk.createFlueClient).toHaveBeenCalledWith({
			url: 'https://example.com/api/agents/triage/1',
		});
		expect(store.listenerCount()).toBe(1);

		store.emit({ status: 'running', hasEarlier: true });
		flushSync();
		expect(agent.status).toBe('running');
		expect(agent.hasEarlier).toBe(true);

		await agent.send('hello');
		expect(store.send).toHaveBeenCalledWith('hello');
		await agent.abort();
		expect(store.abort).toHaveBeenCalled();
		await agent.loadEarlier();
		expect(store.loadEarlier).toHaveBeenCalled();
	});

	it('replaces the conversation when the url changes and keeps it otherwise', () => {
		const first = fakeStore();
		const second = fakeStore();
		sdk.createConversation.mockReturnValueOnce(first).mockReturnValueOnce(second);
		let url = $state('https://example.com/a/1');
		let agent!: ReturnType<typeof useFlueAgent>;
		mount(() => {
			agent = useFlueAgent(() => ({ url }));
		});
		expect(sdk.createConversation).toHaveBeenCalledTimes(1);

		flushSync(() => {
			url = 'https://example.com/a/1';
		});
		expect(sdk.createConversation).toHaveBeenCalledTimes(1);

		flushSync(() => {
			url = 'https://example.com/a/2';
		});
		expect(sdk.createConversation).toHaveBeenCalledTimes(2);
		expect(first.dispose).toHaveBeenCalled();
		expect(first.listenerCount()).toBe(0);

		second.emit({ status: 'sending' });
		flushSync();
		expect(agent.status).toBe('sending');
	});

	it('unsubscribes from the conversation when destroyed', () => {
		const store = fakeStore();
		sdk.createConversation.mockReturnValue(store);
		mount(() => {
			useFlueAgent(() => ({ client: fakeClient() }));
		});
		expect(store.listenerCount()).toBe(1);
		disposeRoot?.();
		disposeRoot = undefined;
		expect(store.listenerCount()).toBe(0);
	});
});
