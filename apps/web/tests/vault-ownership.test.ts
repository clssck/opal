import { describe, expect, it } from 'vitest'
import { createDeferred } from '../src/vault/ownership'

describe('createDeferred', () => {
  it('resolves from the exposed resolver', async () => {
    const deferred = createDeferred<string>()

    deferred.resolve('active')

    await expect(deferred.promise).resolves.toBe('active')
  })

  it('rejects from the exposed rejecter', async () => {
    const deferred = createDeferred<void>()
    const assertion = expect(deferred.promise).rejects.toThrow('release failed')

    deferred.reject(new Error('release failed'))

    await assertion
  })
})
