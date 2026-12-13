import type { ConversationView, DispatchReceipt, FlueClient } from '@flue/sdk';
import { flushSync } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useFlueAgent } from '../src/use-agent.svelte.ts';

/** A view stream the test pushes views into. */
function channel() {
	const batches: ConversationView[] = [];
	let wake: (() => void) | undefined;
	return {
		push(view: ConversationView) {
			batches.push(view);
			wake?.();
		},
		async *watch(options?: { signal?: AbortSignal }) {
			for (;;) {
				if (options?.signal?.aborted) return;
				const next = batches.shift();
				if (next) {
					yield next;
					continue;
				}
				await new Promise<void>((resolve) => {
					wake = resolve;
					options?.signal?.addEventListener('abort', () => resolve(), { once: true });
				});
			}
		},
	};
}

const empty = {
	conversation: { id: 1 },
	entries: [],
	docs: {},
} as unknown as ConversationView;

const delivered = {
	id: 1,
	conversationId: 1,
	kind: 'flue.message',
	data: { message: { kind: 'user', body: 'hi' }, requestId: 'r9' },
};

const running = {
	...empty,
	entries: [delivered],
	docs: { 'pi.live': { run: { taskId: 2, inputs: [9] } } },
} as unknown as ConversationView;

const userMessage = {
	type: 'user',
	id: 'entry:1',
	entryId: 1,
	message: { kind: 'user', body: 'hi' },
	requestId: 'r9',
};

const receipt = { submissionId: 9 } as DispatchReceipt;

function fakeClient(overrides: Partial<FlueClient>): FlueClient {
	return {
		url: 'https://flue.test/agents/agent/id',
		id: 'id',
		dispatch: async () => receipt,
		read: async () => ({ submissionId: receipt.submissionId, status: 'done', text: '', data: {} }),
		abortSubmission: async () => 'aborted',
		abort: async () => ({ aborted: true }),
		view: async () => {
			throw new Error('unused');
		},
		watch: () => {
			throw new Error('unused');
		},
		entries: async () => {
			throw new Error('unused');
		},
		...overrides,
	};
}

const roots: (() => void)[] = [];

/** Run the hook inside an effect root, the way a component runs it. */
function mount(client: FlueClient) {
	let agent!: ReturnType<typeof useFlueAgent>;
	const dispose = $effect.root(() => {
		agent = useFlueAgent(() => ({ client }));
	});
	flushSync();
	roots.push(dispose);
	return { agent, unmount: dispose };
}

async function waitForStatus(agent: ReturnType<typeof useFlueAgent>, status: string) {
	await vi.waitFor(() => {
		flushSync();
		expect(agent.status).toBe(status);
	});
}

afterEach(() => {
	for (const dispose of roots.splice(0)) dispose();
});

describe('useFlueAgent()', () => {
	it('renders the conversation and its run status as views arrive', async () => {
		const stream = channel();
		const client = fakeClient({ watch: stream.watch });
		const { agent, unmount } = mount(client);

		expect(agent.status).toBe('connecting');
		expect(agent.messages).toEqual([]);

		stream.push(empty);
		await waitForStatus(agent, 'idle');

		stream.push(running);
		await waitForStatus(agent, 'running');
		expect(agent.messages).toEqual([userMessage]);

		stream.push({ ...empty, entries: [delivered] } as unknown as ConversationView);
		await waitForStatus(agent, 'idle');
		unmount();
	});

	it('renders a message sent through the hook before its receipt arrives', async () => {
		const stream = channel();
		const client = fakeClient({ watch: stream.watch, dispatch: () => new Promise(() => {}) });
		const { agent, unmount } = mount(client);
		stream.push(empty);
		await waitForStatus(agent, 'idle');

		void agent.send('hello');
		flushSync();

		expect(agent.status).toBe('sending');
		expect(agent.messages).toEqual([
			{ type: 'local', id: 'local:0', message: { kind: 'user', body: 'hello' }, status: 'sending' },
		]);
		unmount();
	});

	it('follows the conversation again after the component is destroyed and mounted again', async () => {
		const stream = channel();
		const client = fakeClient({ watch: stream.watch });
		const first = mount(client);
		stream.push(empty);
		await waitForStatus(first.agent, 'idle');
		first.unmount();

		const second = mount(client);
		expect(second.agent.status).toBe('connecting');
		stream.push(running);
		await waitForStatus(second.agent, 'running');
		expect(second.agent.messages).toEqual([userMessage]);
		second.unmount();
	});
});
