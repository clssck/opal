export function downloadFile(name: string, blob: Blob): void {
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  link.download = name
  link.href = url
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    // Let the browser take ownership of the download before revoking its URL.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
