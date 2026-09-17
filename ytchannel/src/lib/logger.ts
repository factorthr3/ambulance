const colours = {
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  reset: '\x1b[0m',
};

function stamp(): string {
  return new Date().toISOString().slice(11, 19);
}

function write(colour: string, tag: string, msg: string, extra?: unknown) {
  const line = `${colours.dim}${stamp()}${colours.reset} ${colour}${tag.padEnd(9)}${colours.reset} ${msg}`;
  console.log(line);
  if (extra !== undefined) {
    console.log(`${colours.dim}${JSON.stringify(extra, null, 2)}${colours.reset}`);
  }
}

export const log = {
  info: (msg: string, extra?: unknown) => write(colours.blue, 'info', msg, extra),
  ok: (msg: string, extra?: unknown) => write(colours.green, 'ok', msg, extra),
  warn: (msg: string, extra?: unknown) => write(colours.yellow, 'warn', msg, extra),
  error: (msg: string, extra?: unknown) => write(colours.red, 'error', msg, extra),
  step: (agent: string, msg: string) => write(colours.blue, agent, msg),
};
