/**
 * @module
 * FilePath utility.
 */

type FilePathOptions = {
  filename: string
  root?: string
  defaultDocument?: string
}

const DEFAULT_DOCUMENT = 'index.html'

const hasFileExtension = (filename: string): boolean => filename.includes('.')

const normalizeRelativeSegments = (filename: string): string =>
  filename.replace(/^\.?[\/\\]/, '').replace(/\\/g, '/')

const joinPath = (root: string, filename: string): string => {
  const path = root ? `${root}/${filename}` : filename
  return path.replace(/^\.?\//, '')
}

export const getFilePath = (options: FilePathOptions): string | undefined => {
  const defaultDocument = options.defaultDocument || DEFAULT_DOCUMENT
  let filename = options.filename

  if (filename.endsWith('/')) {
    // /top/ => /top/index.html
    filename = `${filename}${defaultDocument}`
  } else if (!hasFileExtension(filename)) {
    // /top => /top/index.html
    filename = `${filename}/${defaultDocument}`
  }

  return getFilePathWithoutDefaultDocument({
    root: options.root,
    filename,
  })
}

export const getFilePathWithoutDefaultDocument = (
  options: Omit<FilePathOptions, 'defaultDocument'>
): string | undefined => {
  const root = (options.root || '').replace(/\/$/, '')
  let filename = options.filename

  if (/(?:^|[\/\\])\.\.(?:$|[\/\\])/.test(filename)) {
    return
  }

  filename = normalizeRelativeSegments(filename)

  const path = joinPath(root, filename)

  if (root[0] !== '/' && path[0] === '/') {
    return
  }

  return path
}
