import type { HeadingOptions } from '../../src/engine/outline/headings';

/**
 * The outline body-model switches for harness measurement, read from the environment here (the engine never reads it):
 * PDFMANAGER_BODY_MODEL=1 turns the model on, PDFMANAGER_BODY_SKIP=a,b turns single rules off, PDFMANAGER_BODY_DEBUG=1 prints vetoes.
 * Returns undefined when none is set, so the engine's own defaults apply unchanged.
 */
export function headingOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): HeadingOptions | undefined {
  const on = env.PDFMANAGER_BODY_MODEL === '1';
  const skip = (env.PDFMANAGER_BODY_SKIP ?? '').split(',').map(x => x.trim()).filter(Boolean);
  const debug = Boolean(env.PDFMANAGER_BODY_DEBUG);
  if (!on && !skip.length && !debug) return undefined;
  return { bodyModel: on, bodySkip: skip, bodyDebug: debug };
}

/** Merges the environment switches under options the command already chose. */
export function withHeadingEnv(own: HeadingOptions | undefined): HeadingOptions | undefined {
  const env = headingOptionsFromEnv();
  if (!env) return own;
  return { ...env, ...(own ?? {}) };
}
