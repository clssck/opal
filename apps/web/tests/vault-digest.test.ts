import { describe, expect, it } from 'vitest'
import { digestFile } from '../src/vault/digest'

describe('streaming SHA-256', () => {
  it('matches the standard digest without calling arrayBuffer()', async () => {
    const file = new File(['abc'], 'abc.txt')
    Object.defineProperty(file, 'arrayBuffer', {
      value: () => {
        throw new Error('arrayBuffer() must not be used')
      },
    })
    await expect(digestFile(file)).resolves.toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })
})
