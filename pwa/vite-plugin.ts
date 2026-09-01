import * as crypto from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { Plugin, ResolvedConfig } from 'vite'
import { buildPrecacheManifest, type PrecacheAsset } from './precache.ts'
import { createServiceWorkerSource } from './service-worker-source.ts'

interface PublicAsset {
  fileName: string
  contents: Uint8Array
}

async function readPublicAssets(directory: string, relativeDirectory = ''): Promise<PublicAsset[]> {
  const directoryEntries = await fs
    .readdir(path.join(directory, relativeDirectory), { withFileTypes: true })
    .catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    })

  const assets: PublicAsset[] = []
  for (const entry of directoryEntries.sort((left, right) => left.name.localeCompare(right.name))) {
    const relativePath = path.posix.join(relativeDirectory, entry.name)
    if (entry.isDirectory()) {
      assets.push(...(await readPublicAssets(directory, relativePath)))
    } else if (entry.isFile() && relativePath !== 'sw.js') {
      assets.push({
        fileName: relativePath,
        contents: await fs.readFile(path.join(directory, relativePath)),
      })
    }
  }
  return assets
}

function revision(contents: string | Uint8Array): string {
  return crypto.createHash('sha256').update(contents).digest('hex')
}

export function opalServiceWorkerPlugin(): Plugin {
  let config: ResolvedConfig

  return {
    name: 'opal-service-worker',
    apply: 'build',
    enforce: 'post',
    configResolved(resolvedConfig) {
      config = resolvedConfig
      if (config.base !== './') {
        throw new Error("Opal's service worker requires Vite base './'")
      }
    },
    async generateBundle(_outputOptions, bundle) {
      const assets: PrecacheAsset[] = []
      for (const [fileName, output] of Object.entries(bundle)) {
        if (fileName === 'sw.js') continue
        const contents = output.type === 'chunk' ? output.code : output.source
        assets.push({ url: fileName, revision: revision(contents) })
      }

      for (const asset of await readPublicAssets(config.publicDir)) {
        assets.push({ url: asset.fileName, revision: revision(asset.contents) })
      }

      const indexAsset = assets.find((asset) => asset.url === 'index.html')
      if (!indexAsset) throw new Error('Cannot create Opal service worker without index.html')
      assets.push({ url: './', revision: indexAsset.revision })

      const manifest = buildPrecacheManifest(assets)
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: createServiceWorkerSource(manifest),
      })
    },
  }
}
