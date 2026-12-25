export interface OpenVideo {
  element: HTMLVideoElement
  width: number
  height: number
  duration: number
  /** Show the frame at `t` seconds. */
  seek(t: number): Promise<void>
  close(): void
}

/** Open a video file to look at single frames of it. */
export async function openVideo(file: Blob): Promise<OpenVideo> {
  const url = URL.createObjectURL(file)
  const element = document.createElement('video')
  element.muted = true
  element.preload = 'auto'
  element.playsInline = true
  element.src = url
  const close = () => {
    element.removeAttribute('src')
    element.load()
    URL.revokeObjectURL(url)
  }
  const seek = (t: number) =>
    new Promise<void>((resolve, reject) => {
      const settle = (then: () => void) => () => {
        element.removeEventListener('seeked', done)
        element.removeEventListener('error', fail)
        then()
      }
      const done = settle(resolve)
      const fail = settle(() => reject(new Error('The video could not be read.')))
      element.addEventListener('seeked', done)
      element.addEventListener('error', fail)
      element.currentTime = t
    })
  try {
    await new Promise<void>((resolve, reject) => {
      element.onloadeddata = () => resolve()
      element.onerror = () => reject(new Error('The video could not be read.'))
    })
    const { duration, videoWidth: width, videoHeight: height } = element
    if (!Number.isFinite(duration) || duration <= 0 || !width) throw new Error('The video could not be read.')
    return { element, width, height, duration, seek, close }
  } catch (err) {
    close()
    throw err
  }
}
