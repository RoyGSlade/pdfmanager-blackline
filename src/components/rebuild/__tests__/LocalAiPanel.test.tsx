import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { LONG_1, LONG_2, build, page, run } from '../../../engine/rebuild/__tests__/helpers';
import { OLLAMA_STORAGE_KEY } from '../../../engine/rebuild/ollama';
import { LocalAiPanel } from '../LocalAiPanel';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const lines = () => build([page([run('SAMPLE FORM', 72, 740, 16), run(LONG_1, 72, 700), run(LONG_2, 72, 688)])]).lines;
const answer = {
  title: 'SAMPLE FORM',
  sections: [{ blocks: [
    { type: 'heading', text: 'SAMPLE FORM', level: 1, sourceIds: [] },
    { type: 'paragraph', text: `${LONG_1} ${LONG_2}`, sourceIds: [] },
  ] }],
};

function start() {
  localStorage.setItem(OLLAMA_STORAGE_KEY, JSON.stringify({ enabled: true, endpoint: 'http://localhost:11434', model: 'test-model' }));
  let reply: (response: Response) => void = () => {};
  let signal: AbortSignal | undefined;
  vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
    signal = init.signal ?? undefined;
    return new Promise<Response>((resolve, reject) => {
      reply = resolve;
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    });
  }));
  return {
    reply: (body: unknown) => reply(new Response(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify(body) } }), { status: 200 })),
    aborted: () => signal?.aborted,
  };
}

describe('LocalAiPanel', () => {
  it('hands the answer to the onResult of the latest render', async () => {
    const ai = start();
    const first = vi.fn();
    const latest = vi.fn();
    const read = lines();
    const { rerender } = render(<LocalAiPanel lines={read} fields={[]} onResult={first} />);
    fireEvent.click(screen.getByRole('button', { name: /Restructure with local AI/ }));
    rerender(<LocalAiPanel lines={read} fields={[]} onResult={latest} />);
    await act(async () => ai.reply(answer));
    await screen.findByText(/Applied\./);
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledTimes(1);
  });

  it('stops waiting when the lines are read again', async () => {
    const ai = start();
    const onResult = vi.fn();
    const { rerender } = render(<LocalAiPanel lines={lines()} fields={[]} onResult={onResult} />);
    fireEvent.click(screen.getByRole('button', { name: /Restructure with local AI/ }));
    await screen.findByText(/Waiting for the local AI/);
    rerender(<LocalAiPanel lines={lines()} fields={[]} onResult={onResult} />);
    expect(ai.aborted()).toBe(true);
    await act(async () => ai.reply(answer));
    expect(onResult).not.toHaveBeenCalled();
  });

  it('says exactly what it sends', () => {
    localStorage.setItem(OLLAMA_STORAGE_KEY, JSON.stringify({ enabled: true, endpoint: 'http://localhost:11434', model: 'test-model' }));
    render(<LocalAiPanel lines={lines()} fields={[]} onResult={() => {}} />);
    const copy = screen.getByText(/Sends the model at that address/).textContent!;
    expect(copy).not.toMatch(/nothing else/);
    expect(copy).toMatch(/3 lines read from this form/);
    expect(copy).toMatch(/text, id and page number/);
    expect(copy).toMatch(/names\s+of the boxes on it/);
    expect(copy).toMatch(/name, type\s+and options/);
    expect(copy).toMatch(/does not send the PDF, the page images, typed answers, tooltips or positions/);
  });
});
