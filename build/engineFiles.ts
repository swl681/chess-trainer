import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

const ENGINE = 'stockfish-19-lite-single'

/**
 * Names the files in assets/. The script and the WebAssembly file of the
 * engine get the same name but for the ending: the script looks for that one
 * when it is not told an address. It is told one in the hash of its own
 * address, and that hash is lost on the way when a service worker answers.
 */
export function assetNames(root: string): (asset: { names: string[] }) => string {
  const both = createHash('sha256')
  for (const ending of ['js', 'wasm']) both.update(readFileSync(join(root, `node_modules/stockfish/bin/${ENGINE}.${ending}`)))
  const hash = both.digest('hex').slice(0, 10)
  return ({ names }) =>
    names.some((name) => basename(name).startsWith(`${ENGINE}.`))
      ? `assets/[name]-${hash}[extname]`
      : 'assets/[name]-[hash][extname]'
}
