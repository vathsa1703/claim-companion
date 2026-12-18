/** limiter(2) returns a function that runs at most two tasks at a time; the others wait their turn. */
export function limiter(max) {
  let running = 0;
  const waiting = [];
  return async (task) => {
    if (running < max) running++;
    else await new Promise((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      if (waiting.length) waiting.shift()(); // hand this place to the next task
      else running--;
    }
  };
}
