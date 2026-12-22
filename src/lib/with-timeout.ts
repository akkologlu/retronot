export class NoAnswerError extends Error {}

/** Rejects with NoAnswerError when `promise` has not settled after `ms`. The work itself is not stopped; a later answer is ignored. */
export function withTimeout<T>(promise: PromiseLike<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new NoAnswerError()), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
