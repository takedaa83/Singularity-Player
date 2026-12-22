export interface FetchWithTimeoutOptions extends RequestInit {
  timeoutMs?: number;
}

/**
 * Performs fetch with an AbortController timeout whose timer is always cleared in finally.
 * If caller also provides options.signal, aborting either signal aborts the request.
 */
export async function fetchWithTimeout(
  url: string | URL,
  options: FetchWithTimeoutOptions = {},
  defaultTimeoutMs = 10000
): Promise<Response> {
  const { timeoutMs = defaultTimeoutMs, signal: callerSignal, ...rest } = options;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => {
    controller.abort(new DOMException(`Request timed out after ${timeoutMs}ms`, 'TimeoutError'));
  }, timeoutMs);

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason ?? new DOMException('Aborted', 'AbortError'));
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      if (timer) clearTimeout(timer);
      throw callerSignal.reason ?? new DOMException('Aborted', 'AbortError');
    }
    callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }

  try {
    return await fetch(url, { ...rest, signal: controller.signal });
  } finally {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (callerSignal) {
      callerSignal.removeEventListener('abort', onCallerAbort);
    }
  }
}
