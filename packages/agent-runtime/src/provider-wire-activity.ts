import type { FetchFunction } from "@earendil-works/pi-ai";

/**
 * SDK event callbacks run after SSE comments and some provider pings have
 * been discarded. Observe the bytes the adapter actually consumes instead,
 * without parsing, cloning, buffering a second branch or logging the body.
 */
export function observeStreamActivity(fetch: FetchFunction, beat: () => void): FetchFunction {
  return async (input, init) => {
    const response = await fetch(input, init);
    if (!response.ok || !response.body || !/^text\/event-stream\s*(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
      return response;
    }
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        if (chunk.byteLength) beat();
        controller.enqueue(chunk);
      },
    }));
    return new Response(body, response);
  };
}
