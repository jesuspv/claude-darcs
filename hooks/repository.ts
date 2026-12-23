import type { EngineInterface } from 'claude-code'

export const TIMEOUT_MS = 60_000

// darcs' and diff's own messages in English, whatever the person's locale
export const ENV = { LC_ALL: 'C' }

// Declared functions, not arrows: the engine follows `$` past an import into
// those alone

export function kindOf($: EngineInterface, path: string) {
  return $.fs.stat(path).then(
    found => found.kind,
    () => null,
  )
}

/**
 * The darcs repository holding a folder: the nearest one up with `_darcs`,
 * found without starting darcs, as the pane polls this every few seconds.
 */
export async function rootOf(
  $: EngineInterface,
  path: string,
): Promise<string | null> {
  for (let dir = path; ; dir = dir.replace(/\/[^/]*$/, '') || '/') {
    if ((await kindOf($, `${dir}/_darcs`)) === 'dir') {
      return dir
    }

    if (dir === '/') {
      return null
    }
  }
}

// The same folder spelled through a symlink or not compares equal
export function realPathOf($: EngineInterface, path: string) {
  return $.fs.stat(path, { resolve: true }).then(
    found => found.realPath ?? path,
    () => path,
  )
}

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

/** Runs a command to its end, any exit code; throws if its output was cut. */
export async function run(
  $: EngineInterface,
  cwd: string,
  argv: string[],
  timeoutMs = TIMEOUT_MS,
) {
  const ran = await $.process.run(argv, { cwd, env: ENV, timeoutMs })

  if (ran.isStdoutTruncated) {
    throw new Error(`${argv.join(' ')}: too much output`)
  }

  return ran
}

export async function runOk(
  $: EngineInterface,
  cwd: string,
  argv: string[],
  timeoutMs = TIMEOUT_MS,
): Promise<string> {
  const ran = await run($, cwd, argv, timeoutMs)

  if (ran.exitCode !== 0) {
    throw new Error(`${argv.join(' ')}: ${ran.stderr.trim()}`)
  }

  return ran.stdout
}

export async function whatsnew(
  $: EngineInterface,
  root: string,
  args: string[],
) {
  const ran = await run($, root, ['darcs', 'whatsnew', ...args])

  // exit 1 is "No changes!", but also a darcs that was killed
  if (
    ran.exitCode !== 0 &&
    !(ran.exitCode === 1 && ran.stdout.includes('No changes!'))
  ) {
    throw new Error(`darcs failed: ${ran.stderr.trim()}`)
  }

  return ran
}
